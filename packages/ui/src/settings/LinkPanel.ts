// Settings › Connections, in the linked page alone: what this browser or app does with the machine
// it has open. Everything else about who gets in is decided at the machine's own terminal.
import { Command, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Effect, Schema } from "effect"
import { linkControls } from "../linked/marker.ts"
import { Button } from "../ui/Button.ts"

const Act = Schema.Literals(["invite", "lock", "leave"])
const Message = UiSchema.TaggedEnum({ Pressed: { act: Act }, Done: {} })
const Run = Command.make("link/Act", { args: { act: Act } }, ({ act }) =>
  Effect.sync(() => {
    linkControls()?.[act]()
    return Message.Done()
  }),
)

export const LinkPanel = Html.component({
  name: "LinkPanel",
  props: Schema.Struct({}),
  model: Schema.Struct({}),
  message: Message,
}).make({
  init: () => ({}),
  update: { Pressed: ($, { act }) => $.run(Run.make({ act })), Done: ($) => $ },
  view: (h) => {
    const browser = linkControls()?.name === "browser"
    const act = (label: string, does: typeof Act.Type) =>
      Button(h, { kind: "secondary", label }).on("click", Message.Pressed({ act: does }))
    return h.section
      .class("mb-4 flex flex-col gap-3 border-b border-line pb-4")
      .children(
        h.h3
          .class("text-14 font-medium text-strong")
          .children(browser ? "This browser" : "This app"),
        h.p
          .class("text-13 text-muted")
          .children(
            browser
              ? "It opens this machine with your passkey: again after 30 minutes away, and after 12 hours at most."
              : "Its key for this machine never leaves this computer. What else may open the machine is listed by throne devices, at its terminal.",
          ),
        h.div
          .class("flex flex-wrap gap-2")
          .children(
            browser && act("Connect another browser or phone", "invite"),
            act("Lock now", "lock"),
            act("Your machines", "leave"),
          ),
      )
  },
})
