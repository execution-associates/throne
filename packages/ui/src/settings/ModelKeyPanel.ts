import { Command, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Effect, Schema } from "effect"
import { Button } from "../ui/Button.ts"
import { fieldClass } from "../ui/Field.ts"
import { Form, FormRow } from "../ui/FormRow.ts"
import { Loading } from "../ui/Loading.ts"
import { loadModelKey, saveModelKey } from "./client.ts"
import { SettingsSectionEvents } from "./events.ts"
import { ErrorLine } from "./parts.ts"
import { OpenRow, Setting, unread } from "./Setting.ts"

export const ModelKeyPanelMessage = UiSchema.TaggedEnum({
  Loaded: { set: Schema.Boolean },
  Failed: { reason: Schema.String },
  Edited: { value: Schema.String },
  Saved: {},
  Removed: {},
  SucceededSave: { set: Schema.Boolean },
})
const M = ModelKeyPanelMessage

export const LoadModelKey = Command.make("settings/LoadModelKey", {}, () =>
  Effect.promise(async () => {
    const answer = await loadModelKey()
    return answer.ok ? M.Loaded({ set: answer.value.set }) : M.Failed({ reason: answer.reason })
  }),
)
export const SaveModelKey = Command.make(
  "settings/SaveModelKey",
  { args: { key: Schema.String }, mode: "queue" },
  ({ key }) =>
    Effect.promise(async () => {
      const answer = await saveModelKey(key)
      return answer.ok
        ? M.SucceededSave({ set: answer.value.set })
        : M.Failed({ reason: answer.reason })
    }),
)

/** Settings › Models › Your own key: the agents then run on it, and it is never shown again. */
export const ModelKeyPanel = Html.component({
  name: "ModelKeyPanel",
  props: Schema.Struct({ open: OpenRow }),
  model: Schema.Struct({
    set: Schema.NullOr(Schema.Boolean),
    draft: Schema.String,
    error: Schema.NullOr(Schema.String),
    saving: Schema.Boolean,
  }),
  message: ModelKeyPanelMessage,
  events: SettingsSectionEvents,
  restore: false,
}).make({
  init: ($) => $.set({ set: null, draft: "", error: null, saving: false }).run(LoadModelKey.make()),
  update: {
    Loaded: ($, { set }) => $.evolve({ set, error: null }),
    Failed: ($, { reason }) => $.evolve({ error: reason, saving: false }),
    Edited: ($, { value }) => $.evolve({ draft: value }),
    Saved: ($) =>
      $.model.saving || $.model.draft.trim() === ""
        ? $.model
        : $.evolve({ saving: true, error: null }).run(
            SaveModelKey.make({ key: $.model.draft.trim() }),
          ),
    Removed: ($) =>
      $.model.saving
        ? $.model
        : $.evolve({ saving: true, error: null }).run(SaveModelKey.make({ key: "" })),
    SucceededSave: ($, { set }) =>
      $.evolve({ set, draft: "", saving: false }).emit(
        SettingsSectionEvents.Noticed({
          text: set ? "Agents now run on your key." : "Your key is removed.",
        }),
      ),
  },
  view: (h, { set, draft, error, saving }) => {
    const id = h.id("model-key")
    return Setting(
      h,
      {
        section: "models",
        row: "model-key",
        open: h.props.open,
        summary: set === null ? unread(error) : set ? "In use" : "Not set",
        title: "Your own key",
        hook: "model-key",
        description:
          "With an Anthropic API key of yours, the agents here run on your account with Anthropic, which bills you for them. It is kept sealed and never shown again. Agents never see it.",
      },
      error !== null && ErrorLine(h, error),
      set === null
        ? error === null && Loading(h, "Loading…")
        : h.div.class("flex min-w-0 flex-col gap-3").children(
            Form(
              h,
              FormRow(
                h,
                { label: "API key", for: id },
                h.input
                  .id(id)
                  .class(fieldClass("max-w-field min-w-0 font-mono"))
                  .attr("type", "password")
                  .attr("spellcheck", "false")
                  .attr("autocapitalize", "off")
                  .attr("autocomplete", "new-password")
                  .attr("placeholder", set ? "Type a new one to replace it" : "sk-ant-…")
                  .value(draft)
                  .on("input", ({ value }) => M.Edited({ value })),
              ),
            ),
            h.div.class("flex gap-3").children(
              Button(h, {
                kind: "primary",
                label: saving ? "Saving…" : set ? "Replace" : "Save",
                pending: saving,
              })
                .attr("disabled", draft.trim() === "" || saving ? "" : undefined)
                .on("click", M.Saved()),
              set &&
                Button(h, { kind: "quiet", label: "Remove it" })
                  .attr("disabled", saving ? "" : undefined)
                  .on("click", M.Removed()),
            ),
          ),
    )
  },
})
