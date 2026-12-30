import { keyOff, keyOn, offMachine, onMachine } from "../domain/machineId.ts"
import { elsewhere } from "../machines/everywhere.ts"
import { machines } from "../machines/machines.ts"
import { mainName } from "../machines/whose.ts"
import { Effect, Queue, Schema, Stream } from "effect"
import { reasonOf, request } from "../api.ts"

export const DocKind = Schema.Literal("doc")
export type DocKind = typeof DocKind.Type

export const DocLevel = Schema.Literals(["view", "edit", "manage"])
export type DocLevel = typeof DocLevel.Type

/** One doc as a list shows it. */
export const DocSummary = Schema.Struct({
  id: Schema.String,
  kind: DocKind,
  title: Schema.String,
  owner: Schema.String,
  level: DocLevel,
  createdBy: Schema.String,
  agent: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
  updatedAt: Schema.String,
  /** Out of the list, among the archived. */
  archived: Schema.Boolean,
  /** When it was pinned to the top of the Library (ms), or null. */
  pinnedAt: Schema.optionalKey(Schema.NullOr(Schema.Number)),
  shared: Schema.optionalKey(Schema.Boolean),
  projectionStale: Schema.optionalKey(Schema.Boolean),
  excerpt: Schema.optionalKey(Schema.String),
})
export type DocSummary = typeof DocSummary.Type

const Revision = Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))

export const DocRead = Schema.Struct({
  ...DocSummary.fields,
  text: Schema.String,
  currentRevision: Schema.optionalKey(Revision),
  revision: Revision,
})
export type DocRead = typeof DocRead.Type

export const DocHistoryItem = Schema.Struct({
  n: Schema.Number,
  at: Schema.String,
  by: Schema.String,
  revision: Revision,
  reason: Schema.String,
})
export type DocHistoryItem = typeof DocHistoryItem.Type

export type Reply<A> =
  | { readonly ok: true; readonly value: A }
  | { readonly ok: false; readonly status: number; readonly reason: string }

const decoded = async <A>(
  answer: ReturnType<typeof request>,
  read: (body: unknown) => A,
): Promise<Reply<A>> => {
  const got = await answer
  if (!got.ok) return { ok: false, status: got.status, reason: got.reason }
  try {
    return { ok: true, value: read(got.body) }
  } catch {
    return { ok: false, status: 0, reason: "throne's answer made no sense" }
  }
}

const one = (body: unknown) => Schema.decodeUnknownSync(Schema.Struct({ doc: DocRead }))(body).doc

const path = (id: string) => `/api/docs/${encodeURIComponent(id)}`

const summaries = (body: unknown) =>
  Schema.decodeUnknownSync(Schema.Struct({ docs: Schema.Array(DocSummary) }))(body).docs

/** The docs of every machine of this page. */
export const listDocs = async (query = "", archived = false) => {
  const params = new URLSearchParams()
  if (query.trim() !== "") params.set("query", query.trim())
  if (archived) params.set("archived", "true")
  const search = params.toString()
  const at = search === "" ? "/api/docs" : `/api/docs?${search}`
  const [own, others] = await Promise.all([
    decoded(request("GET", at), summaries),
    elsewhere(at, (body, machine) =>
      summaries(body).map((one) => ({ ...one, id: onMachine(machine, one.id) })),
    ),
  ])
  return own.ok ? { ...own, value: [...own.value, ...others] } : own
}

/** A new doc, on the person's main machine: with all of them in one list, none is asked about. */
export const createDoc = async (title: string) => {
  const body = { kind: "doc", title, text: "" }
  const all = machines()
  const main = mainName()
  if (!all || main === undefined || main === all.front()?.id || all.get(main)?.reach.at !== "open")
    return decoded(request("POST", "/api/docs", body), one)
  return decoded(
    all
      .ask(main, "/api/docs", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      })
      .then(async (answer) => {
        const said = (await answer.json().catch(() => ({}))) as unknown
        return answer.ok
          ? { ok: true as const, body: said }
          : { ok: false as const, reason: reasonOf(said, answer.status), status: answer.status }
      })
      .catch(() => ({ ok: false as const, reason: "that machine did not answer", status: 0 })),
    (said) => {
      const made = one(said)
      return { ...made, id: onMachine(main, made.id) }
    },
  )
}

export const readDoc = (id: string, at?: number) =>
  decoded(request("GET", at === undefined ? path(id) : `${path(id)}?at=${at}`), one)

export const renameDoc = (id: string, title: string) =>
  decoded(request("PATCH", path(id), { title }), one)

export const archiveDoc = (id: string) => decoded(request("POST", `${path(id)}/archive`), one)

export const unarchiveDoc = (id: string) => decoded(request("POST", `${path(id)}/unarchive`), one)

export const pinDoc = (id: string, pinned: boolean) =>
  decoded(request("POST", `${path(id)}/pin`, { pinned }), one)

export const deleteDoc = (id: string) => decoded(request("DELETE", path(id)), () => undefined)

export const docHistory = (id: string) =>
  decoded(request("GET", `${path(id)}/history`), (body) => {
    return Schema.decodeUnknownSync(Schema.Struct({ snapshots: Schema.Array(DocHistoryItem) }))(
      body,
    ).snapshots
  })

export const restoreDoc = (id: string, at: number) =>
  decoded(request("POST", `${path(id)}/restore`, { at }), one)

/** A Doc's live socket. */
export const docSocketUrl = (id: string) => {
  const scheme = window.location.protocol === "https:" ? "wss" : "ws"
  return `${scheme}://${window.location.host}/ws/docs/${encodeURIComponent(id)}`
}

// ---- something changed the list: every Docs view reads it again ----------------

const listeners = new Set<() => void>()

/** Says the docs changed here (made, renamed, archived, deleted), so every list reads them again. */
export const docsChanged = () => {
  for (const listener of listeners) listener()
}

/** Each time the docs changed here, for as long as it is read. */
export const docsChanges: Stream.Stream<void> = Stream.callback<void>(
  Effect.fnUntraced(function* (changes) {
    yield* Effect.acquireRelease(
      Effect.sync(() => {
        const listener = () => {
          Queue.offerUnsafe(changes, undefined)
        }
        listeners.add(listener)
        return listener
      }),
      (listener) => Effect.sync(() => listeners.delete(listener)),
    )
  }),
)

/** A page the Library keeps: one an agent or bot opened, kept after its tab closes (library.ts). */
export const StoredPage = Schema.Struct({
  /** Its pane's key: an agent's id, or `bot:<name>`. */
  page: Schema.String,
  id: Schema.String,
  title: Schema.String,
  path: Schema.optionalKey(Schema.String),
  host: Schema.optionalKey(Schema.String),
  url: Schema.optionalKey(Schema.String),
  /** Who opened it, by title then. */
  owner: Schema.optionalKey(Schema.String),
  openedAt: Schema.Number,
  /** When it was pinned to the top of the Library (ms). */
  pinnedAt: Schema.optionalKey(Schema.Number),
})
export type StoredPage = typeof StoredPage.Type

/** A doc or page pinned in the Library, as the sidebar lists it. */
export const LibraryPin = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  /** A page's pane: an agent's id or `bot:<name>`. A doc has none. */
  page: Schema.optionalKey(Schema.String),
})
export type LibraryPin = typeof LibraryPin.Type

/** Its key among the sidebar's pins, as its machine keeps it (the server's pins.ts). */
export const libraryPinKey = ({ page, id }: LibraryPin): string => {
  if (page === undefined) {
    const { machine, local } = offMachine(id)
    return machine === undefined ? `doc:${local}` : keyOn(machine, `doc:${local}`)
  }
  const { machine, key } = keyOff(page)
  const own = `page:${key}/${id}`
  return machine === undefined ? own : keyOn(machine, own)
}

/** The same pin as `machine` in front knows it, from how `was` did: the one in front needs no name. */
export const pinInFront = (
  pin: LibraryPin,
  was: string | undefined,
  machine: string,
): LibraryPin => {
  const seen = (
    name: string,
    off: (text: string) => { machine: string | undefined; own: string },
    on: (machine: string, own: string) => string,
  ) => {
    const { machine: of = was, own } = off(name)
    return of === undefined || of === machine ? own : on(of, own)
  }
  return pin.page === undefined
    ? {
        ...pin,
        id: seen(
          pin.id,
          (text) => {
            const { machine, local } = offMachine(text)
            return { machine, own: local }
          },
          onMachine,
        ),
      }
    : {
        ...pin,
        page: seen(
          pin.page,
          (text) => {
            const { machine, key } = keyOff(text)
            return { machine, own: key }
          },
          keyOn,
        ),
      }
}

/** The sidebar's pins with every one of the Library's in them: those never moved come last. */
export const withLibrary = (
  pins: ReadonlyArray<string>,
  library: ReadonlyArray<LibraryPin>,
): ReadonlyArray<string> => [...new Set([...pins, ...library.map(libraryPinKey)])]

const libraryPath = (page: string, id: string) =>
  `/api/library/pages/${encodeURIComponent(page)}/${encodeURIComponent(id)}`

const pagesOf = (body: unknown) =>
  Schema.decodeUnknownSync(Schema.Struct({ pages: Schema.Array(StoredPage) }))(body).pages

/** The pages of the machine in front. */
export const listLibraryPages = () => decoded(request("GET", "/api/library/pages"), pagesOf)

/** And of every machine of this page. */
export const listAllPages = async () => {
  const [own, others] = await Promise.all([
    listLibraryPages(),
    elsewhere("/api/library/pages", (body, machine) =>
      pagesOf(body).map((page) => ({ ...page, page: keyOn(machine, page.page) })),
    ),
  ])
  return own.ok ? { ...own, value: [...own.value, ...others] } : own
}

/** A page open in its agent's or bot's pane, as the Library would list it; null when no tab holds it. */
export const openPage = async (page: string, id: string): Promise<StoredPage | null> => {
  const got = await decoded(request("GET", "/api/ui-state"), (body) => {
    const { panes = {} } = body as {
      panes?: Record<string, { pages?: Record<string, object> } | undefined>
    }
    const held = panes[page]?.pages?.[id]
    return held === undefined
      ? null
      : Schema.decodeUnknownSync(StoredPage)({ openedAt: 0, ...held, page, id })
  })
  return got.ok ? got.value : null
}

export const removeLibraryPage = (page: string, id: string) =>
  decoded(request("DELETE", libraryPath(page, id)), () => undefined)

export const pinLibraryPage = (page: string, id: string, pinned: boolean) =>
  decoded(request("POST", `${libraryPath(page, id)}/pin`, { pinned }), () => undefined)

export const reopenLibraryPage = (page: string, id: string) =>
  decoded(request("POST", `${libraryPath(page, id)}/reopen`), () => undefined)
