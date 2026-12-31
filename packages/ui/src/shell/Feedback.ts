// Feedback goes directly to the site that served this page.
// Only such a page offers it (linked/marker.ts). It stays mounted while closed, so what was typed
// is still there when it is opened again, and after a send that failed.
import { Command, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Effect, Schema } from "effect"
import { version } from "../../../../package.json"
import { linkControls } from "../linked/marker.ts"
import { Button, buttonClass } from "../ui/Button.ts"
import { areaClass } from "../ui/Field.ts"
import { Modal } from "../ui/Modal.ts"

/** The most that is taken, here as at the site. */
const limit = 4000

const Message = UiSchema.TaggedEnum({
  Typed: { text: Schema.String },
  Submitted: {},
  Sent: {},
  Failed: { why: Schema.String },
  RequestedClose: {},
  Gone: {},
})

export const FeedbackEvents = UiSchema.TaggedEnum({ Closed: {} })

const Send = Command.make(
  "feedback/Send",
  { args: { text: Schema.String, page: Schema.String } },
  ({ text, page }) =>
    Effect.promise(async () => {
      const why = await linkControls()!.feedback!({ text, page, version })
      return why === null ? Message.Sent() : Message.Failed({ why })
    }),
)

export const Feedback = Html.component({
  name: "Feedback",
  props: Schema.Struct({
    open: Schema.Boolean,
    /** The kind of page it is opened on. */
    page: Schema.String,
  }),
  model: Schema.Struct({
    text: Schema.String,
    at: Schema.Literals(["writing", "sending", "sent"]),
    error: Schema.NullOr(Schema.String),
  }),
  message: Message,
  events: FeedbackEvents,
  restore: false,
}).make({
  init: () => ({ text: "", at: "writing" as const, error: null }),
  update: {
    Typed: ($, { text }) => $.evolve({ text }),
    Submitted: ($) => {
      const text = $.model.text.trim()
      if (text === "" || $.model.at !== "writing") return $.model
      return $.evolve({ at: "sending", error: null }).run(Send.make({ text, page: $.props.page }))
    },
    Sent: ($) => $.evolve({ at: "sent", text: "" }),
    Failed: ($, { why }) => $.evolve({ at: "writing", error: why }),
    RequestedClose: ($) => $.emit(FeedbackEvents.Closed()),
    // Thanked and put away: the next time it is opened it is empty.
    Gone: ($) => ($.model.at === "sent" ? $.evolve({ at: "writing" }) : $.model),
  },
  view: (h, model) =>
    Modal(h, {
      key: "feedback",
      open: h.props.open,
      onClose: Message.RequestedClose(),
      onGone: Message.Gone(),
      // A whole screen on a phone, which keeps clear of the keyboard.
      place: "sheet",
      popupClass:
        "feedback flex flex-col max-md:h-dvh max-md:w-full max-md:rounded-none max-md:border-0",
      content: (dialog) => {
        const title = dialog
          .title(h.h2.class("text-18 font-medium text-strong"))
          .children("Send feedback")
        if (model.at === "sent")
          return h.div
            .class("flex flex-col gap-4 p-6 max-md:p-4")
            .children(
              title,
              h.p.class("text-14").attr("role", "status").children("Thank you. It reached us."),
              h.div
                .class("sheet-foot flex justify-end")
                .children(
                  dialog
                    .initialFocus(dialog.close(h.button.class("button", buttonClass("secondary"))))
                    .children("Close"),
                ),
            )
        return h.form
          .class("flex min-h-0 flex-1 flex-col gap-3 p-6 max-md:p-4")
          .on("submit", Message.Submitted(), { preventDefault: true })
          .children(
            title,
            h.label.class("flex min-h-0 flex-col gap-2 text-13 text-ink max-md:flex-1").children(
              "What went wrong, or what would make it better?",
              dialog
                .initialFocus(h.textarea.class(areaClass("min-h-0 resize-none py-2 max-md:flex-1")))
                .attr("rows", "6")
                .attr("readonly", model.at === "sending" ? "" : undefined)
                .attr("maxlength", String(limit))
                .attr("data-fixed-height", "")
                .value(model.text)
                .on("input", ({ value }) => Message.Typed({ text: value })),
            ),
            h.p
              .class("text-12 text-muted")
              .children(
                "We get your words, your email so that we can answer, and which page and version you were on. Nothing from your machine goes along.",
              ),
            model.error !== null &&
              h.p.class("text-13 text-bad").attr("role", "alert").children(model.error),
            h.div.class("sheet-foot flex flex-wrap justify-end gap-2").children(
              dialog.close(h.button.class("button", buttonClass("secondary"))).children("Cancel"),
              Button(h, {
                kind: "primary",
                type: "submit",
                label: model.at === "sending" ? "Sending…" : "Send",
              }).disabled(model.at === "sending" || model.text.trim() === ""),
            ),
          )
      },
    }),
})
