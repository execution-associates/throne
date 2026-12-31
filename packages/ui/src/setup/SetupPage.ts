// Setting a machine up: what its agents run on, then the first of them. A fresh machine opens on
// this page, and Settings leads back to it. Everything drawn comes from the machine
// (GET /api/setup), read again while something is under way, so the page can be left at any
// point and shows the same again. A program's own sign-in runs in a terminal here: what the
// person pastes goes to that program, and no field of throne's takes it.
import { Command, Component, Subscription, UiSchema, type View } from "effect/ui"
import { Html } from "effect/ui/html"
import { Effect, Schema, Stream } from "effect"
import { request } from "../api.ts"
import { linked } from "../linked/marker.ts"
import { ErrorLine, State } from "../settings/parts.ts"
import { Mark, type MarkKind } from "../ui.ts"
import { ompUnmasked, tapDown } from "../ui/unmasked.ts"
import { writeClipboard } from "../terminal/clipboard.ts"
import { TerminalPane } from "../terminal/TerminalPane.ts"
import { Button, ButtonLink } from "../ui/Button.ts"
import { areaClass, fieldClass } from "../ui/Field.ts"
import { Form, FormRow, Hint } from "../ui/FormRow.ts"
import { HeaderBar } from "../ui/HeaderBar.ts"
import { Skeleton } from "../ui/Loading.ts"
import { Intro, Panel } from "../ui/Panel.ts"
import { Spinner } from "../ui/Spinner.ts"

const ToolId = Schema.Literals(["claude", "codex", "omp"])
type ToolId = typeof ToolId.Type

const Tool = Schema.Struct({
  id: ToolId,
  label: Schema.String,
  by: Schema.String,
  installer: Schema.String,
  installed: Schema.Boolean,
  version: Schema.NullOr(Schema.String),
  signedIn: Schema.Boolean,
  email: Schema.NullOr(Schema.String),
})
const Step = Schema.Struct({
  id: Schema.String,
  kind: Schema.Literals(["install", "sign_in"]),
  tool: ToolId,
  state: Schema.Literals(["running", "failed"]),
  address: Schema.NullOr(Schema.String),
  url: Schema.NullOr(Schema.String),
  code: Schema.NullOr(Schema.String),
  words: Schema.NullOr(Schema.String),
})
type Step = typeof Step.Type
const Provider = Schema.Struct({
  name: Schema.String,
  host: Schema.String,
  model: Schema.String,
})
export const SetupView = Schema.Struct({
  at: Schema.Literals(["models", "agent", "done"]),
  user: Schema.String,
  home: Schema.String,
  tools: Schema.Array(Tool),
  steps: Schema.Array(Step),
  providers: Schema.Array(Provider),
  pending: Schema.NullOr(
    Schema.Struct({
      host: Schema.String,
      models: Schema.Array(Schema.String),
      changes: Schema.NullOr(Schema.String),
    }),
  ),
  options: Schema.Array(
    Schema.Struct({ id: Schema.String, group: Schema.String, label: Schema.String }),
  ),
  default: Schema.NullOr(Schema.String),
  tap: Schema.Literals(["up", "down", "off"]),
})
export type SetupView = typeof SetupView.Type
const decodeView = Schema.decodeUnknownSync(SetupView)

/** The three ways side by side. */
const Way = Schema.Literals(["claude", "codex", "provider"])
type Way = typeof Way.Type

/** The first asks nothing of a folder; the others are offered once there is a project to ask about. */
const prompts = [
  "Hello, World",
  "Explain this project to me",
  "Find a bug and suggest a fix",
] as const

export const SetupMessage = UiSchema.TaggedEnum({
  Loaded: { view: SetupView, of: Schema.String },
  Failed: { reason: Schema.String, of: Schema.String },
  Ticked: {},
  /** Something of the machine's to do, and where on the page its answer belongs. */
  Asked: { of: Schema.String, method: Schema.String, path: Schema.String, body: Schema.String },
  ToggledTerminal: {},
  Copied: { text: Schema.String },
  /** One of the three, to look at below them: what it is doing, or its details. */
  Chose: { way: Way, details: Schema.Boolean },
  AskedRemove: { what: Schema.NullOr(Schema.String) },
  OpenedForm: { changes: Schema.NullOr(Schema.String) },
  ClosedForm: {},
  EditedUrl: { value: Schema.String },
  EditedKey: { value: Schema.String },
  ToggledKey: {},
  Submitted: { local: Schema.Boolean },
  FoundLocal: { address: Schema.String },
  EditedModel: { value: Schema.String },
  SubmittedModel: {},
  Leave: {},
  Skipped: {},
  EditedFolder: { value: Schema.String },
  PickedPrompt: { at: Schema.Number },
  EditedPrompt: { value: Schema.String },
  Started: { address: Schema.String },
  Start: {},
})
type SetupMessage = typeof SetupMessage.Type
const M = SetupMessage

export const SetupEvents = UiSchema.TaggedEnum({
  /** What the machine can run on changed: the pickers elsewhere read it again. */
  Changed: {},
  StartedAgent: { address: Schema.String },
  Left: {},
})

/** One request of this page's: its answer is the machine as it is after it. */
export const AskSetup = Command.make(
  "setup/Ask",
  {
    args: {
      of: Schema.String,
      method: Schema.String,
      path: Schema.String,
      body: Schema.String,
    },
  },
  ({ of, method, path, body }) =>
    Effect.promise(async () => {
      const answer = await request(
        method,
        `/api/setup${path}`,
        body === "" ? undefined : JSON.parse(body),
      )
      if (!answer.ok) return M.Failed({ reason: answer.reason, of })
      const said = answer.body as { local?: unknown; setup?: unknown; address?: unknown }
      if (of === "agent-start" && typeof said.address === "string")
        return M.Started({ address: said.address })
      if (typeof said.local === "string") return M.FoundLocal({ address: said.local })
      try {
        return M.Loaded({ view: decodeView(said.setup ?? said), of })
      } catch {
        return M.Failed({ reason: "throne's answer made no sense", of })
      }
    }),
)
/** The machine as it is. An answer from before a change the person made since is let go (`epoch`). */
const read = (epoch: number) =>
  AskSetup.make({ of: `read:${epoch}`, method: "GET", path: "", body: "" })
const post = (of: string, path: string, body: unknown = {}) =>
  AskSetup.make({ of, method: "POST", path, body: JSON.stringify(body) })
const asked = (of: string, path: string, body: unknown = {}, method = "POST") =>
  M.Asked({ of, method, path, body: method === "DELETE" ? "" : JSON.stringify(body) })

export const CopyCode = Command.make(
  "setup/CopyCode",
  { args: { text: Schema.String } },
  ({ text }) =>
    Effect.sync(() => {
      writeClipboard(text)
      return Component.noop
    }),
)
export const LeaveSetup = Command.make("setup/Leave", {}, () =>
  Effect.promise(async () => {
    const answer = await request("POST", "/api/setup/at", { at: "done" })
    return answer.ok ? M.Skipped() : M.Failed({ reason: answer.reason, of: "page" })
  }),
)

const SetupModel = Schema.Struct({
  view: Schema.NullOr(SetupView),
  /** What waits for an answer, by where on the page it was asked. */
  busy: Schema.NullOr(Schema.String),
  reading: Schema.Boolean,
  epoch: Schema.Number,
  error: Schema.NullOr(Schema.Struct({ of: Schema.String, reason: Schema.String })),
  terminal: Schema.Boolean,
  copied: Schema.NullOr(Schema.String),
  removing: Schema.NullOr(Schema.String),
  /** The way shown below the three, and whether its details are. */
  open: Schema.NullOr(Way),
  details: Schema.Boolean,
  form: Schema.NullOr(
    Schema.Struct({
      changes: Schema.NullOr(Schema.String),
      baseUrl: Schema.String,
      key: Schema.String,
      shown: Schema.Boolean,
      local: Schema.NullOr(Schema.String),
    }),
  ),
  model: Schema.String,
  folder: Schema.String,
  picked: Schema.Number,
  prompt: Schema.String,
})
type SetupModel = typeof SetupModel.Type

/**
 * What throne does with Claude Code's traffic (the tap, tap.ts). Over the link the chats a person
 * opens cross it, encrypted between this app and the machine.
 */
const claudeTraffic = (tap: SetupView["tap"]): string =>
  tap === "off"
    ? "Throne's tap is switched off on this machine, so your saved secrets are not hidden from the model and replies show only once they are whole."
    : tap === "down"
      ? tapDown
      : `Throne on this machine reads Claude Code's traffic with Anthropic, to show replies live and hide your saved secrets from the model, and sends it to nobody but Anthropic, apart from the chats you open${linked() ? ", which reach this app encrypted" : " in Throne"}.`

/** Where an answer belongs: Oh My Pi is Codex's once Codex CLI is here, else the other provider's. */
const wayOf = (of: string, view: SetupView | null): Way | null =>
  of === "claude" || of === "codex"
    ? of
    : of === "omp"
      ? view?.tools.some((one) => one.id === "codex" && one.installed)
        ? "codex"
        : "provider"
      : null

const optionsOf = (model: SetupModel) => {
  const groups = new Map<string, Array<SetupView["options"][number]>>()
  for (const one of model.view?.options ?? [])
    groups.set(one.group, [...(groups.get(one.group) ?? []), one])
  return [...groups]
}

export const SetupPage = Html.component({
  name: "SetupPage",
  props: Schema.Struct({
    painting: Schema.String,
    /** Projects this machine has, for the first agent's folder. */
    folders: Schema.Array(Schema.String),
  }),
  model: SetupModel,
  message: SetupMessage,
  events: SetupEvents,
  // A key is typed here: nothing of the page is kept in the browser's history.
  restore: false,
}).make({
  init: ($) =>
    $.set({
      view: null,
      busy: null,
      reading: true,
      epoch: 0,
      error: null,
      terminal: false,
      copied: null,
      removing: null,
      open: null,
      details: false,
      form: null,
      model: "",
      folder: "",
      picked: 0,
      prompt: "",
    }).run(read(0)),
  subscriptions: ({ model }) => [
    model.view?.steps.some((one) => one.state === "running") === true &&
      Subscription.make("follow", "1500 millis", (every) =>
        Stream.tick(every).pipe(
          Stream.drop(1),
          Stream.map(() => M.Ticked()),
        ),
      ),
  ],
  update: {
    Loaded: ($, { view, of }) => {
      const before = $.model.view
      const reread = of.startsWith("read:")
      if (reread && of !== `read:${$.model.epoch}`) return $.evolve({ reading: false })
      const mine = of === $.model.busy
      const next = $.evolve({
        view,
        reading: reread ? false : $.model.reading,
        busy: mine ? null : $.model.busy,
        error: mine || (reread && $.model.error?.of === "read") ? null : $.model.error,
        ...(mine ? { removing: null } : {}),
        // The key went to the machine: this page holds it no longer.
        ...(mine && of === "provider" ? { form: null } : {}),
        ...(view.pending !== null &&
        JSON.stringify(before?.pending) !== JSON.stringify(view.pending)
          ? { model: "" }
          : {}),
        ...($.model.folder === "" && $.props.folders[0] ? { folder: $.props.folders[0] } : {}),
      })
      return JSON.stringify(before?.options) === JSON.stringify(view.options)
        ? next
        : next.emit(SetupEvents.Changed())
    },
    Failed: ($, { reason, of }) =>
      $.evolve({
        reading: of.startsWith("read:") ? false : $.model.reading,
        busy: of === $.model.busy ? null : $.model.busy,
        // One missed look among many is no news: the next follows.
        error: of.startsWith("read:")
          ? $.model.view === null
            ? { of: "read", reason }
            : $.model.error
          : { of, reason },
      }),
    Ticked: ($) =>
      $.model.reading ? $.model : $.evolve({ reading: true }).run(read($.model.epoch)),
    Asked: ($, { of, method, path, body }) =>
      $.evolve({
        busy: of,
        error: null,
        terminal: false,
        epoch: $.model.epoch + 1,
        details: false,
        open: wayOf(of, $.model.view) ?? $.model.open,
      }).run(AskSetup.make({ of, method, path, body })),
    ToggledTerminal: ($) => $.evolve({ terminal: !$.model.terminal }),
    Copied: ($, { text }) => $.evolve({ copied: text }).run(CopyCode.make({ text })),
    Chose: ($, { way, details }) =>
      // Pressed again, it closes.
      $.evolve({
        open: $.model.open === way && $.model.details === details ? null : way,
        details: details && !($.model.open === way && $.model.details),
        removing: null,
      }),
    AskedRemove: ($, { what }) =>
      $.evolve({
        removing: what,
        details: false,
        open:
          what === null ? $.model.open : what === "claude" || what === "codex" ? what : "provider",
      }),
    OpenedForm: ($, { changes }) =>
      $.evolve({
        form: { changes, baseUrl: "", key: "", shown: false, local: null },
        error: null,
        removing: null,
        open: "provider",
        details: false,
      }),
    ClosedForm: ($) => $.evolve({ form: null, error: null }),
    EditedUrl: ($, { value }) =>
      $.model.form ? $.evolve({ form: { ...$.model.form, baseUrl: value, local: null } }) : $.model,
    EditedKey: ($, { value }) =>
      $.model.form ? $.evolve({ form: { ...$.model.form, key: value } }) : $.model,
    ToggledKey: ($) =>
      $.model.form ? $.evolve({ form: { ...$.model.form, shown: !$.model.form.shown } }) : $.model,
    Submitted: ($, { local }) => {
      const form = $.model.form
      if (!form) return $.model
      return $.evolve({
        busy: "provider",
        error: null,
        epoch: $.model.epoch + 1,
        form: { ...form, local: null },
      }).run(
        post("provider", "/provider/check", {
          baseUrl: form.baseUrl,
          key: form.key,
          local,
          changes: form.changes,
        }),
      )
    },
    FoundLocal: ($, { address }) =>
      $.evolve({
        busy: null,
        form: $.model.form ? { ...$.model.form, local: address } : null,
      }),
    EditedModel: ($, { value }) => $.evolve({ model: value }),
    SubmittedModel: ($) =>
      $.evolve({
        busy: "provider",
        error: null,
        epoch: $.model.epoch + 1,
        open: "provider",
        details: false,
      }).run(post("provider", "/provider", { model: $.model.model })),
    Leave: ($) => $.evolve({ busy: "page", error: null }).run(LeaveSetup.make()),
    Skipped: ($) => $.emit(SetupEvents.Left()),
    EditedFolder: ($, { value }) =>
      $.evolve({
        folder: value,
        ...(value.trim() === "" && $.model.picked < prompts.length ? { picked: 0 } : {}),
      }),
    PickedPrompt: ($, { at }) => $.evolve({ picked: at }),
    EditedPrompt: ($, { value }) => $.evolve({ prompt: value }),
    Start: ($) =>
      $.evolve({ busy: "agent-start", error: null }).run(
        post("agent-start", "/first-agent", {
          folder: $.model.folder.trim(),
          prompt: prompts[$.model.picked] ?? $.model.prompt,
        }),
      ),
    Started: ($, { address }) => $.emit(SetupEvents.StartedAgent({ address })),
  },
  view: (h, model) => {
    const view = model.view
    const errorAt = (of: string) => model.error?.of === of && ErrorLine(h, model.error.reason)
    // The three ways need the room; a form reads better narrower.
    const wide = view !== null && view.at !== "agent"
    const page = (...body: View.Children<SetupMessage, never>) =>
      h.div.class("view ground setup-page flex min-h-full flex-col").children(
        HeaderBar(h, {
          title: "Set up this machine",
          controls: [
            Button(h, {
              kind: "quiet",
              label: view?.at === "done" ? "Close" : "Skip for now",
              hook: "setup-skip",
            })
              .disabled(model.busy === "page")
              .on("click", M.Leave()),
          ],
        }),
        h.div
          .class(
            "mx-auto flex w-full flex-col gap-4 px-page pb-6 pt-4 max-md:px-3",
            wide ? "max-w-page" : "max-w-chat",
          )
          .children(...body),
      )
    if (view === null)
      return page(
        errorAt("read") || Skeleton(h, { label: "Looking at what this machine has…", rows: 5 }),
        model.error !== null &&
          h.div.class("flex").children(Button(h, { label: "Look again" }).on("click", M.Ticked())),
      )

    const tool = (id: ToolId) => view.tools.find((one) => one.id === id)!
    const step = (id: ToolId, kind: Step["kind"]) =>
      view.steps.find((one) => one.tool === id && one.kind === kind)
    const waiting = (of: string) => model.busy === of
    const locked = model.busy !== null

    const terminal = (address: string) =>
      h.div
        .class(
          "setup-terminal term flex h-sign-in min-h-0 min-w-0 flex-col rounded-surface border border-line bg-stage",
        )
        .children(
          TerminalPane(h, {
            key: address,
            props: {
              address,
              watching: false,
              cols: 0,
              rows: 0,
              painting: h.props.painting,
              program: null,
            },
          }),
        )
    const stop = (one: Step, label: string) =>
      Button(h, { kind: "quiet", label })
        .disabled(locked)
        .on("click", asked(one.tool, "/steps/end", { id: one.id }))
    const showTerminal = () =>
      Button(h, {
        kind: "link",
        label: model.terminal ? "Hide the terminal" : "Show the terminal",
      })
        .attr("aria-expanded", model.terminal ? "true" : "false")
        .on("click", M.ToggledTerminal())

    /** An install or a sign-in under way, or why it did not work out. */
    const progress = (one: Step): View.Children<SetupMessage, never> => {
      const { label } = tool(one.tool)
      if (one.state === "failed")
        return [
          ErrorLine(
            h,
            one.kind === "install"
              ? `${label} was not installed.`
              : `The sign-in to ${label} did not finish.`,
          ),
          one.words !== null &&
            h.pre
              .class(
                "setup-words overflow-x-auto rounded-control bg-fill p-3 font-mono text-12 whitespace-pre-wrap text-ink",
              )
              .children(one.words),
          one.kind === "sign_in" &&
            one.tool !== "claude" &&
            Hint(
              h,
              "If the page said that device codes are off, turn on device code sign-in in ChatGPT's security settings (a workspace's admin does it there), then try again.",
            ),
          h.div.class("flex flex-wrap items-center gap-2").children(stop(one, "Not now")),
        ]
      if (one.kind === "install")
        return [
          h.p
            .class("inline-flex items-center gap-2 text-13 text-ink")
            .attr("role", "status")
            .children(Spinner(h), `Installing ${label}. This can take a few minutes.`),
          h.div
            .class("flex flex-wrap items-center gap-3")
            .children(showTerminal(), stop(one, "Stop")),
          model.terminal && one.address !== null && terminal(one.address),
        ]
      const by = one.tool === "claude" ? "Anthropic" : "OpenAI"
      return [
        one.url === null
          ? h.p
              .class("inline-flex items-center gap-2 text-13 text-ink")
              .attr("role", "status")
              .children(Spinner(h), `Starting ${label}'s own sign-in…`)
          : h.ol.class("setup-do flex list-decimal flex-col gap-3 pl-6 text-13 text-ink").children(
              h.li.children(
                h.div.class("flex flex-wrap items-baseline gap-2").children(
                  ButtonLink(h, one.url, {
                    kind: "primary",
                    icon: "external",
                    label: `Open ${by}'s sign-in page`,
                    hook: "setup-sign-in",
                  })
                    .attr("target", "_blank")
                    .attr("rel", "noopener noreferrer"),
                  "It opens in your own browser.",
                ),
              ),
              one.code !== null
                ? h.li.children(
                    h.div
                      .class("flex flex-wrap items-center gap-2")
                      .children(
                        "Type this code there:",
                        h.strong
                          .class("setup-code font-mono text-18 text-strong select-all")
                          .children(one.code),
                        Button(h, { label: model.copied === one.code ? "Copied" : "Copy" }).on(
                          "click",
                          M.Copied({ text: one.code }),
                        ),
                      ),
                  )
                : h.li.children(
                    "If the page gives you a code, copy it, click in the box below, paste it and press Enter.",
                  ),
            ),
        h.p
          .class("text-12 text-muted")
          .children(
            one.tool === "omp"
              ? "Oh My Pi keeps this sign-in on this machine. Throne does not read or copy it."
              : one.tool === "codex"
                ? "Codex CLI keeps the login on this machine."
                : "Claude Code keeps the login on this machine. Throne does not open or keep it.",
          ),
        h.div
          .class("flex flex-wrap items-center gap-3")
          .children(
            h.span
              .class("inline-flex items-center gap-2 text-13 text-muted")
              .attr("role", "status")
              .children(Spinner(h), "Waiting for you to finish signing in…"),
            one.code !== null && showTerminal(),
            stop(one, "Cancel"),
          ),
        one.address !== null && (one.code === null || model.terminal) && terminal(one.address),
      ]
    }

    const installWords = (ids: ReadonlyArray<ToolId>) =>
      `Install runs ${ids.map((id) => `${tool(id).label}'s own installer (${tool(id).installer})`).join(" and ")} as ${view.user} on this machine.${ids.includes("claude") ? " Claude Code's voice input is turned on with it: type /voice in an agent to turn it off." : ""}`
    /** "Remove x?" with its two answers, below the three. */
    const confirm = (what: string, words: string, go: SetupMessage, label = "Sign out") =>
      model.removing === what &&
      h.div.class("setup-confirm flex flex-wrap items-center gap-2").children(
        h.span.class("text-13 text-ink").children(words),
        Button(h, { kind: "danger", label, pending: waiting(what) })
          .disabled(locked)
          .on("click", go),
        Button(h, { kind: "quiet", label: "Keep" }).on("click", M.AskedRemove({ what: null })),
      )
    /** The one button each way has, the same width in all three. */
    const act = (options: {
      readonly label: string
      readonly go: SetupMessage
      readonly hook: string
      readonly quiet?: boolean
      readonly pending?: boolean
      readonly free?: boolean
    }) => {
      const button = Button(h, {
        kind: options.quiet ? "secondary" : "primary",
        label: options.label,
        pending: options.pending === true,
        hook: `setup-act ${options.hook}`,
      }).on("click", options.go)
      return options.free ? button : button.disabled(locked)
    }
    const steps = (kind: Step["kind"], of: string, tools: ReadonlyArray<ToolId>) =>
      asked(of, "/steps", { step: kind, tools })
    const install = (of: string, ids: ReadonlyArray<ToolId>) =>
      act({
        label: "Install",
        go: steps("install", of, ids),
        hook: "setup-install",
        pending: waiting(of),
      })
    const signIn = (id: ToolId) =>
      act({
        label: "Sign in",
        go: steps("sign_in", id, [id]),
        hook: "setup-sign",
        pending: waiting(id),
      })
    /** While something of a way is under way or failed, its button leads to it or tries it again. */
    const actOn = (way: Way, all: ReadonlyArray<Step>) => {
      const running = all.find((one) => one.state === "running")
      if (running)
        return act({
          label: running.kind === "install" ? "Installing…" : "Signing in…",
          go: M.Chose({ way, details: false }),
          hook: "setup-show",
          quiet: true,
          free: true,
        })
      const { kind, tool: id } = all[0]!
      return act({
        label: "Try again",
        go: steps(
          kind,
          id,
          kind === "install" ? all.filter((one) => one.kind === kind).map((one) => one.tool) : [id],
        ),
        hook: "setup-again",
        pending: waiting(id),
      })
    }
    const stateOf = (all: ReadonlyArray<Step>): readonly [MarkKind | null, string] | undefined => {
      if (all.length === 0) return undefined
      const running = all.find((one) => one.state === "running")
      if (running)
        return [
          "starting",
          running.kind === "install"
            ? `Installing ${tool(running.tool).label}`
            : "Waiting for you to sign in",
        ]
      return ["error", all[0]!.kind === "install" ? "Not installed" : "Sign-in did not finish"]
    }

    interface WayView {
      readonly key: Way
      readonly name: string
      readonly about: string
      readonly state: readonly [MarkKind | null, string]
      readonly act: View.Input<SetupMessage, never>
      /** Whether the secrets are hidden from its models: the one line said of all three. */
      readonly hidden: readonly [boolean, string]
      readonly runs: string
      readonly details: ReadonlyArray<string>
      /** What it is doing or asks, full width below the three; false parts are nothing. */
      readonly work: View.Children<SetupMessage, never>
    }
    // What hiding does and does not (mask-book.ts), said where it is promised.
    const exactly =
      "Hiding a saved secret means that its exact value, of 8 characters or more, is replaced by its name before the model reads it. A value that an agent has altered, such as reversed or split, is not recognized."
    const hides = [true, "Secrets are hidden from the model."] as const

    // ---- Claude ----
    const claude = tool("claude")
    const claudeStep = step("claude", "install") ?? step("claude", "sign_in")
    const claudeSteps = claudeStep ? [claudeStep] : []
    const claudeWay: WayView = {
      key: "claude",
      name: "Claude",
      about: "Your own Claude plan.",
      state:
        stateOf(claudeSteps) ??
        (claude.signedIn
          ? ["running", claude.email ? `Signed in as ${claude.email}` : "Signed in"]
          : [null, claude.installed ? "Not signed in" : "Not installed"]),
      act: claudeStep
        ? actOn("claude", claudeSteps)
        : claude.signedIn
          ? act({
              label: "Sign out",
              go: M.AskedRemove({ what: "claude" }),
              hook: "setup-sign-out",
              quiet: true,
            })
          : claude.installed
            ? signIn("claude")
            : install("claude", ["claude"]),
      hidden:
        view.tap === "up"
          ? hides
          : [
              false,
              view.tap === "down"
                ? "Secrets are not hidden: the tap is down."
                : "Secrets are not hidden from the model.",
            ],
      runs: claude.installed ? "Runs in Claude Code." : "Installs Claude Code.",
      details: [
        ...(claude.installed ? [] : [installWords(["claude"])]),
        claudeTraffic(view.tap),
        ...(view.tap === "up" ? [exactly] : []),
        "Claude Code keeps the login on this machine. Throne does not open or keep it.",
      ],
      work: [
        confirm(
          "claude",
          "Sign Claude Code out on this machine?",
          asked("claude", "/steps", { step: "sign_out", tools: ["claude"] }),
        ),
        ...claudeSteps.flatMap(progress),
        errorAt("claude"),
      ],
    }

    // ---- Codex, in its own CLI and in Oh My Pi ----
    const codex = tool("codex")
    const omp = tool("omp")
    const lacking = (["codex", "omp"] as const).filter((id) => !tool(id).installed)
    const codexSteps = view.steps.filter(
      (one) => one.tool === "codex" || (one.tool === "omp" && one.kind === "sign_in"),
    )
    // Its install beside Codex's; on its own it is the other provider's (below).
    const ompInstall = step("omp", "install")
    const ofCodex = codex.installed || step("codex", "install") !== undefined
    const both = codex.signedIn && omp.signedIn
    const ofPlan = [...codexSteps, ...(ompInstall && ofCodex ? [ompInstall] : [])]
    const half = codex.signedIn && omp.installed && !omp.signedIn && ofPlan.length === 0
    const codexWay: WayView = {
      key: "codex",
      name: "Codex",
      about: "Your own ChatGPT plan.",
      state:
        stateOf(ofPlan) ??
        (both
          ? ["running", "Signed in"]
          : half
            ? [null, "Signed in, 1 of 2"]
            : [null, lacking.length > 0 ? "Not installed" : "Not signed in"]),
      act:
        ofPlan.length > 0
          ? actOn("codex", ofPlan)
          : both
            ? act({
                label: "Sign out",
                go: M.AskedRemove({ what: "codex" }),
                hook: "setup-sign-out",
                quiet: true,
              })
            : lacking.length > 0
              ? install("codex", lacking)
              : signIn(codex.signedIn ? "omp" : "codex"),
      hidden: [false, "Secrets are not hidden from the model."],
      runs:
        lacking.length > 0
          ? `Installs ${lacking.map((id) => tool(id).label).join(" and ")}.`
          : "Runs in Oh My Pi.",
      details: [
        ...(lacking.length > 0 ? [installWords(lacking)] : []),
        "Codex CLI and Oh My Pi each keep a sign-in of their own on this machine, so you sign in twice, on the same page.",
        ompUnmasked,
      ],
      work: [
        confirm(
          "codex",
          both
            ? "Sign Codex CLI and Oh My Pi out on this machine?"
            : "Sign Codex CLI out on this machine?",
          asked("codex", "/steps", {
            step: "sign_out",
            tools: both ? ["codex", "omp"] : ["codex"],
          }),
        ),
        ...ofPlan.flatMap(progress),
        half &&
          model.removing !== "codex" &&
          h.div
            .class("setup-half flex flex-wrap items-center gap-x-3 gap-y-2 text-13 text-ink")
            .children(
              h.p.children(
                "Codex CLI is signed in. Now Oh My Pi, which your agents run in: press Sign in again for the same page and a new code.",
              ),
              Button(h, { kind: "quiet", label: "Sign Codex CLI out" })
                .disabled(locked)
                .on("click", M.AskedRemove({ what: "codex" })),
            ),
        errorAt("codex"),
        ofCodex && errorAt("omp"),
      ],
    }

    // ---- Another provider ----
    const form = model.form
    const pending = view.pending
    const runs = [omp.installed && "Oh My Pi", claude.installed && "Claude Code"].filter(
      (one) => one !== false,
    )
    const providerForm =
      form !== null &&
      h.form
        .class("setup-provider flex flex-col gap-3")
        .attr("novalidate", "")
        .attr("aria-label", "Another provider")
        .on("submit", M.Submitted({ local: form.local !== null }), { preventDefault: true })
        .children(
          Form(
            h,
            FormRow(
              h,
              { label: "Base URL", for: h.id("url"), key: "url" },
              h.input
                .id(h.id("url"))
                .class(fieldClass("max-w-field font-mono"))
                .attr("autocomplete", "off")
                .attr("autocapitalize", "none")
                .attr("spellcheck", "false")
                .attr("placeholder", "https://api.example.com/v1")
                .value(form.baseUrl)
                .on("input", ({ value }) => M.EditedUrl({ value })),
              Hint(
                h,
                form.changes === null
                  ? "An OpenAI-compatible API. The address often ends in /v1."
                  : "Leave it empty to keep the one it has.",
              ),
            ),
            FormRow(
              h,
              { label: "API key", for: h.id("key"), key: "key" },
              h.div.class("flex w-full max-w-field items-center gap-2").children(
                h.input
                  .id(h.id("key"))
                  .class(fieldClass("font-mono"))
                  .attr("type", form.shown ? "text" : "password")
                  // Not a password of this page's: nothing should offer to save it.
                  .attr("autocomplete", "off")
                  .attr("data-1p-ignore", "")
                  .attr("spellcheck", "false")
                  .value(form.key)
                  .on("input", ({ value }) => M.EditedKey({ value })),
                Button(h, { kind: "quiet", label: form.shown ? "Hide" : "Show" })
                  .attr("aria-pressed", form.shown ? "true" : "false")
                  .on("click", M.ToggledKey()),
              ),
              Hint(
                h,
                form.changes !== null
                  ? "Leave it empty to keep the one it has. The key stays on this machine."
                  : "The key stays on this machine.",
              ),
            ),
          ),
          errorAt("provider"),
          form.local !== null &&
            h.p
              .class("setup-local text-13 text-warn")
              .attr("role", "alert")
              .children(
                `This address is on the machine's own network (${form.local}), not on the internet. Go on only if you run the provider there yourself.`,
              ),
          h.div.class("flex items-center gap-2").children(
            Button(h, {
              kind: "primary",
              type: "submit",
              label: waiting("provider")
                ? "Checking…"
                : form.local !== null
                  ? "Yes, connect to it"
                  : "Connect",
              pending: waiting("provider"),
            }).disabled(locked || (form.changes === null && form.baseUrl.trim() === "")),
            Button(h, { kind: "quiet", label: "Cancel" }).on("click", M.ClosedForm()),
          ),
        )
    const pick =
      pending !== null &&
      form === null &&
      h.form
        .class("setup-model flex flex-col gap-3")
        .attr("novalidate", "")
        .attr("aria-label", "The provider's model")
        .on("submit", M.SubmittedModel(), { preventDefault: true })
        .children(
          State(h, "running", `${pending.host} accepted the key.`),
          Form(
            h,
            FormRow(
              h,
              { label: "Model", for: h.id("model"), key: "model" },
              h.input
                .id(h.id("model"))
                .class(fieldClass("max-w-field font-mono"))
                .attr("list", h.id("models"))
                .attr("autocomplete", "off")
                .attr("autocapitalize", "none")
                .attr("spellcheck", "false")
                .attr(
                  "placeholder",
                  pending.models[0] ? `Such as ${pending.models[0]}` : "The model's name",
                )
                .value(model.model)
                .on("input", ({ value }) => M.EditedModel({ value })),
              h.datalist
                .id(h.id("models"))
                .children(
                  ...pending.models.slice(0, 300).map((id) => h.option.key(id).attr("value", id)),
                ),
              Hint(
                h,
                pending.models.length > 0
                  ? `Pick one of its ${pending.models.length}, or type a name. One short message is sent to it to see that it answers.`
                  : "Its list can't be read, so type the model's name. One short message is sent to it to see that it answers.",
              ),
            ),
          ),
          errorAt("provider"),
          h.div.class("flex items-center gap-2").children(
            Button(h, {
              kind: "primary",
              type: "submit",
              label: waiting("provider") ? "Asking it…" : "Use this model",
              pending: waiting("provider"),
            }).disabled(locked || model.model.trim() === ""),
            Button(h, { kind: "quiet", label: "Cancel" })
              .disabled(locked)
              .on("click", asked("provider-drop", "/provider/drop")),
          ),
        )
    const connected = view.providers
    const ofProvider = ompInstall && !ofCodex ? [ompInstall] : []
    const homeless = connected.length > 0 && runs.length === 0 && ofProvider.length === 0
    const providerWay: WayView = {
      key: "provider",
      name: "Another provider",
      about: "An address and a key of your own.",
      state:
        stateOf(ofProvider) ??
        (pending !== null && form === null
          ? [null, "Key accepted, pick a model"]
          : connected.length === 0
            ? [null, "Not set up"]
            : [
                homeless ? null : "running",
                connected.length === 1
                  ? `${connected[0]!.host}, ${connected[0]!.model}`
                  : `${connected.length} connected`,
              ]),
      act:
        ofProvider.length > 0
          ? actOn("provider", ofProvider)
          : connected.length === 0
            ? act({
                label: "Set up",
                go:
                  form !== null || pending !== null
                    ? M.Chose({ way: "provider", details: false })
                    : M.OpenedForm({ changes: null }),
                hook: "setup-add-provider",
                free: form !== null || pending !== null,
                quiet: form !== null || pending !== null,
              })
            : act({
                label: "Manage",
                go: M.Chose({ way: "provider", details: false }),
                hook: "setup-manage",
                quiet: true,
                free: true,
              }),
      hidden: hides,
      runs: runs.length > 0 ? `Runs in ${runs.join(" or ")}.` : "Installs Oh My Pi, if needed.",
      details: [
        "Any OpenAI-compatible API. The key stays on this machine, and Throne sends it to that address only.",
        "Your agents reach it through Throne on this machine, which hides your saved secrets in what they send.",
        exactly,
        runs.length > 0
          ? "Oh My Pi and Claude Code can both run on it."
          : `Your agents need a program to run in, so Oh My Pi is offered once it is connected. ${installWords(["omp"])}`,
      ],
      work: [
        ...(form === null && pending === null && model.open === "provider" && !model.details
          ? [
              ...connected.map((one) =>
                h.div
                  .key(one.name)
                  .class("setup-connected flex flex-wrap items-center gap-2")
                  .attr("data-provider", one.name)
                  .children(
                    State(h, "running", `${one.host}, using ${one.model}`),
                    h.div.class("ml-auto flex flex-wrap items-center gap-2 max-md:ml-0").children(
                      ...(model.removing === one.name
                        ? [
                            confirm(
                              one.name,
                              `Remove ${one.host} and its key from this machine?`,
                              asked(
                                one.name,
                                `/provider/${encodeURIComponent(one.name)}`,
                                {},
                                "DELETE",
                              ),
                              "Remove",
                            ),
                          ]
                        : [
                            Button(h, { kind: "quiet", label: "Change" })
                              .disabled(locked)
                              .on("click", M.OpenedForm({ changes: one.name })),
                            Button(h, { kind: "quiet", label: "Remove" })
                              .disabled(locked)
                              .on("click", M.AskedRemove({ what: one.name })),
                          ]),
                    ),
                    errorAt(one.name),
                  ),
              ),
              connected.length > 0 &&
                h.div.class("flex").children(
                  Button(h, { label: "Add another", hook: "setup-add-another" })
                    .disabled(locked)
                    .on("click", M.OpenedForm({ changes: null })),
                ),
            ]
          : []),
        providerForm,
        pick,
        // An address and a key alone run nothing: a program has to be here as well.
        homeless &&
          h.div.class("setup-homeless flex flex-wrap items-center gap-3").children(
            h.p
              .class("text-13 text-warn")
              .children("Your agents need a program to run in. Oh My Pi works with any provider."),
            Button(h, {
              kind: "primary",
              label: "Install Oh My Pi",
              pending: waiting("omp"),
              hook: "setup-install-omp",
            })
              .disabled(locked)
              .on("click", steps("install", "omp", ["omp"])),
          ),
        ...ofProvider.flatMap(progress),
        !ofCodex && errorAt("omp"),
      ],
    }

    // ---- the three, and what the chosen one is at, below them ----
    const ways = [claudeWay, codexWay, providerWay]
    const busyWith = (one: WayView) => one.work.some((part) => part !== false && part !== null)
    const open =
      ways.find((one) => one.key === model.open && (model.details || busyWith(one))) ??
      ways.find(busyWith)
    const detailed = open !== undefined && open.key === model.open && model.details
    const card = (one: WayView, at: number) => {
      const [mark, text] = one.state
      const shown = open?.key === one.key
      return h.section
        .key(one.key)
        .class(
          "setup-way min-w-0 rounded-surface border bg-plate p-4 shadow-lift",
          shown ? "setup-chosen border-outline" : "border-line",
        )
        .attr("aria-label", one.name)
        .attr("data-way", one.key)
        .attr("data-at", String(at))
        .children(
          h.div
            .class("flex min-w-0 flex-col gap-1")
            .children(
              h.h3.class("text-16 font-medium text-strong").children(one.name),
              h.p.class("text-13 text-muted").children(one.about),
            ),
          h.p
            .class("setup-state flex min-w-0 items-center gap-2 text-13 text-ink")
            .attr("title", text)
            .children(
              mark !== null && Mark(h, mark, false),
              h.span.class("min-w-0 truncate-1").children(text),
            ),
          one.act,
          h.div
            .class("setup-print flex flex-col gap-1 text-12")
            .children(
              h.p.class(one.hidden[0] ? "text-muted" : "text-warn").children(one.hidden[1]),
              h.p.class("text-muted").children(one.runs),
            ),
          h.div.class("flex").children(
            Button(h, { kind: "link", label: "Details", hook: "setup-details" })
              .attr("aria-expanded", detailed && shown ? "true" : "false")
              .attr("aria-label", `Details of ${one.name}`)
              .on("click", M.Chose({ way: one.key, details: true })),
          ),
        )
    }
    const below = (one: WayView, at: number) =>
      h.section
        .key("below")
        .class("setup-below min-w-0 rounded-surface border border-outline bg-plate p-4 shadow-lift")
        .attr("aria-label", `${one.name}, open`)
        .attr("data-way", one.key)
        .attr("data-at", String(at))
        .children(
          h.div
            .class("@container/panel flex min-w-0 flex-col gap-3")
            .children(
              h.h3.class("text-13 font-medium text-strong").children(one.name),
              ...(detailed
                ? [
                    h.div
                      .class("setup-detail flex max-w-prose flex-col gap-2 text-13 text-muted")
                      .children(...one.details.map((text) => h.p.key(text).children(text))),
                  ]
                : []),
              ...one.work,
            ),
        )

    const groups = optionsOf(model)
    const uses = h.div.class("setup-default flex flex-col gap-2").children(
      Form(
        h,
        FormRow(
          h,
          { label: "New agents use", for: h.id("default"), key: "default" },
          h.select
            .id(h.id("default"))
            .class(fieldClass("max-w-field"))
            .disabled(locked)
            .on("change", ({ value }) => asked("default", "/default", { option: value }))
            .children(
              view.default === null &&
                h.option
                  .key("none")
                  .attr("value", "")
                  .attr("selected", "")
                  .children("What is set in Settings"),
              ...groups.map(([label, options]) =>
                h.optgroup
                  .key(label)
                  .attr("label", label)
                  .children(
                    ...options.map((one) =>
                      h.option
                        .key(one.id)
                        .attr("value", one.id)
                        .attr("selected", one.id === view.default ? "" : undefined)
                        .children(one.label),
                    ),
                  ),
              ),
            ),
        ),
      ),
      errorAt("default"),
    )

    if (view.at !== "agent") {
      const ready = view.options.length > 0
      return page(
        h.div
          .class("setup-models flex flex-col gap-1")
          .children(
            h.h2
              .class("text-18 font-medium text-strong")
              .children("What should your agents run on?"),
            Intro(
              h,
              "Pick one to go on, or connect several. Each can be changed or removed later.",
            ),
          ),
        h.div.class("setup-ways").children(
          h.div.class("setup-grid").children(
            // What a way is at comes right after it, so that it is read there too; in columns it
            // is drawn under all three.
            ...ways.flatMap((one, at) =>
              open?.key === one.key ? [card(one, at), below(one, at)] : [card(one, at)],
            ),
          ),
        ),
        ready && Panel(h, { label: "What new agents use" }, uses),
        errorAt("page"),
        h.div.class("flex flex-wrap items-center justify-end gap-3").children(
          !ready &&
            h.span.class("text-13 text-muted").children("Connect at least one. Add more any time."),
          view.at === "done"
            ? Button(h, { kind: "primary", label: "Done", hook: "setup-done" }).on(
                "click",
                M.Leave(),
              )
            : Button(h, {
                kind: "primary",
                label: "Continue",
                pending: waiting("page"),
                hook: "setup-continue",
              })
                .disabled(!ready || locked)
                .on("click", asked("page", "/at", { at: "agent" })),
        ),
      )
    }

    const chosen = groups.flatMap(([group, options]) =>
      options
        .filter((one) => one.id === view.default)
        .map((one) => `${group} (${one.label.slice(one.label.indexOf(": ") + 2)})`),
    )[0]
    const own = model.picked === prompts.length
    const canStart = !locked && (!own || model.prompt.trim() !== "")
    return page(
      Panel(
        h,
        { title: "Start your first agent", hook: "setup-agent" },
        h.form
          .class("flex flex-col gap-3")
          .attr("novalidate", "")
          .attr("aria-label", "Start your first agent")
          .on("submit", M.Start(), { preventDefault: true })
          .children(
            Form(
              h,
              FormRow(
                h,
                { label: "Folder (optional)", for: h.id("folder"), key: "folder" },
                h.input
                  .id(h.id("folder"))
                  .class(fieldClass("max-w-field font-mono"))
                  .attr("list", h.id("folders"))
                  .attr("autocomplete", "off")
                  .attr("autocapitalize", "none")
                  .attr("spellcheck", "false")
                  .attr("placeholder", "~/projects/shop")
                  .value(model.folder)
                  .on("input", ({ value }) => M.EditedFolder({ value })),
                h.datalist
                  .id(h.id("folders"))
                  .children(...h.props.folders.map((one) => h.option.key(one).attr("value", one))),
                Hint(
                  h,
                  model.folder.trim() === ""
                    ? "Left empty, it starts in a new, empty folder."
                    : "On this machine. The agent can read and change what is in it.",
                ),
              ),
            ),
            h.div
              .class("flex flex-col gap-2 text-13 text-ink")
              .attr("role", "radiogroup")
              .attr("aria-label", "What it should do")
              .children(
                ...[...prompts, "Something else…"].flatMap((text, at) =>
                  at > 0 && at < prompts.length && model.folder.trim() === ""
                    ? []
                    : [
                        h.label
                          .key(text)
                          .class("flex cursor-pointer items-center gap-2")
                          .children(
                            h.input
                              .attr("type", "radio")
                              .attr("name", h.id("prompt"))
                              .checked(model.picked === at)
                              .on("change", M.PickedPrompt({ at })),
                            text,
                          ),
                      ],
                ),
                own &&
                  h.textarea
                    .class(areaClass("max-w-prose"))
                    .attr("rows", "3")
                    .attr("aria-label", "What the agent should do")
                    .value(model.prompt)
                    .on("input", ({ value }) => M.EditedPrompt({ value })),
              ),
            chosen !== undefined &&
              h.p
                .class("setup-runs text-13 text-muted")
                .children(
                  `It runs in ${chosen}.`,
                  view.default?.startsWith("omp:") === true &&
                    " Oh My Pi runs commands without asking first.",
                ),
            view.tap === "down" &&
              (view.default === "claude:" || /^claude:[^/]+$/.test(view.default ?? "")) &&
              h.p.class("setup-tap text-13 text-warn").attr("role", "alert").children(tapDown),
            view.default?.startsWith("omp:") === true &&
              !view.default.startsWith("omp:throne-") &&
              h.p.class("setup-omp text-13 text-warn").children(ompUnmasked),
            errorAt("agent-start"),
            h.div.class("flex flex-wrap items-center gap-2").children(
              Button(h, {
                kind: "primary",
                type: "submit",
                label: waiting("agent-start") ? "Starting…" : "Start",
                pending: waiting("agent-start"),
                hook: "setup-start",
              }).disabled(!canStart),
              Button(h, { kind: "quiet", label: "Back" })
                .disabled(locked)
                .on("click", asked("page", "/at", { at: "models" })),
            ),
          ),
      ),
      errorAt("page"),
    )
  },
})
