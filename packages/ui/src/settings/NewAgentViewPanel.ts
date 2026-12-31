import { Command, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Machine } from "@throne/protocol"
import { Effect, Schema } from "effect"
import {
  Harness as CloudHarness,
  loadAgentDefaults,
  loadHarnesses,
  loadNewAgentView,
  saveAgentDefaults,
  setNewAgentView,
} from "../client.ts"
import { availableDefault, effortsFor, modelName } from "../domain/effort.ts"
import { EffortSelect } from "../ui/EffortSelect.ts"
import { inCloud } from "../linked/marker.ts"
import { fieldClass } from "../ui/Field.ts"
import { Form, FormRow, Hint } from "../ui/FormRow.ts"
import { Loading } from "../ui/Loading.ts"
import { Segmented } from "../ui/Segmented.ts"
import { SettingsSectionEvents } from "./events.ts"
import { ErrorLine } from "./parts.ts"
import { OpenRow, Setting, unread } from "./Setting.ts"

const View = Schema.Literals(["chat", "terminal"])
const Harness = Schema.Literals(["claude", "omp", "claude-sdk"])
const harnesses: ReadonlyArray<readonly [typeof Harness.Type, string]> = [
  ["claude", "Claude Code"],
  ["omp", "Oh My Pi"],
  ["claude-sdk", "Claude on API credits"],
]

export const NewAgentViewPanelMessage = UiSchema.TaggedEnum({
  SucceededLoad: { view: View },
  Picked: { view: View },
  SucceededSave: { view: View },
  Failed: { reason: Schema.String },
  ReceivedMachine: { machine: Schema.String },
  PickedMachine: { machine: Schema.String },
  MachineFailed: { reason: Schema.String },
  ReceivedHarness: {
    harness: Harness,
    model: Schema.optionalKey(Schema.String),
    effort: Schema.optionalKey(Schema.String),
  },
  PickedEffort: { effort: Schema.String },
  SavedEffort: { effort: Schema.String },
  ReceivedOwnModel: { model: Schema.String, catalog: Schema.optionalKey(CloudHarness) },
  PickedHarness: { harness: Harness },
  HarnessFailed: { reason: Schema.String },
  ReceivedServer: { on: Schema.Boolean },
  PickedServer: { on: Schema.Boolean },
  ServerFailed: { reason: Schema.String },
})
const M = NewAgentViewPanelMessage

export const LoadNewAgentView = Command.make("settings/LoadNewAgentView", {}, () =>
  Effect.promise(async () => {
    const answer = await loadNewAgentView()
    return answer.ok ? M.SucceededLoad({ view: answer.value }) : M.Failed({ reason: answer.reason })
  }),
)

export const SaveNewAgentView = Command.make(
  "settings/SaveNewAgentView",
  { args: { view: View } },
  ({ view }) =>
    Effect.promise(async () => {
      const answer = await setNewAgentView(view)
      return answer.ok
        ? M.SucceededSave({ view: answer.value })
        : M.Failed({ reason: answer.reason })
    }),
)

// The local machine is stored by omission, so it follows the server's name.
const machineResult = (answer: Awaited<ReturnType<typeof loadAgentDefaults>>) =>
  answer.ok
    ? M.ReceivedMachine({ machine: answer.value.machine ?? "" })
    : M.MachineFailed({ reason: answer.reason })

export const LoadDefaultMachine = Command.make("settings/LoadDefaultMachine", {}, () =>
  Effect.promise(async () => machineResult(await loadAgentDefaults())),
)

export const SaveDefaultMachine = Command.make(
  "settings/SaveDefaultMachine",
  {
    args: { machine: Schema.NullOr(Schema.String) },
  },
  ({ machine }) => Effect.promise(async () => machineResult(await saveAgentDefaults({ machine }))),
)

const harnessResult = (answer: Awaited<ReturnType<typeof loadAgentDefaults>>) =>
  answer.ok
    ? M.ReceivedHarness({
        harness: answer.value.harness ?? "claude",
        model: answer.value.claudeModel ?? "",
        effort: answer.value.claudeEffort ?? "",
      })
    : M.HarnessFailed({ reason: answer.reason })

export const LoadDefaultHarness = Command.make("settings/LoadDefaultHarness", {}, () =>
  Effect.promise(async () => harnessResult(await loadAgentDefaults())),
)

// A cloud machine's agents are throne's own, and run on the first of its models unless another is picked.
export const LoadOwnModel = Command.make("settings/LoadOwnModel", {}, () =>
  Effect.promise(async () => {
    const answer = await loadHarnesses("")
    const own = answer.ok ? answer.value.find((one) => one.id === "claude-sdk") : undefined
    // A machine of one's own has the harness in no list of its server's.
    // By its plain name: nothing before it, which could say whose it is.
    return M.ReceivedOwnModel({
      model: own ? modelName(own, "") : "",
      ...(own ? { catalog: own } : {}),
    })
  }),
)

const SaveEffort = Command.make(
  "settings/SaveEffort",
  { args: { effort: Schema.String } },
  ({ effort }) =>
    Effect.promise(async () => {
      const answer = await saveAgentDefaults({ claudeEffort: effort || null })
      return answer.ok
        ? M.SavedEffort({ effort: answer.value.claudeEffort ?? "" })
        : M.HarnessFailed({ reason: answer.reason })
    }),
)

// The CLI flags kept were typed for the harness before: another one would not know them.
export const SaveDefaultHarness = Command.make(
  "settings/SaveDefaultHarness",
  { args: { harness: Harness } },
  ({ harness }) =>
    Effect.promise(async () =>
      harnessResult(await saveAgentDefaults({ harness, extraArgs: null })),
    ),
)

const serverResult = (answer: Awaited<ReturnType<typeof loadAgentDefaults>>) =>
  answer.ok
    ? M.ReceivedServer({ on: answer.value.ownServer !== "off" })
    : M.ServerFailed({ reason: answer.reason })

export const LoadOwnServer = Command.make("settings/LoadOwnServer", {}, () =>
  Effect.promise(async () => serverResult(await loadAgentDefaults())),
)

export const SaveOwnServer = Command.make(
  "settings/SaveOwnServer",
  { args: { on: Schema.Boolean } },
  ({ on }) =>
    Effect.promise(async () =>
      serverResult(await saveAgentDefaults({ ownServer: on ? null : "off" })),
    ),
)

export const NewAgentViewPanel = Html.component({
  name: "NewAgentViewPanel",
  props: Schema.Struct({ open: OpenRow, core: Schema.String, machines: Schema.Array(Machine) }),
  model: Schema.Struct({
    view: Schema.NullOr(View),
    error: Schema.NullOr(Schema.String),
    machine: Schema.NullOr(Schema.String),
    saving: Schema.NullOr(Schema.String),
    machineError: Schema.NullOr(Schema.String),
    harness: Schema.NullOr(Harness),
    ownModel: Schema.String,
    catalog: Schema.NullOr(CloudHarness),
    defaultModel: Schema.String,
    effort: Schema.String,
    savingEffort: Schema.NullOr(Schema.String),
    savingHarness: Schema.NullOr(Harness),
    harnessError: Schema.NullOr(Schema.String),
    server: Schema.NullOr(Schema.Boolean),
    savingServer: Schema.NullOr(Schema.Boolean),
    serverError: Schema.NullOr(Schema.String),
  }),
  message: NewAgentViewPanelMessage,
  events: SettingsSectionEvents,
  restore: false,
}).make({
  init: ($) =>
    $.set({
      view: null,
      error: null,
      machine: null,
      saving: null,
      machineError: null,
      harness: null,
      ownModel: "",
      catalog: null,
      defaultModel: "",
      effort: "",
      savingEffort: null,
      savingHarness: null,
      harnessError: null,
      server: null,
      savingServer: null,
      serverError: null,
    })
      .run(LoadNewAgentView.make())
      .run(LoadDefaultHarness.make())
      .run(LoadOwnModel.make())
      .run(LoadDefaultMachine.make())
      .run(LoadOwnServer.make()),
  update: {
    ReceivedMachine: ($, { machine }) => $.evolve({ machine, saving: null, machineError: null }),
    PickedMachine: ($, { machine }) =>
      $.model.saving !== null
        ? $.model
        : $.evolve({ saving: machine, machineError: null }).run(
            SaveDefaultMachine.make({ machine: machine || null }),
          ),
    MachineFailed: ($, { reason }) => $.evolve({ saving: null, machineError: reason }),
    ReceivedHarness: ($, { harness, model, effort }) =>
      $.evolve({
        harness,
        defaultModel: model ?? "",
        effort: effort ?? "",
        savingEffort: null,
        savingHarness: null,
        harnessError: null,
      }),
    SavedEffort: ($, { effort }) => $.evolve({ effort, savingEffort: null }),
    PickedEffort: ($, { effort }) =>
      $.evolve({ savingEffort: effort, harnessError: null }).run(SaveEffort.make({ effort })),
    ReceivedOwnModel: ($, { model, catalog }) =>
      $.evolve({ ownModel: model, catalog: catalog ?? null }),
    PickedHarness: ($, { harness }) =>
      $.model.savingHarness !== null || harness === $.model.harness
        ? $.model
        : $.evolve({ savingHarness: harness, harnessError: null }).run(
            SaveDefaultHarness.make({ harness }),
          ),
    HarnessFailed: ($, { reason }) =>
      $.evolve({ savingHarness: null, savingEffort: null, harnessError: reason }),
    ReceivedServer: ($, { on }) => $.evolve({ server: on, savingServer: null, serverError: null }),
    PickedServer: ($, { on }) =>
      $.model.savingServer !== null || on === $.model.server
        ? $.model
        : $.evolve({ savingServer: on, serverError: null }).run(SaveOwnServer.make({ on })),
    ServerFailed: ($, { reason }) => $.evolve({ savingServer: null, serverError: reason }),
    SucceededLoad: ($, { view }) => $.evolve({ view, error: null }),
    Picked: ($, { view }) =>
      view === $.model.view
        ? $.model
        : $.evolve({ view, error: null }).run(SaveNewAgentView.make({ view })),
    SucceededSave: ($, { view }) =>
      $.evolve({ view, error: null }).emit(
        SettingsSectionEvents.Noticed({
          text: view === "chat" ? "Agents open on their Chat" : "Agents open on their Terminal",
        }),
      ),
    Failed: ($, { reason }) => $.evolve({ error: reason }),
  },
  view: (h, model) => {
    const { core, machines } = h.props
    const picked = model.saving ?? model.machine
    const selected = picked === core ? "" : picked
    const harness = model.savingHarness ?? model.harness
    const active = model.catalog
      ? availableDefault(model.catalog, model.defaultModel)
      : model.defaultModel
    const name = model.catalog ? modelName(model.catalog, active) : model.ownModel
    const own = harness === "claude-sdk" ? name : ""
    const levels = model.catalog ? effortsFor(model.catalog, active) : []
    const server = model.savingServer ?? model.server
    const missing = selected && !machines.some((one) => one.name === selected)
    return Setting(
      h,
      {
        section: "agents",
        row: "new",
        open: h.props.open,
        summary:
          model.machine === null || model.view === null || harness === null
            ? unread(model.harnessError ?? model.machineError ?? model.error)
            : `${own || harnesses.find(([id]) => id === harness)![1]} on ${selected || core || "this machine"}, opens on ${model.view === "chat" ? "Chat" : "Terminal"}`,
        title: "New agent defaults",
        hook: "new-agent-view",
      },
      Form(
        h,
        FormRow(
          h,
          { label: "Default agent", for: h.id("harness") },
          harness === null
            ? model.harnessError === null && Loading(h, "Loading…")
            : own
              ? h.p
                  .id(h.id("harness"))
                  .attr("role", "group")
                  .attr("aria-label", "Default agent")
                  .children(`Throne's own agent, on ${own}`)
              : h.select
                  .id(h.id("harness"))
                  .class(fieldClass("max-w-field"))
                  .disabled(model.savingHarness !== null)
                  .value(harness)
                  .on("change", ({ value }) => {
                    const picked = harnesses.find(([id]) => id === value)
                    return picked && M.PickedHarness({ harness: picked[0] })
                  })
                  .children(
                    harnesses.map(([id, label]) =>
                      h.option
                        .key(id)
                        .attr("value", id)
                        .selected(harness === id)
                        .children(label),
                    ),
                  ),
          model.harnessError !== null && ErrorLine(h, model.harnessError),
          model.catalog &&
            active !== model.defaultModel &&
            Hint(
              h,
              `Your saved model ${model.defaultModel} is unavailable. New agents use ${name || "the first available model"}.`,
            ),
          Hint(
            h,
            "What a new agent runs. Another one picked in the New agent form is for that launch only.",
          ),
        ),
        own !== "" &&
          levels.length > 0 &&
          FormRow(
            h,
            { label: "Thinking effort", for: h.id("effort") },
            EffortSelect(
              h,
              levels,
              model.savingEffort ?? model.effort,
              (effort) => M.PickedEffort({ effort }),
              fieldClass("max-w-field"),
            )
              .id(h.id("effort"))
              .disabled(model.savingEffort !== null),
          ),
        FormRow(
          h,
          { label: "Default machine", for: h.id("machine") },
          model.machine === null
            ? model.machineError === null && Loading(h, "Loading…")
            : h.select
                .id(h.id("machine"))
                .class(fieldClass("max-w-field"))
                .disabled(model.saving !== null)
                .value(selected ?? "")
                .on("change", ({ value }) => M.PickedMachine({ machine: value }))
                .children(
                  h.option
                    .key("")
                    .attr("value", "")
                    .selected(selected === "")
                    .children(core ? `${core} (this machine)` : "This machine"),
                  missing &&
                    h.option
                      .key(selected)
                      .attr("value", selected)
                      .selected(true)
                      .disabled(true)
                      .children(`${selected} (unavailable)`),
                  machines.map((one) =>
                    h.option
                      .key(one.name)
                      .attr("value", one.name)
                      .selected(selected === one.name)
                      .children(one.state === "connected" ? one.name : `${one.name} (offline)`),
                  ),
                ),
          model.machineError !== null && ErrorLine(h, model.machineError),
          Hint(
            h,
            "New agents start here. Choose another machine under Advanced for a single launch.",
          ),
        ),
        FormRow(
          h,
          { label: "Default view" },
          model.error !== null && ErrorLine(h, model.error),
          model.view === null
            ? model.error === null && Loading(h, "Loading…")
            : Segmented(h, {
                label: "What an agent opens on",
                items: [
                  { label: "Chat", on: model.view === "chat", message: M.Picked({ view: "chat" }) },
                  {
                    label: "Terminal",
                    on: model.view === "terminal",
                    message: M.Picked({ view: "terminal" }),
                  },
                ],
              }),
          Hint(h, "Existing agents keep their view. Phones always open Chat."),
        ),
        // A cloud machine runs neither of those the row is about.
        !inCloud() &&
          FormRow(
            h,
            { label: "Throne's tools" },
            model.serverError !== null && ErrorLine(h, model.serverError),
            server === null
              ? model.serverError === null && Loading(h, "Loading…")
              : Segmented(h, {
                  label: "Whether agents get Throne's own MCP server",
                  items: [
                    { label: "On", on: server, message: M.PickedServer({ on: true }) },
                    { label: "Off", on: !server, message: M.PickedServer({ on: false }) },
                  ],
                }),
            Hint(
              h,
              "Claude Code and Oh My Pi on this machine get Throne's own MCP server, unless they have it already. It counts from an agent's next start.",
            ),
          ),
      ),
    )
  },
})
