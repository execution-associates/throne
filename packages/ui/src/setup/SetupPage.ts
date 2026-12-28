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

const prompts = ["Explain this project to me", "Find a bug and suggest a fix"] as const

export const SetupMessage = UiSchema.TaggedEnum({
  Loaded: { view: SetupView, of: Schema.String },
  Failed: { reason: Schema.String, of: Schema.String },
  Ticked: {},
  /** Something of the machine's to do, and where on the page its answer belongs. */
  Asked: { of: Schema.String, method: Schema.String, path: Schema.String, body: Schema.String },
  ToggledTerminal: {},
  Copied: { text: Schema.String },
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
  Start: { empty: Schema.Boolean },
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
 * What throne does with Claude Code's traffic, said before the sign-in (the tap, tap.ts). Over the
 * link the chats a person opens cross it, encrypted between this app and the machine.
 */
const ClaudeTraffic = <Message>(h: Html.H<Message>, tap: SetupView["tap"]) =>
  tap === "off"
    ? false
    : tap === "down"
      ? h.p.class("setup-tap text-13 text-warn").attr("role", "alert").children(tapDown)
      : h.p
          .class("setup-tap text-12 text-muted")
          .children(
            `Throne on this machine reads Claude Code's traffic with Anthropic, to show replies live and hide your saved secrets from the model, and sends it to nobody but Anthropic, apart from the chats you open${linked() ? ", which reach this app encrypted" : " in Throne"}.`,
          )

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
          ? { model: view.pending.models[0] ?? "" }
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
      $.evolve({ busy: of, error: null, terminal: false, epoch: $.model.epoch + 1 }).run(
        AskSetup.make({ of, method, path, body }),
      ),
    ToggledTerminal: ($) => $.evolve({ terminal: !$.model.terminal }),
    Copied: ($, { text }) => $.evolve({ copied: text }).run(CopyCode.make({ text })),
    AskedRemove: ($, { what }) => $.evolve({ removing: what }),
    OpenedForm: ($, { changes }) =>
      $.evolve({
        form: { changes, baseUrl: "", key: "", shown: false, local: null },
        error: null,
        removing: null,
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
      $.evolve({ busy: "provider", error: null, epoch: $.model.epoch + 1 }).run(
        post("provider", "/provider", { model: $.model.model }),
      ),
    Leave: ($) => $.evolve({ busy: "page", error: null }).run(LeaveSetup.make()),
    Skipped: ($) => $.emit(SetupEvents.Left()),
    EditedFolder: ($, { value }) => $.evolve({ folder: value }),
    PickedPrompt: ($, { at }) => $.evolve({ picked: at }),
    EditedPrompt: ($, { value }) => $.evolve({ prompt: value }),
    Start: ($, { empty }) =>
      $.evolve({ busy: "agent-start", error: null }).run(
        post("agent-start", "/first-agent", {
          folder: empty ? "" : $.model.folder.trim(),
          prompt: prompts[$.model.picked] ?? $.model.prompt,
        }),
      ),
    Started: ($, { address }) => $.emit(SetupEvents.StartedAgent({ address })),
  },
  view: (h, model) => {
    const view = model.view
    const errorAt = (of: string) => model.error?.of === of && ErrorLine(h, model.error.reason)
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
          .class("mx-auto flex w-full max-w-chat flex-col gap-4 px-page pb-6 pt-4 max-md:px-3")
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

    const line = (options: {
      readonly name: string
      readonly about: string
      readonly key: string
      readonly state?: View.Input<SetupMessage, never>
      readonly actions: View.Children<SetupMessage, never>
      readonly body?: View.Children<SetupMessage, never>
    }) =>
      h.section
        .key(options.key)
        .class(
          "setup-way flex flex-col gap-3 border-b border-line py-3 first:pt-0 last:border-0 last:pb-0",
        )
        .attr("aria-label", options.name)
        .attr("data-way", options.key)
        .children(
          h.div
            .class("flex flex-wrap items-center gap-x-4 gap-y-2")
            .children(
              h.div
                .class("flex min-w-0 flex-1 flex-col gap-1 max-md:basis-full")
                .children(
                  h.h3.class("text-14 font-medium text-strong").children(options.name),
                  h.p.class("text-13 text-muted").children(options.about),
                ),
              options.state ?? false,
              h.div.class("flex flex-wrap items-center gap-2").children(...options.actions),
            ),
          ...(options.body ?? []),
        )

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
          h.div.class("flex flex-wrap items-center gap-2").children(
            Button(h, { label: "Try again" })
              .disabled(locked)
              .on("click", asked(one.tool, "/steps", { step: one.kind, tools: [one.tool] })),
            stop(one, "Not now"),
          ),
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
                h.div.class("flex flex-wrap items-center gap-2").children(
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

    const installHint = (ids: ReadonlyArray<ToolId>) =>
      Hint(
        h,
        `Runs ${ids.map((id) => `${tool(id).label}'s own installer (${tool(id).installer})`).join(" and ")} as ${view.user} on this machine.`,
      )
    const install = (of: string, ids: ReadonlyArray<ToolId>) =>
      Button(h, {
        kind: "primary",
        label: `Install ${ids.map((id) => tool(id).label).join(" and ")}`,
        pending: waiting(of),
        hook: "setup-install",
      })
        .disabled(locked)
        .on("click", asked(of, "/steps", { step: "install", tools: ids }))
    const signIn = (id: ToolId, label = "Sign in") =>
      Button(h, { kind: "primary", label, pending: waiting(id), hook: "setup-sign" })
        .disabled(locked)
        .on("click", asked(id, "/steps", { step: "sign_in", tools: [id] }))
    const remove = (what: string, words: string, go: SetupMessage, label = "Sign out") =>
      model.removing === what
        ? [
            h.span.class("text-13 text-ink").children(words),
            Button(h, { kind: "danger", label, pending: waiting(what) })
              .disabled(locked)
              .on("click", go),
            Button(h, { kind: "quiet", label: "Keep" }).on("click", M.AskedRemove({ what: null })),
          ]
        : [
            Button(h, { kind: "quiet", label })
              .disabled(locked)
              .on("click", M.AskedRemove({ what })),
          ]

    // ---- Claude ----
    const claude = tool("claude")
    const claudeStep = step("claude", "install") ?? step("claude", "sign_in")
    const claudeRow = line({
      key: "claude",
      name: "Claude",
      about: "Use your own Claude plan, in Claude Code.",
      state:
        claude.signedIn &&
        State(h, "running", claude.email ? `Signed in as ${claude.email}` : "Signed in"),
      actions: claudeStep
        ? []
        : claude.signedIn
          ? remove(
              "claude",
              "Sign Claude Code out on this machine?",
              asked("claude", "/steps", { step: "sign_out", tools: ["claude"] }),
            )
          : [claude.installed ? signIn("claude") : install("claude", ["claude"])],
      body: [
        !claude.installed && !claudeStep && installHint(["claude"]),
        !claude.signedIn && claudeStep?.state !== "failed" && ClaudeTraffic(h, view.tap),
        ...(claudeStep ? progress(claudeStep) : []),
        errorAt("claude"),
      ],
    })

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
    const codexRow = line({
      key: "codex",
      name: "Codex",
      about: "Use your own ChatGPT plan, in Oh My Pi.",
      state: both
        ? State(h, "running", "Signed in")
        : codex.signedIn && !omp.signedIn && State(h, null, "One of two sign-ins done"),
      actions:
        codexSteps.length > 0 || (ompInstall && ofCodex)
          ? []
          : both
            ? remove(
                "codex",
                "Sign Codex CLI and Oh My Pi out on this machine?",
                asked("codex", "/steps", { step: "sign_out", tools: ["codex", "omp"] }),
              )
            : lacking.length > 0
              ? [install("codex", lacking)]
              : codex.signedIn
                ? [
                    signIn("omp", "Sign Oh My Pi in"),
                    ...remove(
                      "codex",
                      "Sign Codex CLI out on this machine?",
                      asked("codex", "/steps", { step: "sign_out", tools: ["codex"] }),
                    ),
                  ]
                : [signIn("codex")],
      body: [
        h.p.class("setup-omp text-13 text-warn").children(ompUnmasked),
        lacking.length > 0 &&
          codexSteps.length === 0 &&
          !(ompInstall && ofCodex) &&
          installHint(lacking),
        codex.signedIn &&
          !omp.signedIn &&
          omp.installed &&
          !step("omp", "sign_in") &&
          Hint(
            h,
            "Codex CLI is signed in. Oh My Pi, which your agents run in, keeps a sign-in of its own: the same page once more, with a new code.",
          ),
        ...codexSteps.flatMap(progress),
        ...(ompInstall && ofCodex ? progress(ompInstall) : []),
        errorAt("codex"),
        ofCodex && errorAt("omp"),
      ],
    })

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
    const providerRow = line({
      key: "provider",
      name: "Another provider",
      about: "Use an address and a key of your own.",
      actions:
        form !== null || pending !== null
          ? []
          : [
              Button(h, {
                kind: view.providers.length === 0 ? "primary" : "secondary",
                label: view.providers.length === 0 ? "Set up" : "Add another",
                hook: "setup-add-provider",
              })
                .disabled(locked)
                .on("click", M.OpenedForm({ changes: null })),
            ],
      body: [
        ...view.providers.map((one) =>
          h.div
            .key(one.name)
            .class("setup-connected flex flex-wrap items-center gap-2")
            .attr("data-provider", one.name)
            .children(
              State(h, "running", `${one.host}, using ${one.model}`),
              h.div.class("ml-auto flex flex-wrap items-center gap-2").children(
                ...(model.removing === one.name
                  ? []
                  : [
                      Button(h, { kind: "quiet", label: "Change" })
                        .disabled(locked)
                        .on("click", M.OpenedForm({ changes: one.name })),
                    ]),
                ...remove(
                  one.name,
                  `Remove ${one.host} and its key from this machine?`,
                  asked(one.name, `/provider/${encodeURIComponent(one.name)}`, {}, "DELETE"),
                  "Remove",
                ),
              ),
              errorAt(one.name),
            ),
        ),
        providerForm,
        pick,
        // An address and a key alone run nothing: a program has to be here as well.
        view.providers.length > 0 && runs.length === 0 && !(ompInstall && !ofCodex)
          ? h.div
              .class("flex flex-col gap-2")
              .children(
                h.p
                  .class("text-13 text-warn")
                  .children(
                    "Your agents need a program to run in. Oh My Pi works with any provider.",
                  ),
                h.div.class("flex").children(install("omp", ["omp"])),
                installHint(["omp"]),
              )
          : false,
        ...(ompInstall && !ofCodex ? progress(ompInstall) : []),
        !ofCodex && errorAt("omp"),
      ],
    })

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
        Panel(
          h,
          { title: "What should your agents run on?", hook: "setup-models" },
          Intro(h, "Pick one to go on, or connect several. Each can be changed or removed later."),
          h.div.class("flex flex-col").children(claudeRow, codexRow, providerRow),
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
          .on("submit", M.Start({ empty: false }), { preventDefault: true })
          .children(
            Form(
              h,
              FormRow(
                h,
                { label: "Folder", for: h.id("folder"), key: "folder" },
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
                Hint(h, "On this machine. The agent can read and change what is in it."),
              ),
            ),
            h.div
              .class("flex flex-col gap-2 text-13 text-ink")
              .attr("role", "radiogroup")
              .attr("aria-label", "What it should do")
              .children(
                ...[...prompts, "Something else…"].map((text, at) =>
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
              }).disabled(!canStart || model.folder.trim() === ""),
              Button(h, { label: "Try it in an empty folder", hook: "setup-empty" })
                .disabled(!canStart)
                .on("click", M.Start({ empty: true })),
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
