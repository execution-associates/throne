// The Code tab's editor: CodeMirror, loaded the first time a Code tab opens
// (codemirror.ts), mounted in an element of its own. Each edit is an event of
// that element, which the page takes in as it happens: a mount's results are
// delivered later, and those still waiting when another file replaces the
// editor are dropped. The mount reports Mod-s and a failed load. `epoch` puts
// `code` back in the editor when it changes (the job loaded again, a save's
// answer), and `files` are the job's, whose names in the text are links: a
// click on one is an event of the element too. Between epochs the editor is the source of the text. Its language
// and label are read once: an editor for another file is another mount.
import { Mount } from "effect/ui"
import { Html } from "effect/ui/html"
import { Effect, Queue, Schema, Stream } from "effect"

const edited = "code-edit"
const opened = "code-open"

/** The element the editor is mounted in: "code-edit" is each edit, "code-open" a file's link clicked. */
export const CodeHost = Html.customElement({
  tag: "job-code",
  events: {
    [edited]: Schema.Struct({ code: Schema.String }),
    [opened]: Schema.Struct({ path: Schema.String }),
  },
})

export type CodeEvent =
  | { readonly _tag: "Save" }
  | { readonly _tag: "Refused"; readonly reason: string }

export const CodeEditor = Mount.makeStream(
  "JobCodeEditor",
  {
    args: {
      code: Schema.String,
      epoch: Schema.Number,
      language: Schema.Literals(["ts", "json", "html", "text"]),
      label: Schema.String,
      files: Schema.Array(Schema.String),
    },
  },
  (node: HTMLElement, args, changes) =>
    Stream.callback<CodeEvent>(
      Effect.fnUntraced(function* (events) {
        const emit = (event: CodeEvent) => Queue.offerUnsafe(events, event)
        let wanted = args
        let session: ReturnType<typeof import("./codemirror.ts").openCode> | undefined
        let ended = false
        void import("./codemirror.ts")
          .then(({ openCode }) => {
            if (ended) return
            session = openCode(
              node,
              wanted.code,
              (code) => node.dispatchEvent(new CustomEvent(edited, { detail: { code } })),
              () => emit({ _tag: "Save" }),
              (path) => node.dispatchEvent(new CustomEvent(opened, { detail: { path } })),
              wanted.language,
              wanted.label,
              wanted.files,
            )
          })
          .catch(() =>
            emit({ _tag: "Refused", reason: "Could not load the editor. Reload to try again." }),
          )
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            ended = true
            session?.close()
          }),
        )
        yield* Stream.runForEach(changes, (next) =>
          Effect.sync(() => {
            if (next.epoch !== wanted.epoch) session?.reset(next.code)
            if (next.files.join() !== wanted.files.join()) session?.setFiles(next.files)
            wanted = next
          }),
        ).pipe(Effect.forkScoped)
      }),
    ),
)
