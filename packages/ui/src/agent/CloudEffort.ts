import { Effect, Schema } from "effect"
import { Command, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { loadHarnesses, request } from "../client.ts"
import { effortsFor, modelName } from "../domain/effort.ts"
import { EffortSelect } from "../ui/EffortSelect.ts"

const M = UiSchema.TaggedEnum({
  Loaded: { name: Schema.String, levels: Schema.Array(Schema.String) },
  Picked: { effort: Schema.String },
  Saved: {},
  Failed: { reason: Schema.String },
})

const Load = Command.make("cloudEffort/Load", { args: { model: Schema.String } }, ({ model }) =>
  Effect.promise(async () => {
    const read = await loadHarnesses("")
    if (!read.ok) return M.Failed({ reason: read.reason })
    const own = read.value.find((one) => one.id === "claude-sdk")
    return M.Loaded({
      name: own ? modelName(own, model) : "",
      levels: own ? effortsFor(own, model) : [],
    })
  }),
)

const Save = Command.make(
  "cloudEffort/Save",
  { args: { agent: Schema.String, effort: Schema.String } },
  (args) =>
    Effect.promise(async () => {
      const result = await request("POST", "/api/agents/effort", args)
      return result.ok ? M.Saved() : M.Failed({ reason: result.reason })
    }),
)

/** The fleet carries the saved choice, including changes made on another screen. */
export const CloudEffort = Html.component({
  name: "CloudEffort",
  props: Schema.Struct({ agent: Schema.String, model: Schema.String, effort: Schema.String }),
  model: Schema.Struct({
    name: Schema.String,
    levels: Schema.Array(Schema.String),
    pending: Schema.NullOr(Schema.String),
    error: Schema.NullOr(Schema.String),
  }),
  message: M,
  restore: false,
}).make({
  init: ($) =>
    $.set({ name: "", levels: [], pending: null, error: null }).run(
      Load.make({ model: $.props.model }),
    ),
  update: {
    Loaded: ($, { name, levels }) => $.evolve({ name, levels }),
    Picked: ($, { effort }) =>
      $.evolve({ pending: effort, error: null }).run(Save.make({ agent: $.props.agent, effort })),
    Saved: ($) => $.evolve({ pending: null }),
    Failed: ($, { reason }) => $.evolve({ error: reason, pending: null }),
  },
  view: (h, model) =>
    h.div
      .class("chat-session mt-2 flex min-w-0 items-center gap-1 px-2 text-13 text-muted")
      .children(
        h.span.class("truncate-1").children(model.name),
        model.levels.length > 0 &&
          EffortSelect(
            h,
            model.levels,
            model.pending ?? h.props.effort,
            (effort) => M.Picked({ effort }),
            "chat-effort caret h-6 max-w-40 cursor-pointer rounded-control border-0 bg-transparent px-2 hover:bg-fill hover:text-strong",
          )
            .disabled(model.pending !== null)
            .attr("title", "Thinking effort for the next turn"),
        model.error !== null &&
          h.span.class("text-bad").attr("role", "alert").children(model.error),
      ),
})
