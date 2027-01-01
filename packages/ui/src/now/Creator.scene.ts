import { Component } from "effect/ui"
import { HtmlCommand } from "effect/ui/html"
import { Dialog } from "effect/ui/kit"
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing"
import { Locator } from "effect/ui/testing"
import { assert, describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { Picker as PickerField, PickerEvents } from "../ui/Picker.ts"
import {
  Creator,
  CreatorEvents,
  CreatorMessage,
  LoadAgentDefaults,
  LoadBranches,
  LoadBranchStatus,
  LoadDraft,
  LoadHarnesses,
  LoadModels,
  ReadPrompt,
  Resubmit,
  StopHolding,
  SaveDraft,
  AttachPicker,
  PromptPaste,
} from "./Creator.ts"
import { ModelPicker, ModelPickerEvents, runnerValue } from "../ui/ModelPicker.ts"
import { claudeModel, ompModel, subagentModel } from "../domain/mentions.ts"
import { PromptSays } from "../client.ts"
import { ScrollsWithField } from "../ui/Mentions.ts"
import { FocusAndSelect } from "../ui/HeaderBar.ts"

const projects = [
  { name: "throne", path: "/w/throne" },
  { name: "api", path: "/w/api" },
]
const props = {
  open: true,
  kind: "git" as const,
  preset: "",
  lastKind: true,
  projects,
  things: [],
  asked: 0,
  machines: [
    { name: "devbox", label: "devbox (this machine)", ready: true },
    { name: "laptop", label: "laptop", ready: true },
  ],
  profiles: { cyber: { gateway: true, session: [], subagent: [], fast: [] } },
  providers: [
    {
      name: "codex",
      api: "codex" as const,
      baseUrl: "",
      key: "",
      models: [{ id: "gpt-6.3-astra" }],
    },
  ],
  opened: 1,
  refused: null,
  busy: false,
  made: 0,
}
const defaults = {
  kind: "git" as const,
  project: "/w/throne",
  machine: "devbox",
  // A profile a stored default once held: the dialog ignores it and opens on None.
  profile: "cyber",
  projects: {
    "/w/throne": { base: "origin/main", prefix: "you" },
    "/w/api": { prefix: "api" },
  },
}

const open = () => HtmlScene.make(Creator, props)

/** What "@" offers of each harness. */
const pool = [
  subagentModel({ name: "codex-astra", model: "codex/gpt-6.3-astra", provider: "codex" }),
  claudeModel("opus"),
]
const ompPool = [ompModel("openai-codex/gpt-6.3-astra", ""), ompModel("zai/glm-5.4", "")]
const astraToken = "@agent-throne:codex-astra"
/** Oh My Pi's own field, there only while it is what runs the agent. */
const preset = HtmlLocator.role("combobox", { name: "Model preset" })

/**
 * Settles each focus move the dialog makes, as the browser would, and answers
 * its branch reads: the start's branch is main, `behind` its upstream.
 */
const settled = <
  S extends {
    pending: ReadonlyArray<{ command: { name: string; args?: unknown } }>
    resolve: Function
  },
>(
  s: S,
  behind = 0,
) => {
  for (;;) {
    const run = s.pending.find(
      (one) =>
        one.command.name === HtmlCommand.Focus.name ||
        one.command.name === HtmlCommand.Select.name ||
        one.command.name === LoadBranches.name ||
        one.command.name === LoadBranchStatus.name ||
        one.command.name === LoadDraft.name ||
        one.command.name === LoadModels.name ||
        one.command.name === SaveDraft.name ||
        one.command.name === LoadHarnesses.name,
    )
    if (run === undefined) {
      // The prompt's paste handler runs while the prompt is shown: acknowledge it.
      for (const machine of ["", "laptop"]) {
        try {
          ;(s as unknown as { expectMount: (mount: unknown) => void }).expectMount(
            PromptPaste({ machine }),
          )
        } catch {
          // Not on screen, or on the other machine.
        }
      }
      // So are the chips under it.
      try {
        ;(s as unknown as { expectMount: (mount: unknown) => void }).expectMount(ScrollsWithField())
      } catch {
        // No chip in the prompt.
      }
      return s
    }
    if (run.command.name === HtmlCommand.Focus.name) s.resolve(HtmlCommand.Focus, { found: true })
    else if (run.command.name === HtmlCommand.Select.name)
      s.resolve(HtmlCommand.Select, { found: true })
    else if (run.command.name === LoadModels.name) {
      const { source } = run.command.args as { source: string }
      s.resolve(
        LoadModels,
        CreatorMessage.LoadedModels({ source, models: source === "claude" ? pool : ompPool }),
      )
    } else if (run.command.name === LoadDraft.name)
      s.resolve(LoadDraft, CreatorMessage.LoadedDraft({ draft: "" }))
    else if (run.command.name === SaveDraft.name) s.resolve(SaveDraft, Component.noop)
    else if (run.command.name === LoadBranchStatus.name) {
      const { project, base } = run.command.args as { project: string; base: string }
      s.resolve(
        LoadBranchStatus,
        CreatorMessage.LoadedBranchStatus({
          project,
          base,
          branch: "main",
          upstream: "origin/main",
          behind,
          ahead: 0,
        }),
      )
    } else if (run.command.name === LoadHarnesses.name) {
      const { machine } = run.command.args as { machine: string }
      s.resolve(
        LoadHarnesses,
        CreatorMessage.LoadedHarnesses({
          machine,
          models: ["@slow", "openai-codex/gpt-5.6-sol"],
          aliases: { "@slow": "anthropic/claude-opus-5-5" },
          efforts: ["off", "low", "high", "auto"],
          presets: ["cyber", "plain"],
        }),
      )
    } else {
      const { project } = run.command.args as { project: string }
      s.resolve(
        LoadBranches,
        CreatorMessage.LoadedBranches({
          project,
          current: "main",
          branches: ["main", "origin/main"],
        }),
      )
    }
  }
}

/** Presses Create, and answers what it asks about the prompt: that it says nothing, unless told. */
const create = <
  S extends {
    pending: ReadonlyArray<{ command: { name: string; args?: unknown } }>
    click: Function
    resolve: Function
  },
>(
  s: S,
  says: typeof PromptSays.Type | null = null,
): S => {
  s.click(HtmlLocator.role("button", { name: "Create agent" }))
  const run = s.pending.find((one) => one.command.name === ReadPrompt.name)
  if (run === undefined) return s
  const { key } = run.command.args as { key: string }
  s.resolve(ReadPrompt, CreatorMessage.HeardPrompt({ key, says }))
  s.resolve(StopHolding, CreatorMessage.HeldLongEnough({ hold: 1 }))
  settled(s as never)
  s.resolve(Resubmit, CreatorMessage.Submitted())
  return s
}

/** Opens Advanced, where every setting is. */
const advanced = <S extends { click: Function; expectMount: Function }>(s: S): S =>
  s
    .click(HtmlLocator.role("button", { name: "Advanced" }))
    .expectMount(AttachPicker({ machine: "" }))

const field = (name: string) => HtmlLocator.role("textbox", { name })

describe("separate creation forms", () => {
  it.effect("switching between Terminal and Scratch keeps their machine selections separate", () =>
    Effect.gen(function* () {
      const terminal = { ...props, kind: "terminal" as const, lastKind: false }
      const scratch = { ...props, kind: "scratch" as const, lastKind: false }
      const s = yield* HtmlScene.make(Creator, terminal)
      settled(
        s.resolve(
          LoadAgentDefaults,
          CreatorMessage.LoadedDefaults({ defaults: { ...defaults, machine: "laptop" } }),
        ),
      )
      s.expectMount(FocusAndSelect())
      const machine = HtmlLocator.role("combobox", { name: "Machine" })
      s.expect(machine).toHaveValue("devbox")
      settled(s.props(scratch))
      s.click(HtmlLocator.role("button", { name: "Advanced" })).expectMount(
        AttachPicker({ machine: "laptop" }),
      )
      s.expect(machine).toHaveValue("laptop")
      settled(s.props(terminal))
      s.expectMount(FocusAndSelect())
      s.expect(machine).toHaveValue("devbox")
    }),
  )

  it.effect("an old terminal default cannot redirect New agent", () =>
    Effect.gen(function* () {
      const s = yield* open()
      settled(
        s.resolve(
          LoadAgentDefaults,
          CreatorMessage.LoadedDefaults({ defaults: { ...defaults, kind: "terminal" } }),
        ),
      )
      s.expect(field("Prompt (optional)")).toExist()
      s.expect(field("Command")).toBeAbsent()
      s.expect(Locator.text("Terminal")).toBeAbsent()
    }),
  )

  it.effect("New terminal has no agent choices and keeps the requested folder", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(Creator, {
        ...props,
        kind: "terminal",
        lastKind: false,
        preset: "/w/api",
      })
      settled(s.resolve(LoadAgentDefaults, CreatorMessage.LoadedDefaults({ defaults })))
      s.expect(field("Command")).toExist()
      s.expect(field("Prompt (optional)")).toBeAbsent()
      s.expect(Locator.text("Scratch")).toBeAbsent()
      s.expect(HtmlLocator.role("button", { name: "Open terminal" })).toExist()
      s.expect(HtmlLocator.role("combobox", { name: "Folder" })).toHaveValue("api")
      s.expectMount(FocusAndSelect())
    }),
  )
})

describe("the new-agent dialog", () => {
  it.effect("a remote Git launch needs an explicit choice to use the existing checkout", () =>
    Effect.gen(function* () {
      const s = yield* open()
      settled(
        s.resolve(
          LoadAgentDefaults,
          CreatorMessage.LoadedDefaults({ defaults: { ...defaults, machine: "laptop" } }),
        ),
      )
      const create = HtmlLocator.role("button", { name: "Create agent" })
      s.expect(create).toBeDisabled()
      s.expect(Locator.text("Worktrees are local only", { exact: false })).toExist()
      s.click(HtmlLocator.role("button", { name: "Advanced" })).expectMount(
        AttachPicker({ machine: "laptop" }),
      )
      settled(s.change(HtmlLocator.role("combobox", { name: "Checkout" }), "none"))
      s.expect(create).toBeDisabled(false)
      s.expect(HtmlLocator.role("switch", { name: "Archive when finished" })).toBeAbsent()
    }),
  )

  it.effect("an offline default needs an explicit override, which closing does not save", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(Creator, {
        ...props,
        machines: props.machines.map((one) => ({ ...one, ready: one.name !== "laptop" })),
      })
      settled(
        s.resolve(
          LoadAgentDefaults,
          CreatorMessage.LoadedDefaults({ defaults: { ...defaults, machine: "laptop" } }),
        ),
      )
      const machine = HtmlLocator.role("combobox", { name: "Machine" })
      const create = HtmlLocator.role("button", { name: "Create agent" })
      s.expect(machine).toBeAbsent()
      s.expect(Locator.text("laptop is unavailable", { exact: false })).toExist()
      s.expect(create).toBeDisabled()
      s.click(HtmlLocator.role("button", { name: "Advanced" })).expectMount(
        AttachPicker({ machine: "laptop" }),
      )
      settled(s.change(machine, "devbox"))
      s.expectMount(AttachPicker({ machine: "" }))
      s.expect(create).toBeDisabled(false)
      s.expect(HtmlLocator.role("switch", { name: "Archive when finished" })).toExist()
      s.childEmit(Dialog, "creator", { _tag: "RequestedClose", reason: "escape-key" })
      s.emitted(CreatorEvents.Closed())
    }),
  )

  it.effect(
    "a base behind its upstream holds Create until it is updated with it or kept as it is",
    () =>
      Effect.gen(function* () {
        const s = yield* open()
        const local = { ...defaults, projects: { "/w/throne": { prefix: "you", base: "main" } } }
        settled(s.resolve(LoadAgentDefaults, CreatorMessage.LoadedDefaults({ defaults: local })), 2)
        // Said as soon as it is known, with the offer to bring it up to date.
        s.expect(HtmlLocator.role("button", { name: "Update main and create" })).toExist()
        s.expect(HtmlLocator.role("alert")).toHaveCount(0)
        s.type(field("Prompt (optional)"), "@throne Say hi")
        // Create asks first: nothing goes until one of the two is picked.
        settled(create(s), 2)
        s.expect(HtmlLocator.role("alert")).toHaveText(/main is 2 commits behind/)
        const made = (updateBase: boolean) =>
          CreatorEvents.Created({
            kind: "git",
            title: "Say hi",
            prompt: "throne: Say hi",
            project: "throne",
            cwd: "/w/throne",
            branch: "you/say-hi-0001",
            base: "main",
            worktree: true,
            repos: [],
            machine: "devbox",
            profile: "",
            command: "",
            prefix: "you",
            pickedProfile: "",
            harness: "claude",
            keepArgs: true,
            model: "",
            effort: "",
            preset: "",
            planMode: false,
            archiveWhenFinished: false,
            autoTitle: null,
            named: false,
            extraArgs: "",
            attachments: [],
            openAfter: true,
            updateBase,
          })
        s.click(HtmlLocator.role("button", { name: "Update main and create" }))
        s.resolve(Resubmit, CreatorMessage.Submitted())
        s.emitted(made(true))
        s.click(HtmlLocator.role("button", { name: "Create anyway" }))
        s.resolve(Resubmit, CreatorMessage.Submitted())
        s.emitted(made(false))
      }),
  )

  it.effect("with Go to off it stays for the next one: the same picks, a fresh prompt", () =>
    Effect.gen(function* () {
      const s = yield* open()
      settled(s.resolve(LoadAgentDefaults, CreatorMessage.LoadedDefaults({ defaults })))
      s.expect(HtmlLocator.role("switch", { name: "Go to agent" })).toBeChecked()
      s.click(HtmlLocator.role("switch", { name: "Go to agent" }))
      s.type(field("Prompt (optional)"), "@throne Say hi")
      create(s)
      s.emitted(
        CreatorEvents.Created({
          kind: "git",
          title: "Say hi",
          prompt: "throne: Say hi",
          project: "throne",
          cwd: "/w/throne",
          branch: "you/say-hi-0001",
          base: "origin/main",
          worktree: true,
          repos: [],
          machine: "devbox",
          profile: "",
          command: "",
          prefix: "you",
          pickedProfile: "",
          harness: "claude",
          keepArgs: true,
          model: "",
          effort: "",
          preset: "",
          planMode: false,
          archiveWhenFinished: false,
          autoTitle: null,
          named: false,
          extraArgs: "",
          attachments: [],
          openAfter: false,
          updateBase: false,
        }),
      )
      // It started: the App counts it up and moves the names' suffix on.
      s.props({ ...props, made: 1, opened: 2 })
      const made = s.subscriptions.find((key) => key.startsWith("made"))!
      settled(s.subscription(made, CreatorMessage.Made()))
      s.expect(field("Prompt (optional)")).toHaveValue("@throne ")
      s.expect(HtmlLocator.role("switch", { name: "Go to agent" })).toBeChecked(false)
      // The next one goes to the same project and machine, its name on the new suffix.
      s.type(field("Prompt (optional)"), "@throne Say bye")
      create(s)
      s.emitted(
        CreatorEvents.Created({
          kind: "git",
          title: "Say bye",
          prompt: "throne: Say bye",
          project: "throne",
          cwd: "/w/throne",
          branch: "you/say-bye-0002",
          base: "origin/main",
          worktree: true,
          repos: [],
          machine: "devbox",
          profile: "",
          command: "",
          prefix: "you",
          pickedProfile: "",
          harness: "claude",
          keepArgs: true,
          model: "",
          effort: "",
          preset: "",
          planMode: false,
          archiveWhenFinished: false,
          autoTitle: null,
          named: false,
          extraArgs: "",
          attachments: [],
          openAfter: false,
          updateBase: false,
        }),
      )
    }),
  )

  it.effect("an omp agent takes its model and thinking level in place of a profile", () =>
    Effect.gen(function* () {
      const s = yield* open()
      settled(
        s.resolve(
          LoadAgentDefaults,
          CreatorMessage.LoadedDefaults({
            defaults: { ...defaults, harness: "omp", ompModel: "@slow", ompEffort: "high" },
          }),
        ),
      )
      advanced(s)
      s.childEmit(
        ModelPicker,
        "runner",
        ModelPickerEvents.Chose({ value: runnerValue("omp", "@slow") }),
      )
      // The model and effort hold for this opening only: never kept as throne's defaults.
      s.expect(HtmlLocator.role("combobox", { name: "Thinking effort" })).toHaveValue("high")
      // No model profile for omp: it brings its own providers.
      s.expect(HtmlLocator.role("combobox", { name: "Model profile" })).toBeAbsent()
      s.change(HtmlLocator.role("combobox", { name: "Thinking effort" }), "auto")
      // omp's presets on that machine, none picked until one is chosen.
      s.expect(HtmlLocator.role("combobox", { name: "Model preset" })).toHaveValue("")
      s.change(HtmlLocator.role("combobox", { name: "Model preset" }), "cyber")
      s.expect(HtmlLocator.role("combobox", { name: "Model preset" })).toHaveValue("cyber")
      s.type(field("Prompt (optional)"), "@throne Say hi")
      create(s)
      s.emitted(
        CreatorEvents.Created({
          kind: "git",
          title: "Say hi",
          prompt: "throne: Say hi",
          project: "throne",
          cwd: "/w/throne",
          branch: "you/say-hi-0001",
          base: "origin/main",
          worktree: true,
          repos: [],
          machine: "devbox",
          profile: "",
          command: "",
          prefix: "you",
          pickedProfile: "",
          harness: "omp",
          keepArgs: true,
          model: "@slow",
          effort: "auto",
          preset: "cyber",
          planMode: false,
          archiveWhenFinished: false,
          autoTitle: null,
          named: false,
          extraArgs: "",
          attachments: [],
          openAfter: true,
          updateBase: false,
        }),
      )
    }),
  )

  it.effect("Claude Code takes its model and thinking effort too, starting on the defaults", () =>
    Effect.gen(function* () {
      const s = yield* open()
      settled(
        s.resolve(
          LoadAgentDefaults,
          CreatorMessage.LoadedDefaults({
            defaults: { ...defaults, claudeModel: "opus", claudeEffort: "high" },
          }),
        ),
      )
      advanced(s)
      // Presets are omp's: Claude Code has none to offer.
      s.expect(HtmlLocator.role("combobox", { name: "Model preset" })).toBeAbsent()
      s.change(HtmlLocator.role("combobox", { name: "Thinking effort" }), "xhigh")
      s.type(field("Prompt (optional)"), "@throne Say hi")
      create(s)
      s.emitted(
        CreatorEvents.Created({
          kind: "git",
          title: "Say hi",
          prompt: "throne: Say hi",
          project: "throne",
          cwd: "/w/throne",
          branch: "you/say-hi-0001",
          base: "origin/main",
          worktree: true,
          repos: [],
          machine: "devbox",
          profile: "",
          command: "",
          prefix: "you",
          pickedProfile: "",
          harness: "claude",
          keepArgs: true,
          model: "opus",
          effort: "xhigh",
          preset: "",
          planMode: false,
          archiveWhenFinished: false,
          autoTitle: null,
          named: false,
          extraArgs: "",
          attachments: [],
          openAfter: true,
          updateBase: false,
        }),
      )
    }),
  )

  it.effect("the linked app never keeps flags: it is not shown the ones there are", () =>
    Effect.gen(function* () {
      const globals = globalThis as { __throneLinked?: boolean }
      yield* Effect.addFinalizer(() => Effect.sync(() => delete globals.__throneLinked))
      globals.__throneLinked = true
      const s = yield* open()
      settled(s.resolve(LoadAgentDefaults, CreatorMessage.LoadedDefaults({ defaults })))
      advanced(s)
      s.type(field("Extra CLI args"), "--verbose")
      s.type(field("Prompt (optional)"), "@throne Say hi")
      create(s)
      s.emitted(
        CreatorEvents.Created({
          kind: "git",
          title: "Say hi",
          prompt: "throne: Say hi",
          project: "throne",
          cwd: "/w/throne",
          branch: "you/say-hi-0001",
          base: "origin/main",
          worktree: true,
          repos: [],
          machine: "devbox",
          profile: "",
          command: "",
          prefix: "you",
          pickedProfile: "",
          harness: "claude",
          keepArgs: false,
          model: "",
          effort: "",
          preset: "",
          planMode: false,
          archiveWhenFinished: false,
          autoTitle: null,
          named: false,
          extraArgs: "--verbose",
          attachments: [],
          openAfter: true,
          updateBase: false,
        }),
      )
    }),
  )

  it.effect("a gateway pick starts Claude Code on that model without a named profile", () =>
    Effect.gen(function* () {
      const s = yield* open()
      settled(
        s.resolve(
          LoadAgentDefaults,
          CreatorMessage.LoadedDefaults({ defaults: { ...defaults, machine: "devbox" } }),
        ),
      )
      advanced(s)
      s.childEmit(
        ModelPicker,
        "runner",
        ModelPickerEvents.Chose({ value: runnerValue("claude", "codex/gpt-6.3-astra") }),
      )
      s.expect(Locator.text("Claude.ai connectors won’t load", { exact: false })).toExist()
      s.type(field("Prompt (optional)"), "@throne Say hi")
      create(s)
      s.emitted(
        CreatorEvents.Created({
          kind: "git",
          title: "Say hi",
          prompt: "throne: Say hi",
          project: "throne",
          cwd: "/w/throne",
          branch: "you/say-hi-0001",
          base: "origin/main",
          worktree: true,
          repos: [],
          machine: "devbox",
          profile: "",
          command: "",
          prefix: "you",
          pickedProfile: "",
          harness: "claude",
          keepArgs: true,
          model: "codex/gpt-6.3-astra",
          effort: "",
          preset: "",
          planMode: false,
          archiveWhenFinished: false,
          autoTitle: null,
          named: false,
          extraArgs: "",
          attachments: [],
          openAfter: true,
          updateBase: false,
        }),
      )
    }),
  )

  it.effect("starts on throne's default project, with that project's own base", () =>
    Effect.gen(function* () {
      const s = yield* open()
      settled(s.resolve(LoadAgentDefaults, CreatorMessage.LoadedDefaults({ defaults })))
      s.type(field("Prompt (optional)"), "@throne Fix login")
      create(s)
      s.emitted(
        CreatorEvents.Created({
          kind: "git",
          title: "Fix login",
          prompt: "throne: Fix login",
          project: "throne",
          cwd: "/w/throne",
          branch: "you/fix-login-0001",
          base: "origin/main",
          worktree: true,
          repos: [],
          machine: "devbox",
          profile: "",
          command: "",
          prefix: "you",
          pickedProfile: "",
          harness: "claude",
          keepArgs: true,
          model: "",
          effort: "",
          preset: "",
          planMode: false,
          archiveWhenFinished: false,
          autoTitle: null,
          named: false,
          extraArgs: "",
          attachments: [],
          openAfter: true,
          updateBase: false,
        }),
      )
    }),
  )

  it.effect("the last kind Scratch opens on an empty prompt and a new folder", () =>
    Effect.gen(function* () {
      const s = yield* open()
      settled(
        s.resolve(
          LoadAgentDefaults,
          CreatorMessage.LoadedDefaults({ defaults: { ...defaults, kind: "scratch" } }),
        ),
      )
      s.expect(field("Prompt (optional)")).toHaveValue("")
      s.expect(HtmlLocator.role("combobox", { name: "Checkout" })).toBeAbsent()
    }),
  )

  it.effect("two repositories get a worktree each, in a scratch agent's folder", () =>
    Effect.gen(function* () {
      const s = yield* open()
      s.resolve(
        LoadDraft,
        CreatorMessage.LoadedDraft({
          draft:
            "Port the retry from [api](throne://repo/w/api) into [throne](throne://repo/w/throne)",
        }),
      )
      settled(s.resolve(LoadAgentDefaults, CreatorMessage.LoadedDefaults({ defaults })))
      advanced(s)
      s.expect(field("Prompt (optional)")).toHaveValue("Port the retry from @api into @throne")
      s.expect(Locator.text("with a worktree each of api and throne", { exact: false })).toExist()
      settled(
        s.childEmit(PickerField, "base:/w/api", PickerEvents.Chose({ value: "origin/release" })),
      )
      create(s)
      s.emitted(
        CreatorEvents.Created({
          kind: "scratch",
          title: "Port the retry from api into throne",
          prompt: "Port the retry from api into throne",
          project: "scratch",
          cwd: "port-the-retry-from-0001",
          branch: null,
          base: "",
          worktree: false,
          repos: [
            { project: "/w/api", base: "origin/release", updateBase: false },
            { project: "/w/throne", base: "origin/main", updateBase: false },
          ],
          machine: "devbox",
          profile: "",
          command: "",
          prefix: "",
          pickedProfile: "",
          harness: "claude",
          keepArgs: true,
          model: "",
          effort: "",
          preset: "",
          planMode: false,
          archiveWhenFinished: false,
          autoTitle: null,
          named: false,
          extraArgs: "",
          attachments: [],
          openAfter: true,
          updateBase: false,
        }),
      )
      // With one taken out it is a Git agent in the other.
      settled(s.click(HtmlLocator.role("button", { name: "Remove api" })))
      s.expect(field("Prompt (optional)")).toHaveValue("Port the retry from into @throne")
      s.expect(HtmlLocator.role("combobox", { name: "Checkout" })).toHaveValue("worktree")
    }),
  )

  it.effect("with no base, a branch only behind is not asked about", () =>
    Effect.gen(function* () {
      const s = yield* open()
      const local = { ...defaults, projects: { "/w/throne": { prefix: "you" } } }
      settled(s.resolve(LoadAgentDefaults, CreatorMessage.LoadedDefaults({ defaults: local })), 2)
      s.expect(HtmlLocator.role("button", { name: "Update main and create" })).toBeAbsent()
      s.expect(HtmlLocator.role("alert")).toHaveCount(0)
    }),
  )

  it.effect("several repositories behind their upstreams are asked about at once", () =>
    Effect.gen(function* () {
      const s = yield* open()
      s.resolve(
        LoadDraft,
        CreatorMessage.LoadedDraft({
          draft: "[api](throne://repo/w/api) and [throne](throne://repo/w/throne)",
        }),
      )
      settled(
        s.resolve(
          LoadAgentDefaults,
          CreatorMessage.LoadedDefaults({
            defaults: {
              ...defaults,
              projects: { "/w/api": { base: "main" }, "/w/throne": { base: "main" } },
            },
          }),
        ),
        2,
      )
      create(s)
      settled(s, 2)
      s.expect(HtmlLocator.role("alert")).toHaveText(
        /api: main is 2 commits behind.*throne: main is 2 commits behind/s,
      )
      s.expect(HtmlLocator.role("button", { name: "Update and create" })).toExist()
    }),
  )

  it.effect(
    "a model the prompt opens with runs it, on its own harness; one named later helps",
    () =>
      Effect.gen(function* () {
        const s = yield* open()
        const token = "^openai-codex/gpt-6.3-astra"
        s.resolve(
          LoadDraft,
          CreatorMessage.LoadedDraft({ draft: `${token} what uses the RAM? Ask ^zai/glm-5.4 too` }),
        )
        settled(
          s.resolve(
            LoadAgentDefaults,
            CreatorMessage.LoadedDefaults({ defaults: { ...defaults, kind: "scratch" } }),
          ),
        )
        advanced(s)
        s.expect(preset).toExist()
        s.expect(Locator.text("Helpers: glm-5.4")).toExist()
        create(s)
        s.emitted(
          CreatorEvents.Created({
            kind: "scratch",
            title: "what uses the RAM? Ask glm-5.4 too",
            prompt: "what uses the RAM? Ask ^zai/glm-5.4 too",
            project: "scratch",
            cwd: "what-uses-the-ram-0001",
            branch: null,
            base: "",
            worktree: false,
            repos: [],
            machine: "devbox",
            profile: "",
            command: "",
            prefix: "",
            pickedProfile: "",
            harness: "omp",
            keepArgs: false,
            model: "openai-codex/gpt-6.3-astra",
            effort: "",
            preset: "",
            planMode: false,
            archiveWhenFinished: false,
            autoTitle: null,
            named: false,
            extraArgs: "",
            attachments: [],
            openAfter: true,
            updateBase: false,
          }),
        )
        // Without them the form's own choice is back.
        settled(s.type(field("Prompt (optional)"), "what uses the RAM?"))
        s.expect(preset).toBeAbsent()
      }),
  )

  it.effect("a provider's model runs Claude Code; picking the other harness makes it words", () =>
    Effect.gen(function* () {
      const s = yield* open()
      s.resolve(
        LoadDraft,
        CreatorMessage.LoadedDraft({ draft: `Fix it. Have ${astraToken} review it` }),
      )
      settled(
        s.resolve(
          LoadAgentDefaults,
          CreatorMessage.LoadedDefaults({
            defaults: { ...defaults, kind: "scratch", harness: "omp" },
          }),
        ),
      )
      advanced(s)
      // Named later it only helps, but it still settles the harness.
      s.expect(preset).toBeAbsent()
      s.expect(field("Prompt (optional)")).toHaveValue("Fix it. Have @gpt-6.3-astra review it")
      s.childEmit(
        ModelPicker,
        "runner",
        ModelPickerEvents.Chose({ value: runnerValue("omp", "zai/glm-5.4") }),
      )
      s.expect(preset).toExist()
      s.expect(Locator.text("Only words now", { exact: false })).toExist()
    }),
  )

  it.effect(
    "a repository's name that was typed, not picked, holds Create until it is settled",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(Creator, {
          ...props,
          kind: "scratch",
          lastKind: false,
          projects: [
            { name: "infra", path: "/w/infra" },
            { name: "old/infra", path: "/w/old/infra" },
          ],
        })
        settled(s.resolve(LoadAgentDefaults, CreatorMessage.LoadedDefaults({ defaults })))
        s.type(field("Prompt (optional)"), "Add the unit to @infra, then stop")
        create(s)
        s.expect(HtmlLocator.role("alert")).toHaveText(/2 repositories\. Which one\?/)
        settled(s.click(HtmlLocator.role("button", { name: "/w/old/infra" })))
        s.expect(field("Prompt (optional)")).toHaveValue("Add the unit to @old/infra, then stop")
        advanced(s)
        s.expect(HtmlLocator.role("combobox", { name: "Checkout" })).toHaveValue("worktree")
      }),
  )

  it.effect("picking another repository brings its own base and prefix; Create carries them", () =>
    Effect.gen(function* () {
      const s = yield* open()
      settled(s.resolve(LoadAgentDefaults, CreatorMessage.LoadedDefaults({ defaults })))
      advanced(s)
      s.childEmit(PickerField, "home", PickerEvents.Chose({ value: "/w/api" }))
      settled(s)
      s.expect(field("Branch prefix")).toHaveValue("api")
      settled(s.childEmit(PickerField, "base", PickerEvents.Chose({ value: "origin/release-2" })))
      s.type(field("Prompt (optional)"), "@api Fix login")
      create(s)
      s.emitted(
        CreatorEvents.Created({
          kind: "git",
          title: "Fix login",
          prompt: "api: Fix login",
          project: "api",
          cwd: "/w/api",
          branch: "api/fix-login-0001",
          base: "origin/release-2",
          worktree: true,
          repos: [],
          machine: "devbox",
          profile: "",
          command: "",
          prefix: "api",
          pickedProfile: "",
          harness: "claude",
          keepArgs: true,
          model: "",
          effort: "",
          preset: "",
          planMode: false,
          archiveWhenFinished: false,
          autoTitle: null,
          named: false,
          extraArgs: "",
          attachments: [],
          openAfter: true,
          updateBase: false,
        }),
      )
    }),
  )

  it.effect(
    "Advanced as today's throne: plan mode, auto-title, extra flags and attachments ride the Create",
    () =>
      Effect.gen(function* () {
        const s = yield* open()
        settled(
          s.resolve(
            LoadAgentDefaults,
            CreatorMessage.LoadedDefaults({ defaults: { ...defaults, extraArgs: "--verbose" } }),
          ),
        )
        s.click(HtmlLocator.role("button", { name: /Advanced/ })).expectMount(
          AttachPicker({ machine: "" }),
        )
        s.expect(field("Extra CLI args")).toHaveValue("--verbose")
        s.click(HtmlLocator.role("switch", { name: "Start in plan mode" }))
        s.click(HtmlLocator.role("switch", { name: /Auto-title from the prompt/ }))
        s.mounted(AttachPicker, { state: "landed", text: "/u/a.png\n/u/b.txt" })
        s.expect(HtmlLocator.role("list", { name: "Attachments" })).toHaveText(/a\.png.*b\.txt/s)
        s.click(HtmlLocator.role("button", { name: "Remove b.txt" }))
        s.type(field("Prompt (optional)"), "@throne Look")
        create(s)
        s.emitted(
          CreatorEvents.Created({
            kind: "git",
            title: "Look",
            prompt: "throne: Look",
            project: "throne",
            cwd: "/w/throne",
            branch: "you/look-0001",
            base: "origin/main",
            worktree: true,
            repos: [],
            machine: "devbox",
            profile: "",
            command: "",
            prefix: "you",
            pickedProfile: "",
            harness: "claude",
            keepArgs: true,
            model: "",
            effort: "",
            preset: "",
            planMode: true,
            archiveWhenFinished: false,
            autoTitle: false,
            named: true,
            extraArgs: "--verbose",
            attachments: ["/u/a.png"],
            openAfter: true,
            updateBase: false,
          }),
        )
      }),
  )

  it.effect("the model profile is None unless one was picked: the person's own Claude Code", () =>
    Effect.gen(function* () {
      const s = yield* open()
      const { profile: _, ...noProfile } = defaults
      settled(s.resolve(LoadAgentDefaults, CreatorMessage.LoadedDefaults({ defaults: noProfile })))
      // Every setting is under Advanced; the form itself says what they come to.
      s.expect(HtmlLocator.role("combobox", { name: "Thinking effort" })).toBeAbsent()
      s.expect(Locator.text("Runs on Claude Code (default model).", { exact: false })).toExist()
      advanced(s)
      s.expect(HtmlLocator.role("combobox", { name: "Thinking effort" })).toExist()
      s.expect(HtmlLocator.role("option", { name: "None" })).toExist()
      s.expect(Locator.text("Runs on your Claude Code subscription.")).toExist()
    }),
  )
})

describe("the prompt's paste", () => {
  it.effect("a pasted file reads as its shorthand, and is kept by its path", () =>
    Effect.gen(function* () {
      const path = "/home/you/.throne/uploads/dropped-files/clipboard-x.png"
      const s = yield* open()
      settled(s.resolve(LoadAgentDefaults, CreatorMessage.LoadedDefaults({ defaults })))
      const prompt = HtmlLocator.role("textbox", { name: "Prompt (optional)" })
      s.type(prompt, "look at this please")
      s.mounted(PromptPaste, {
        phase: "sending",
        files: [{ id: "a", image: true }],
        start: 8,
        end: 8,
      })
        .expect(HtmlLocator.role("status"))
        .toHaveText("Uploading the file…")
      s.expect(prompt).toHaveValue("look at [Image\u00a01] this please")
      // Create waits for it: it has no path yet.
      s.expect(HtmlLocator.role("button", { name: "Uploading…" })).toExist()
      s.mounted(PromptPaste, { phase: "landed", id: "a", path })
        .expect(prompt)
        .toHaveValue("look at [Image\u00a01] this please")
      settled(s)
      s.childEmit(Dialog, "creator", { _tag: "RequestedClose", reason: "escape-key" })
      const save = s.pending.find((run) => run.command.name === SaveDraft.name)
      assert.include(
        (save?.command.args as { draft?: string } | undefined)?.draft ?? "",
        `look at ${path} this please`,
      )
      s.emitted(CreatorEvents.Closed())
      s.resolve(SaveDraft, Component.noop)
    }),
  )

  it.effect("a refused file's shorthand goes, and says why", () =>
    Effect.gen(function* () {
      const s = yield* open()
      settled(s.resolve(LoadAgentDefaults, CreatorMessage.LoadedDefaults({ defaults })))
      const prompt = HtmlLocator.role("textbox", { name: "Prompt (optional)" })
      s.type(prompt, "look at  this")
      s.mounted(PromptPaste, {
        phase: "sending",
        files: [{ id: "a", image: false }],
        start: 8,
        end: 8,
      })
        .expect(prompt)
        .toHaveValue("look at [Attachment\u00a01] this")
      settled(s)
      s.mounted(PromptPaste, { phase: "failed", id: "a", reason: "file too large" })
        .expect(HtmlLocator.role("alert"))
        .toHaveText("Could not paste it: file too large")
      s.expect(prompt).toHaveValue("look at this")
    }),
  )
})

describe("the prompt's draft", () => {
  it.effect("opens on the prompt throne kept, and closing keeps what was typed since", () =>
    Effect.gen(function* () {
      const s = yield* open()
      s.resolve(LoadDraft, CreatorMessage.LoadedDraft({ draft: "Pick up here" }))
      settled(s.resolve(LoadAgentDefaults, CreatorMessage.LoadedDefaults({ defaults })))
      s.expect(field("Prompt (optional)")).toHaveValue("Pick up here")
      s.type(field("Prompt (optional)"), "Pick up here, then go on")
      s.childEmit(Dialog, "creator", { _tag: "RequestedClose", reason: "escape-key" })
      const save = s.pending.find((run) => run.command.name === SaveDraft.name)
      if (
        (save?.command.args as { draft?: string } | undefined)?.draft !== "Pick up here, then go on"
      )
        throw new Error(`the draft was not saved: ${JSON.stringify(save?.command.args)}`)
      s.emitted(CreatorEvents.Closed())
      s.resolve(SaveDraft, Component.noop)
    }),
  )

  it.effect("a prompt typed before the draft came is kept over it", () =>
    Effect.gen(function* () {
      const s = yield* open()
      settled(s.resolve(LoadAgentDefaults, CreatorMessage.LoadedDefaults({ defaults })))
      // settled answered the draft as empty; a typed prompt then stays as typed.
      s.type(field("Prompt (optional)"), "Typed first")
      s.expect(field("Prompt (optional)")).toHaveValue("Typed first")
      s.childEmit(Dialog, "creator", { _tag: "RequestedClose", reason: "escape-key" })
      const save = s.pending.find((run) => run.command.name === SaveDraft.name)
      if ((save?.command.args as { draft?: string } | undefined)?.draft !== "Typed first")
        throw new Error(`the draft was not saved: ${JSON.stringify(save?.command.args)}`)
      s.emitted(CreatorEvents.Closed())
      s.resolve(SaveDraft, Component.noop)
    }),
  )
})

describe("a kept draft the form opens differently", () => {
  it.effect("goes to the repository the form was opened on, and stays as it was kept", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(Creator, { ...props, preset: "/w/api", lastKind: true })
      s.resolve(
        LoadDraft,
        CreatorMessage.LoadedDraft({ draft: "[throne](throne://repo/w/throne) fix the login" }),
      )
      settled(s.resolve(LoadAgentDefaults, CreatorMessage.LoadedDefaults({ defaults })))
      s.expect(field("Prompt (optional)")).toHaveValue("@api fix the login")
      // Nothing was typed: the draft is the person's own, not this.
      assert.isUndefined(s.subscriptions.find((key) => key.startsWith("draft")))
      s.type(field("Prompt (optional)"), "@api fix the login now")
      assert.isDefined(s.subscriptions.find((key) => key.startsWith("draft")))
    }),
  )

  it.effect("two providers' models of one name stay two when the draft comes back", () =>
    Effect.gen(function* () {
      const s = yield* open()
      s.resolve(
        LoadDraft,
        CreatorMessage.LoadedDraft({
          draft: "@agent-throne:one-flash fix it, with @agent-throne:two-flash",
        }),
      )
      s.resolve(LoadAgentDefaults, CreatorMessage.LoadedDefaults({ defaults }))
      s.resolve(
        LoadModels,
        CreatorMessage.LoadedModels({
          source: "claude",
          models: ["one", "two"].map((provider) =>
            subagentModel({ name: `${provider}-flash`, model: `${provider}/flash`, provider }),
          ),
        }),
      )
      settled(s)
      s.expect(field("Prompt (optional)")).toHaveValue("@flash fix it, with @two-flash")
      s.expect(Locator.text("Runs on Claude Code (one/flash)", { exact: false })).toExist()
    }),
  )

  it.effect("a model the prompt closes with runs it", () =>
    Effect.gen(function* () {
      const s = yield* open()
      s.resolve(LoadDraft, CreatorMessage.LoadedDraft({ draft: "lint . ^zai/glm-5.4" }))
      settled(s.resolve(LoadAgentDefaults, CreatorMessage.LoadedDefaults({ defaults })))
      s.expect(Locator.text("(zai/glm-5.4)", { exact: false })).toExist()
      create(s)
      s.emitted(
        CreatorEvents.Created({
          kind: "scratch",
          title: "lint .",
          prompt: "lint .",
          project: "scratch",
          cwd: "lint-0001",
          branch: null,
          base: "",
          worktree: false,
          repos: [],
          machine: "devbox",
          profile: "",
          command: "",
          prefix: "",
          pickedProfile: "",
          harness: "omp",
          keepArgs: false,
          model: "zai/glm-5.4",
          effort: "",
          preset: "",
          planMode: false,
          archiveWhenFinished: false,
          autoTitle: null,
          named: false,
          extraArgs: "",
          attachments: [],
          openAfter: true,
          updateBase: false,
        }),
      )
    }),
  )

  it.effect("a leading model no list has holds Create, and never runs another in its place", () =>
    Effect.gen(function* () {
      const s = yield* open()
      s.resolve(
        LoadDraft,
        CreatorMessage.LoadedDraft({ draft: "@agent-throne:gone-model fix the login" }),
      )
      settled(s.resolve(LoadAgentDefaults, CreatorMessage.LoadedDefaults({ defaults })))
      s.expect(Locator.text("is not a model throne offers now", { exact: false })).toExist()
      s.expect(HtmlLocator.role("button", { name: "Create agent" })).toBeDisabled()
    }),
  )

  it.effect("a model named in one prompt is not kept as the harness of the next", () =>
    Effect.gen(function* () {
      const s = yield* open()
      s.resolve(LoadDraft, CreatorMessage.LoadedDraft({ draft: "^zai/glm-5.4 hello" }))
      settled(
        s.resolve(
          LoadAgentDefaults,
          CreatorMessage.LoadedDefaults({
            defaults: { ...defaults, kind: "scratch", extraArgs: "--verbose" },
          }),
        ),
      )
      create(s)
      s.emitted(
        CreatorEvents.Created({
          kind: "scratch",
          title: "hello",
          prompt: "hello",
          project: "scratch",
          cwd: "hello-0001",
          branch: null,
          base: "",
          worktree: false,
          repos: [],
          machine: "devbox",
          profile: "",
          command: "",
          prefix: "",
          pickedProfile: "",
          harness: "omp",
          keepArgs: false,
          model: "zai/glm-5.4",
          effort: "",
          preset: "",
          planMode: false,
          archiveWhenFinished: false,
          autoTitle: null,
          named: false,
          extraArgs: "",
          attachments: [],
          openAfter: true,
          updateBase: false,
        }),
      )
      // Taken out again, the form's own harness is back with its flags.
      settled(s.type(field("Prompt (optional)"), "hello"))
      advanced(s)
      s.expect(field("Extra CLI args")).toHaveValue("--verbose")
    }),
  )
})

describe("a refused Create", () => {
  it.effect("says why beside the button", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(Creator, { ...props, refused: "throne did not answer" })
      settled(s.resolve(LoadAgentDefaults, CreatorMessage.LoadedDefaults({ defaults })))
      s.expect(Locator.text("Could not start it: throne did not answer")).toExist()
    }),
  )

  it.effect("a model picked and the dialog closed is forgotten; typed fields are kept", () =>
    Effect.gen(function* () {
      const s = yield* open()
      settled(
        s.resolve(
          LoadAgentDefaults,
          CreatorMessage.LoadedDefaults({ defaults: { ...defaults, claudeModel: "opus" } }),
        ),
      )
      advanced(s)
      s.childEmit(
        ModelPicker,
        "runner",
        ModelPickerEvents.Chose({ value: runnerValue("claude", "sonnet") }),
      )
      s.type(field("Extra CLI args"), "--verbose")
      s.childEmit(Dialog, "creator", { _tag: "RequestedClose", reason: "escape-key" })
      // Typed fields are kept on close; the model is not, so the next opening starts on the defaults.
      s.emitted(
        CreatorEvents.Changed({ change: { extraArgs: "--verbose" } }),
        CreatorEvents.Closed(),
      )
    }),
  )

  it.effect("closing before anything was changed keeps throne's defaults as they are", () =>
    Effect.gen(function* () {
      const s = yield* open()
      settled(s.resolve(LoadAgentDefaults, CreatorMessage.LoadedDefaults({ defaults })))
      s.childEmit(Dialog, "creator", { _tag: "RequestedClose", reason: "escape-key" })
      s.emitted(CreatorEvents.Closed())
    }),
  )
})

describe("what the prompt says of the settings", () => {
  const draft =
    "Port the retry from [api](throne://repo/w/api) into [throne](throne://repo/w/throne)"
  const said = {
    home: "throne",
    effort: "high" as const,
    plan: true,
    archive: false,
    inPlace: false,
  }
  const opened = () =>
    Effect.gen(function* () {
      const s = yield* open()
      s.resolve(LoadDraft, CreatorMessage.LoadedDraft({ draft }))
      settled(s.resolve(LoadAgentDefaults, CreatorMessage.LoadedDefaults({ defaults })))
      return s
    })
  /** Typing pauses, and the prompt is read. */
  const heard = (s: Effect.Success<ReturnType<typeof opened>>) => {
    s.subscription(
      s.subscriptions.find((key) => key.startsWith("read"))!,
      CreatorMessage.PausedToRead(),
    )
    const { key } = s.pending.find((one) => one.command.name === ReadPrompt.name)!.command.args as {
      key: string
    }
    settled(s.resolve(ReadPrompt, CreatorMessage.HeardPrompt({ key, says: said })))
  }

  it.effect("it works in the repository most of the work is in, with a worktree of the rest", () =>
    Effect.gen(function* () {
      const s = yield* opened()
      heard(s)
      s.expect(Locator.text("From your prompt:", { exact: false })).toHaveText(
        "From your prompt: most of the work is in throne, high effort, a plan first.",
      )
      create(s)
      s.emitted(
        CreatorEvents.Created({
          kind: "git",
          title: "Port the retry from api into throne",
          prompt: "Port the retry from api into throne",
          project: "throne",
          cwd: "/w/throne",
          branch: "you/port-the-retry-from-0001",
          base: "origin/main",
          worktree: true,
          repos: [{ project: "/w/api", base: "", updateBase: false }],
          machine: "devbox",
          profile: "",
          command: "",
          prefix: "you",
          pickedProfile: "",
          harness: "claude",
          keepArgs: true,
          model: "",
          effort: "high",
          preset: "",
          planMode: true,
          archiveWhenFinished: false,
          autoTitle: null,
          named: false,
          extraArgs: "",
          attachments: [],
          openAfter: true,
          updateBase: false,
        }),
      )
    }),
  )

  it.effect("what is set by hand stays, whatever the prompt says", () =>
    Effect.gen(function* () {
      const s = yield* opened()
      advanced(s)
      s.change(HtmlLocator.role("combobox", { name: "Thinking effort" }), "low")
      settled(s.childEmit(PickerField, "home", PickerEvents.Chose({ value: "/w/api" })))
      heard(s)
      s.expect(HtmlLocator.role("combobox", { name: "Thinking effort" })).toHaveValue("low")
      s.expect(Locator.text("Works in api", { exact: false })).toExist()
      s.expect(Locator.text("From your prompt:", { exact: false })).toHaveText(
        "From your prompt: a plan first.",
      )
    }),
  )

  it.effect("Settings say who may read it, and the form changes that for one launch", () =>
    Effect.gen(function* () {
      const s = yield* open()
      s.resolve(LoadDraft, CreatorMessage.LoadedDraft({ draft }))
      settled(
        s.resolve(
          LoadAgentDefaults,
          CreatorMessage.LoadedDefaults({ defaults: { ...defaults, readWithDecision: false } }),
        ),
      )
      advanced(s)
      const decision = HtmlLocator.role("switch", { name: /with the decision model/ })
      const naming = HtmlLocator.role("switch", { name: /with the naming model/ })
      s.expect(decision).toBeChecked(false)
      s.expect(naming).toBeChecked()
      heard(s)
      s.expect(Locator.text("From your prompt:", { exact: false })).toExist()
      // With nobody left to read it, what it said is gone and Create asks nobody.
      settled(s.click(naming))
      s.expect(Locator.text("From your prompt:", { exact: false })).toBeAbsent()
      s.click(HtmlLocator.role("button", { name: "Create agent" }))
      assert.isUndefined(s.pending.find((one) => one.command.name === ReadPrompt.name))
      s.emitted(
        CreatorEvents.Created({
          kind: "scratch",
          title: "Port the retry from api into throne",
          prompt: "Port the retry from api into throne",
          project: "scratch",
          cwd: "port-the-retry-from-0001",
          branch: null,
          base: "",
          worktree: false,
          repos: [
            { project: "/w/api", base: "", updateBase: false },
            { project: "/w/throne", base: "origin/main", updateBase: false },
          ],
          machine: "devbox",
          profile: "",
          command: "",
          prefix: "",
          pickedProfile: "",
          harness: "claude",
          keepArgs: true,
          model: "",
          effort: "",
          preset: "",
          planMode: false,
          archiveWhenFinished: false,
          autoTitle: null,
          named: false,
          extraArgs: "",
          attachments: [],
          openAfter: true,
          updateBase: false,
        }),
      )
    }),
  )

  /** Presses Create on a prompt not read yet, which holds it. */
  const held = (s: Effect.Success<ReturnType<typeof opened>>) => {
    s.click(HtmlLocator.role("button", { name: "Create agent" }))
    const args = s.pending.find((one) => one.command.name === ReadPrompt.name)!.command.args as {
      key: string
    }
    return args
  }

  it.effect("a Create still waiting goes with the form it was pressed in", () =>
    Effect.gen(function* () {
      const s = yield* opened()
      const { key } = held(s)
      s.childEmit(Dialog, "creator", { _tag: "RequestedClose", reason: "escape-key" })
      s.emitted(CreatorEvents.Closed())
      settled(s.resolve(ReadPrompt, CreatorMessage.HeardPrompt({ key, says: said })))
      s.resolve(StopHolding, CreatorMessage.HeldLongEnough({ hold: 1 }))
      assert.isUndefined(s.pending.find((one) => one.command.name === Resubmit.name))
    }),
  )

  it.effect("a wait ends in its time though the prompt changed under it", () =>
    Effect.gen(function* () {
      const s = yield* opened()
      advanced(s)
      const { key } = held(s)
      settled(s.click(HtmlLocator.role("button", { name: "Remove api" })))
      s.resolve(StopHolding, CreatorMessage.HeldLongEnough({ hold: 1 }))
      s.expect(HtmlLocator.role("button", { name: "Create agent" })).toBeDisabled(false)
      s.resolve(Resubmit, CreatorMessage.Submitted())
      s.emitted(
        CreatorEvents.Created({
          kind: "git",
          title: "Port the retry from into throne",
          prompt: "Port the retry from into throne",
          project: "throne",
          cwd: "/w/throne",
          branch: "you/port-the-retry-from-0001",
          base: "origin/main",
          worktree: true,
          repos: [],
          machine: "devbox",
          profile: "",
          command: "",
          prefix: "you",
          pickedProfile: "",
          harness: "claude",
          keepArgs: true,
          model: "",
          effort: "",
          preset: "",
          planMode: false,
          archiveWhenFinished: false,
          autoTitle: null,
          named: false,
          extraArgs: "",
          attachments: [],
          openAfter: true,
          updateBase: false,
        }),
      )
      s.resolve(ReadPrompt, CreatorMessage.HeardPrompt({ key, says: said }))
    }),
  )

  it.effect("a Create that waits never runs the terminal form switched to meanwhile", () =>
    Effect.gen(function* () {
      const s = yield* opened()
      const { key } = held(s)
      s.props({ ...props, kind: "terminal", asked: 1 })
      s.expectMount(FocusAndSelect())
      s.type(field("Command"), "rm -r build")
      s.resolve(StopHolding, CreatorMessage.HeldLongEnough({ hold: 1 }))
      s.resolve(ReadPrompt, CreatorMessage.HeardPrompt({ key, says: said }))
      assert.isUndefined(s.pending.find((one) => one.command.name === Resubmit.name))
      s.expect(HtmlLocator.role("button", { name: "Open terminal" })).toBeDisabled(false)
    }),
  )

  it.effect("a base picked for a repository stays with it when the prompt makes it home", () =>
    Effect.gen(function* () {
      const s = yield* opened()
      advanced(s)
      settled(
        s.childEmit(PickerField, "base:/w/throne", PickerEvents.Chose({ value: "origin/release" })),
      )
      heard(s)
      s.expect(Locator.text("in a new worktree from origin/release", { exact: false })).toExist()
    }),
  )

  it.effect("what one prompt said is not kept for the next, too short to read", () =>
    Effect.gen(function* () {
      const s = yield* opened()
      heard(s)
      settled(s.type(field("Prompt (optional)"), "Fix typos"))
      s.expect(Locator.text("From your prompt:", { exact: false })).toBeAbsent()
      s.expect(Locator.text("high effort", { exact: false })).toBeAbsent()
    }),
  )

  it.effect("Create goes through when nothing ever answers", () =>
    Effect.gen(function* () {
      const s = yield* opened()
      s.click(HtmlLocator.role("button", { name: "Create agent" }))
      const { key } = s.pending.find((one) => one.command.name === ReadPrompt.name)!.command
        .args as { key: string }
      s.expect(HtmlLocator.role("button", { name: "Creating…" })).toBeDisabled()
      s.resolve(StopHolding, CreatorMessage.HeldLongEnough({ hold: 1 }))
      s.resolve(Resubmit, CreatorMessage.Submitted())
      s.emitted(
        CreatorEvents.Created({
          kind: "scratch",
          title: "Port the retry from api into throne",
          prompt: "Port the retry from api into throne",
          project: "scratch",
          cwd: "port-the-retry-from-0001",
          branch: null,
          base: "",
          worktree: false,
          repos: [
            { project: "/w/api", base: "", updateBase: false },
            { project: "/w/throne", base: "origin/main", updateBase: false },
          ],
          machine: "devbox",
          profile: "",
          command: "",
          prefix: "",
          pickedProfile: "",
          harness: "claude",
          keepArgs: true,
          model: "",
          effort: "",
          preset: "",
          planMode: false,
          archiveWhenFinished: false,
          autoTitle: null,
          named: false,
          extraArgs: "",
          attachments: [],
          openAfter: true,
          updateBase: false,
        }),
      )
      s.resolve(ReadPrompt, CreatorMessage.HeardPrompt({ key, says: null }))
    }),
  )
})
