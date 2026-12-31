// Pages that a throne in the cloud shares by a link (packages/cloud/src/share): in a page's tab, where
// the person shares it as it is now, gives out its link and ends it, and all of them in Settings ›
// Connections. Who may open one is anybody who has the link.
import { Command, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Effect, Schema } from "effect"
import { request } from "../api.ts"
import { ErrorLine } from "../settings/parts.ts"
import { Setting, unread } from "../settings/Setting.ts"
import { Button } from "../ui/Button.ts"
import { fieldClass } from "../ui/Field.ts"
import { Modal } from "../ui/Modal.ts"
import { Switch } from "../ui/Switch.ts"

const S = Schema.String
const Shared = Schema.Struct({
  page: S,
  private: Schema.optionalKey(Schema.Boolean),
  title: S,
  url: S,
  state: Schema.Literals(["shown", "held", "stopped", "resting"]),
  /** `none`: it has none, and none can run; `off`: those it has don't. */
  scripts: Schema.Literals(["none", "off", "run"]),
  at: Schema.Number,
  opened: Schema.Struct({ today: Schema.Number, all: Schema.Number }),
  /** The pane it is in and its id there, while it is in one. */
  pane: Schema.optionalKey(S),
  id: Schema.optionalKey(S),
})
type Shared = typeof Shared.Type
/** A first publish that the sharing site hasn't answered: tried again until it does, or cancelled. */
const Waiting = Schema.Struct({
  page: S,
  title: S,
  private: Schema.Boolean,
  pane: S,
  id: S,
})
type Waiting = typeof Waiting.Type
const Data = Schema.Struct({
  can: Schema.Boolean,
  shared: Schema.Array(Shared),
  waiting: Schema.optionalKey(Schema.Array(Waiting)),
  /** Why what is shared could not be read, where something waits all the same. */
  unread: Schema.optionalKey(S),
})
/** What would go out now. `sum`: that it was this, and no other state of it. */
const Ready = Schema.Struct({
  files: Schema.Array(S),
  /** The folder that they are from. */
  from: S,
  left: Schema.Array(S),
  elsewhere: Schema.Boolean,
  sum: S,
})

export const SharedMessage = UiSchema.TaggedEnum({
  Loaded: { data: Data },
  Checking: {},
  Looked: { ready: Ready },
  Failed: { error: S },
  Opens: {},
  Closes: {},
  Shares: {},
  Scripts: {},
  Ends: { page: S },
  Copies: { url: S },
  Copied: { url: S },
})
const M = SharedMessage
const read = async () => {
  const got = await request("GET", "/api/shared")
  if (!got.ok) return M.Failed({ error: got.reason || "Your machine did not answer." })
  try {
    return M.Loaded({ data: Schema.decodeUnknownSync(Data)(got.body) })
  } catch {
    return M.Failed({ error: "What is shared could not be read." })
  }
}
export const ReadShared = Command.make("shared/Read", {}, () => Effect.promise(read))
/** What of the page would go out, before it does. */
export const LookAt = Command.make("shared/Look", { args: { pane: S, id: S } }, ({ pane, id }) =>
  Effect.promise(async () => {
    const got = await request("GET", `/api/shared/page?${new URLSearchParams({ pane, id })}`)
    if (!got.ok) return M.Failed({ error: got.reason || "Your machine did not answer." })
    try {
      return M.Looked({ ready: Schema.decodeUnknownSync(Ready)(got.body) })
    } catch {
      return M.Failed({ error: "The page could not be read." })
    }
  }),
)
/** Shares the page as it was looked at, or ends one, and reads what is shared then. */
export const ChangeShared = Command.make(
  "shared/Change",
  {
    args: {
      path: Schema.Literals(["page", "end"]),
      body: Schema.Record(S, Schema.Union([S, Schema.Boolean])),
    },
  },
  ({ path, body }) =>
    Effect.promise(async () => {
      const done = await request("POST", `/api/shared/${path}`, body)
      if (done.ok && Schema.is(Schema.Struct({ pending: Schema.Literal(true) }))(done.body))
        return M.Checking()
      return done.ok
        ? read()
        : M.Failed({ error: done.reason || "Your machine did not answer. Try again in a moment." })
    }),
)
export const CopyLink = Command.make("shared/Copy", { args: { url: S } }, ({ url }) =>
  Effect.promise(() =>
    navigator.clipboard.writeText(url).then(
      () => M.Copied({ url }),
      () => M.Failed({ error: "The link could not be copied. Select it and copy it yourself." }),
    ),
  ),
)

/** What the link does now, where that isn't simply to show the page. */
const standing = ({ state, private: hidden }: Shared): string | undefined =>
  hidden
    ? "Private. Visitors cannot open this link."
    : state === "held"
      ? "Somebody at this site has to look at it first. The link opens after that."
      : state === "stopped"
        ? "The people who run this site have stopped it. The link opens nothing."
        : state === "resting"
          ? "Your machine rests, and the link with it."
          : undefined
const waits = (hidden: boolean): string =>
  `Waiting to be published. The sharing site has not answered yet. Throne keeps trying. ${
    hidden
      ? "Once it answers, the link is made. It stays private."
      : "Once it answers, anybody who has the link can see it."
  }`
const opened = ({ opened: { today, all } }: Shared) =>
  all === 0
    ? "Nobody has opened it yet."
    : all === 1
      ? `Opened once${today === 1 ? ", today" : ""}.`
      : `Opened ${all.toLocaleString("en-US")} times, ${today === 0 ? "none" : today.toLocaleString("en-US")} of them today.`

const Link = <Msg>(h: Html.H<Msg>, one: Shared, copied: string, copy: Msg) =>
  h.div
    .class("flex items-center gap-2")
    .children(
      h.input
        .class(fieldClass())
        .attr("aria-label", `Link to ${one.title}`)
        .attr("readonly", "")
        .value(one.url),
      Button(h, { label: copied === one.url ? "Copied" : "Copy link" }).on("click", copy),
    )

const model = Schema.Struct({
  data: Schema.NullOr(Data),
  open: Schema.Boolean,
  busy: S,
  copied: S,
  error: S,
  /** Whether its scripts run once it is shared again; null: as they do. */
  scripts: Schema.NullOr(Schema.Boolean),
  ready: Schema.NullOr(Ready),
})
const begun = {
  ready: null,
  data: null,
  open: false,
  busy: "",
  copied: "",
  error: "",
  scripts: null,
}
const triggerOf = (page: string, id: string) => `shared-${encodeURIComponent(page)}-${id}`

/** In a page's tab: its link, or the way to one. */
export const SharedPage = Html.component({
  name: "SharedPage",
  props: Schema.Struct({ page: S, id: S, title: S, phone: Schema.Boolean }),
  model,
  message: M,
  restore: false,
}).make({
  init: ($) => $.set(begun).run(ReadShared.make()),
  update: {
    Checking: ($) => $.evolve({ busy: "checking", error: "" }).run(ReadShared.make()),
    // A choice stands until it is shared so.
    Loaded: ($, { data }) =>
      $.evolve({
        data,
        // An update that is still being checked has nothing else to say so.
        busy:
          $.model.busy === "checking" &&
          !data.waiting?.some((it) => it.pane === $.props.page && it.id === $.props.id)
            ? "checking"
            : "",
        // Why it could not be cancelled stays beside what is there now.
        error: $.model.busy === "reread" ? $.model.error : (data.unread ?? ""),
        ...($.model.busy === "share" ? { scripts: null } : {}),
      }),
    // It may have changed since it was looked at: what is there now has to be looked at first.
    Failed: ($, { error }) =>
      $.model.busy === "share"
        ? $.evolve({ busy: "", error, ready: null }).run(
            LookAt.make({ pane: $.props.page, id: $.props.id }),
          )
        : $.model.busy === "end"
          ? $.evolve({ busy: "reread", error }).run(ReadShared.make())
          : $.evolve({ busy: "", error }),
    Looked: ($, { ready }) => $.evolve({ ready }),
    Scripts: ($) => {
      const one = $.model.data?.shared.find(
        (it) => it.pane === $.props.page && it.id === $.props.id,
      )
      return $.evolve({ scripts: !($.model.scripts ?? one?.scripts === "run") })
    },
    Opens: ($) =>
      $.evolve({ open: true, busy: "", error: "", copied: "", scripts: null, ready: null }).run(
        ReadShared.make(),
        LookAt.make({ pane: $.props.page, id: $.props.id }),
      ),
    Closes: ($) => $.evolve({ open: false }),
    Shares: ($) =>
      $.evolve({ busy: "share", error: "", copied: "" }).run(
        ChangeShared.make({
          path: "page",
          body: {
            pane: $.props.page,
            id: $.props.id,
            sum: $.model.ready?.sum ?? "",
            ...($.model.scripts === null ? {} : { scripts: $.model.scripts }),
          },
        }),
      ),
    Ends: ($, { page }) =>
      $.evolve({ busy: "end", error: "" }).run(ChangeShared.make({ path: "end", body: { page } })),
    Copies: ($, { url }) => $.run(CopyLink.make({ url })),
    Copied: ($, { url }) => $.evolve({ copied: url }),
  },
  view: (h, { data, open, busy, copied, error, scripts, ready }) => {
    const { page, id, title, phone } = h.props
    const one = data?.shared.find((it) => it.pane === page && it.id === id)
    const waiting = one ? undefined : data?.waiting?.find((it) => it.pane === page && it.id === id)
    // Where nothing can be shared there is nothing to press.
    if (!one && !waiting && data?.can !== true) return h.div.class("contents")
    const label = waiting
      ? "Waiting"
      : !one
        ? "Share"
        : one.private
          ? "Private"
          : one.state === "shown"
            ? "Shared"
            : "Shared · not shown"
    const note = (text: string) => h.p.class("text-13 text-muted").children(text)
    return h.div.class("contents").children(
      h.button
        .class(
          "grid flex-none cursor-pointer place-items-center rounded-control border border-transparent px-2 hover:border-faint hover:text-accent",
          phone ? "min-h-switch text-13" : "h-6 text-12",
          one && one.state !== "shown" ? "text-warn" : "text-muted",
        )
        .attr("type", "button")
        .attr("id", triggerOf(page, id))
        .attr("aria-haspopup", "dialog")
        .on("click", M.Opens())
        .children(label),
      Modal(h, {
        key: `shared-${id}`,
        triggerId: triggerOf(page, id),
        open,
        onClose: M.Closes(),
        popupClass: "flex max-h-5/6 flex-col gap-4 overflow-y-auto p-panel text-13",
        content: (dialog) => [
          h.div
            .class("flex items-center justify-between gap-3")
            .children(
              dialog
                .title(h.h2.class("truncate-1 text-16 font-medium text-strong"))
                .children(`Share ${title}`),
              Button(h, { label: "Close", kind: "quiet" }).on("click", M.Closes()),
            ),
          busy === "checking" &&
            h.p
              .class("text-13 text-muted")
              .attr("role", "status")
              .children(
                "Throne is checking whether the link was published. Reopen this dialog in a moment.",
              ),
          error !== "" && ErrorLine(h, error),
          ...(one
            ? [
                !one.private &&
                  one.state !== "stopped" &&
                  Link(h, one, copied, M.Copies({ url: one.url })),
                h.p
                  .class(one.state === "shown" ? "text-muted" : "text-warn")
                  .attr("role", "status")
                  .children(standing(one) ?? opened(one)),
                one.state !== "stopped" &&
                  note(
                    one.private
                      ? "Sharing again makes this page public to anyone with the link."
                      : "Anybody who has the link can see it, as it was when you shared it last. A change goes out only when you share it again, under the same link.",
                  ),
                one.state !== "stopped" &&
                  (one.scripts === "none"
                    ? note("It has no scripts, so nothing that is typed into it can leave it.")
                    : Switch(h, {
                        on: scripts ?? one.scripts === "run",
                        label: "Run its scripts",
                        hint: "Without them nothing that is typed into it can leave it, for certain. Buttons and charts may stand still. It counts once you share it again.",
                        message: M.Scripts(),
                        disabled: busy !== "",
                      })),
              ]
            : waiting
              ? [h.p.class("text-warn").attr("role", "status").children(waits(waiting.private))]
              : [
                  note(
                    "Anybody who has the link will see this page, as it is now. It can load nothing from other addresses, and nothing that is typed into it is sent to you.",
                  ),
                ]),
          // Of a page that is one file there is nothing to say.
          ready !== null &&
            !waiting &&
            one?.state !== "stopped" &&
            ready.files.length > 1 &&
            note(
              `What goes out, ${ready.files.length} files from ${ready.from}: ${ready.files.join(", ")}`,
            ),
          ready !== null &&
            !waiting &&
            ready.left.length > 0 &&
            note(
              `Stays here, as it is no part of a web page or may hold a key: ${ready.left.join(", ")}`,
            ),
          ready?.elsewhere === true &&
            !waiting &&
            note("What it loads from other addresses won't show there."),
          h.div.class("flex flex-wrap justify-end gap-2 border-t border-line pt-3").children(
            one &&
              Button(h, { kind: "danger", label: "End it", pending: busy === "end" })
                .disabled(busy !== "")
                .on("click", M.Ends({ page: one.page })),
            waiting &&
              Button(h, { kind: "danger", label: "Cancel publishing", pending: busy === "end" })
                .disabled(busy !== "")
                .on("click", M.Ends({ page: waiting.page })),
            data?.can === true &&
              !waiting &&
              one?.state !== "stopped" &&
              Button(h, {
                kind: "primary",
                label: one?.private
                  ? "Make public"
                  : one
                    ? "Share it as it is now"
                    : "Share this page",
                pending: busy === "share",
              })
                .disabled(busy !== "" || ready === null)
                .on("click", M.Shares()),
          ),
        ],
      }),
    )
  },
})

/** Settings › Connections: every page that is shared, also one whose tab was closed. */
export const SharedPanel = Html.component({
  name: "SharedPanel",
  props: Schema.Struct({ open: Schema.optional(Schema.NullOr(S)) }),
  model,
  message: M,
}).make({
  init: ($) => $.set(begun).run(ReadShared.make()),
  update: {
    Loaded: ($, { data }) =>
      $.evolve({
        data,
        busy: "",
        error: $.model.busy === "reread" ? $.model.error : (data.unread ?? ""),
      }),
    Failed: ($, { error }) =>
      $.model.busy !== "" && $.model.busy !== "reread"
        ? $.evolve({ busy: "reread", error }).run(ReadShared.make())
        : $.evolve({ busy: "", error }),
    Checking: ($) => $.model,
    Opens: ($) => $.model,
    Closes: ($) => $.model,
    Shares: ($) => $.model,
    Looked: ($) => $.model,
    Scripts: ($) => $.model,
    Ends: ($, { page }) =>
      $.evolve({ busy: page, error: "" }).run(ChangeShared.make({ path: "end", body: { page } })),
    Copies: ($, { url }) => $.run(CopyLink.make({ url })),
    Copied: ($, { url }) => $.evolve({ copied: url }),
  },
  view: (h, { data, busy, copied, error }) =>
    Setting(
      h,
      {
        section: "connections",
        row: "shared-pages",
        open: h.props.open,
        title: "Shared pages",
        summary:
          data === null
            ? unread(error === "" ? null : "no answer")
            : [
                data.shared.length > 0 && `${data.shared.length} by a link`,
                (data.waiting?.length ?? 0) > 0 && `${data.waiting!.length} waiting`,
              ]
                .filter(Boolean)
                .join(", ") || "None",
        warn:
          (data?.waiting?.length ?? 0) > 0 ||
          data?.shared.some(({ state }) => state === "held" || state === "stopped") === true,
        description:
          "Links to pages and read-only copies of docs. Anyone with a public link can open it.",
      },
      error !== "" && ErrorLine(h, error),
      data?.shared.length === 0 &&
        !data.waiting?.length &&
        h.p.class("text-13 text-muted").children("Nothing is shared."),
      ...(data?.waiting ?? []).map((one) =>
        h.div
          .key(`waiting-${one.page}`)
          .class("flex flex-col gap-2 border-t border-line pt-3")
          .children(
            h.div.class("flex items-center justify-between gap-3").children(
              h.span.class("truncate-1 text-14 text-strong").children(one.title),
              Button(h, { kind: "danger", label: "Cancel publishing", pending: busy === one.page })
                .attr("aria-label", `Cancel publishing ${one.title}`)
                .disabled(busy !== "")
                .on("click", M.Ends({ page: one.page })),
            ),
            h.p.class("text-13 text-warn").attr("role", "status").children(waits(one.private)),
          ),
      ),
      ...(data?.shared ?? []).map((one) =>
        h.div
          .key(one.page)
          .class("flex flex-col gap-2 border-t border-line pt-3")
          .children(
            h.div.class("flex items-center justify-between gap-3").children(
              h.span.class("truncate-1 text-14 text-strong").children(one.title),
              Button(h, { kind: "danger", label: "End it", pending: busy === one.page })
                .attr("aria-label", `End ${one.title}`)
                .disabled(busy !== "")
                .on("click", M.Ends({ page: one.page })),
            ),
            !one.private &&
              one.state !== "stopped" &&
              Link(h, one, copied, M.Copies({ url: one.url })),
            h.p
              .class("text-13", one.state === "shown" ? "text-muted" : "text-warn")
              .attr("role", "status")
              .children(standing(one) ?? opened(one)),
          ),
      ),
    ),
})
