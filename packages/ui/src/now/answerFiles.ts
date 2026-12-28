// Files in an answer typed on an ask's card and in the new-agent form's prompt, as
// Claude Code shows them: a pasted or dropped image reads "[Image 1]" in the field
// while it goes to the agent's machine (/api/paste-file), and what is sent names
// its path there in place of the shorthand.
import { Mount } from "effect/ui"
import { Effect, Queue, Schema, Stream } from "effect"
import { isImagePath } from "../domain/images.ts"
import { pastedFile, uploadPaste } from "../terminal/clipboard.ts"

/** One file of a draft: its number in the shorthand, and its path once it has landed. */
export const DraftFile = Schema.Struct({
  id: Schema.String,
  n: Schema.Number,
  kind: Schema.Literals(["Image", "Attachment"]),
  path: Schema.NullOr(Schema.String),
})
export type DraftFile = typeof DraftFile.Type

/** What the field reports: files starting to go (with where the paste landed), then each one's end. */
export const AnswerFileEvent = Schema.Union([
  Schema.Struct({
    phase: Schema.Literal("sending"),
    files: Schema.Array(Schema.Struct({ id: Schema.String, image: Schema.Boolean })),
    start: Schema.Number,
    end: Schema.Number,
  }),
  Schema.Struct({ phase: Schema.Literal("landed"), id: Schema.String, path: Schema.String }),
  Schema.Struct({ phase: Schema.Literal("failed"), id: Schema.String, reason: Schema.String }),
])
export type AnswerFileEvent = typeof AnswerFileEvent.Type

/** Its space doesn't break, so its chip never splits across two lines. */
export const shorthand = (file: Pick<DraftFile, "kind" | "n">): string =>
  `[${file.kind}\u00a0${file.n}]`

/**
 * The draft with new files' shorthand put where they were pasted, and the
 * draft's files with them added, numbered on from the last.
 */
export const addFiles = (
  text: string,
  files: ReadonlyArray<DraftFile>,
  event: Extract<AnswerFileEvent, { phase: "sending" }>,
): { readonly text: string; readonly files: ReadonlyArray<DraftFile> } => {
  const first = files.reduce((top, one) => Math.max(top, one.n), 0) + 1
  const added = event.files.map((one, index): DraftFile => ({
    id: one.id,
    n: first + index,
    kind: one.image ? "Image" : "Attachment",
    path: null,
  }))
  const start = Math.max(0, Math.min(event.start, text.length))
  const end = Math.max(start, Math.min(event.end, text.length))
  const before = text.slice(0, start)
  const after = text.slice(end)
  const inserted = added.map(shorthand).join(" ")
  const lead = before === "" || /\s$/.test(before) ? "" : " "
  const trail = after === "" || /^\s/.test(after) ? "" : " "
  return { text: `${before}${lead}${inserted}${trail}${after}`, files: [...files, ...added] }
}

/** A file that could not go: its shorthand taken out of the draft. */
export const dropFile = (
  text: string,
  files: ReadonlyArray<DraftFile>,
  id: string,
): { readonly text: string; readonly files: ReadonlyArray<DraftFile> } => {
  const gone = files.find((one) => one.id === id)
  if (!gone) return { text, files }
  return {
    text: text.replace(new RegExp(`\\[${gone.kind}\\s${gone.n}\\] ?`), ""),
    files: files.filter((one) => one.id !== id),
  }
}

/**
 * The answer as it is sent: each shorthand the draft still holds replaced by
 * its file's path. `waiting` when one it holds has not landed yet.
 */
export const resolveFiles = (
  text: string,
  files: ReadonlyArray<DraftFile>,
): { readonly text: string; readonly waiting: boolean } => {
  let waiting = false
  const resolved = text.replace(
    /\[(Image|Attachment)\s(\d+)\]/g,
    (whole, kind: string, n: string) => {
      const file = files.find((one) => one.kind === kind && one.n === Number(n))
      if (!file) return whole
      if (file.path === null) {
        waiting = true
        return whole
      }
      return file.path
    },
  )
  return { text: resolved, waiting }
}

/** Where throne puts a pasted file (server paste.ts names it): a path in a kept draft. */
const uploaded = /(?<=^|\s)\/\S*\/uploads\/dropped-files\/[\w.+-]*[\w+]/g

/** A kept draft's uploaded files as their shorthand again. */
export const readFiles = (
  text: string,
): { readonly text: string; readonly files: ReadonlyArray<DraftFile> } => {
  const files: Array<DraftFile> = []
  const read = text.replace(uploaded, (path) => {
    const known = files.find((one) => one.path === path)
    if (known) return shorthand(known)
    const n = files.length + 1
    const file: DraftFile = {
      id: `kept-${n}`,
      n,
      kind: isImagePath(path) ? "Image" : "Attachment",
      path,
    }
    files.push(file)
    return shorthand(file)
  })
  return { text: read, files }
}

/** The paths in copied text that is nothing but paths of images or uploaded files. */
export const pastedPaths = (text: string): ReadonlyArray<string> => {
  const words = text.trim().split(/\s+/)
  return words.every(
    (one) => /^\/[^\s/]/.test(one) && (isImagePath(one) || one.replace(uploaded, "") === ""),
  )
    ? words
    : []
}

/** A file's shorthand in a draft, as it is drawn, and where. */
export type FileSegment = { readonly file: string; readonly at: number }

/** A draft's words, and the shorthand in it that stands for a file. */
export const fileSegments = (
  text: string,
  files: ReadonlyArray<DraftFile>,
): ReadonlyArray<string | FileSegment> => {
  const out: Array<string | FileSegment> = []
  let at = 0
  for (const match of text.matchAll(/\[(?:Image|Attachment)\s\d+\]/g)) {
    // Typed by hand its space is an ordinary one.
    if (!files.some((one) => shorthand(one) === match[0].replace(" ", "\u00a0"))) continue
    if (match.index > at) out.push(text.slice(at, match.index))
    out.push({ file: match[0], at: match.index })
    at = match.index + match[0].length
  }
  if (at < text.length) out.push(text.slice(at))
  return out
}

let uploads = 0
const nextId = () => {
  uploads += 1
  return `upload-${uploads}`
}

type Selection = Pick<HTMLTextAreaElement, "selectionStart" | "selectionEnd">

/** Sends files to `machine` (this one when ""), telling `offer` as they start and as each one ends. */
export const sendFiles = (
  field: Selection,
  files: ReadonlyArray<File>,
  machine: string,
  offer: (event: AnswerFileEvent) => void,
): void => {
  const named = files.map((file) => ({ file, id: nextId() }))
  offer({
    phase: "sending",
    files: named.map(({ file, id }) => ({ id, image: file.type.startsWith("image/") })),
    start: field.selectionStart,
    end: field.selectionEnd,
  })
  for (const { file, id } of named)
    uploadPaste(file, machine).then(
      (path) => offer({ phase: "landed", id, path }),
      (error: unknown) =>
        offer({
          phase: "failed",
          id,
          reason: error instanceof Error ? error.message : String(error),
        }),
    )
}

/** Puts files already on the machine in the draft, by their paths. */
export const namePaths = (
  field: Selection,
  paths: ReadonlyArray<string>,
  offer: (event: AnswerFileEvent) => void,
): void => {
  const named = paths.map((path) => ({ path, id: nextId() }))
  offer({
    phase: "sending",
    files: named.map(({ path, id }) => ({ id, image: isImagePath(path) })),
    start: field.selectionStart,
    end: field.selectionEnd,
  })
  for (const { path, id } of named) offer({ phase: "landed", id, path })
}

/** What the watcher reports: which answer field, and what happened to its files. */
export type FieldFileEvent = { readonly field: string; readonly event: AnswerFileEvent }

/**
 * One watcher for every answer field, on the app's root: a file pasted or
 * dropped on a textarea marked `data-answer-field` goes to the machine its
 * `data-answer-machine` names (this one when "") and the field shows its
 * shorthand. Pasted text stays the field's own.
 */
export const AnswerPastes = Mount.makeStream("AnswerPastes", { args: {} }, (_node: HTMLElement) =>
  Stream.callback<FieldFileEvent>(
    Effect.fnUntraced(function* (queue) {
      yield* Effect.acquireRelease(
        Effect.sync(() => {
          const fieldOf = (target: EventTarget | null) =>
            target instanceof HTMLTextAreaElement && target.dataset.answerField ? target : null
          const send = (field: HTMLTextAreaElement, files: ReadonlyArray<File>) => {
            const key = field.dataset.answerField ?? ""
            const machine = field.dataset.answerMachine ?? ""
            sendFiles(field, files, machine, (event) =>
              Queue.offerUnsafe(queue, { field: key, event }),
            )
          }
          const onPaste = (event: ClipboardEvent) => {
            const field = fieldOf(event.target)
            const file = field ? pastedFile(event.clipboardData) : undefined
            if (!field || !file) return
            event.preventDefault()
            send(field, [file])
          }
          const onDragOver = (event: DragEvent) => {
            if (fieldOf(event.target) && event.dataTransfer?.types.includes("Files"))
              event.preventDefault()
          }
          const onDrop = (event: DragEvent) => {
            const field = fieldOf(event.target)
            const files = Array.from(event.dataTransfer?.files ?? [])
            if (!field || files.length === 0) return
            event.preventDefault()
            send(field, files)
          }
          // The document's, not the node's: a card may sit in a dialog drawn outside it.
          document.addEventListener("paste", onPaste)
          document.addEventListener("dragover", onDragOver)
          document.addEventListener("drop", onDrop)
          return () => {
            document.removeEventListener("paste", onPaste)
            document.removeEventListener("dragover", onDragOver)
            document.removeEventListener("drop", onDrop)
          }
        }),
        (stop) => Effect.sync(stop),
      )
    }),
  ),
)
