// Settings › Connections, where agents are in the cloud: the person's own Chrome for them, by Throne's
// extension (packages/cloud/extension). It only tells how that stands. What agents may do there is said
// in the extension's own window, which no page can press anything in.
import { Command, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Effect, Schema } from "effect"
import { ownChrome } from "../browser/own.ts"
import { buttonClass } from "../ui/Button.ts"
import { Setting } from "./Setting.ts"

const Own = Schema.Struct({
  stands: Schema.Literals(["missing", "unconnected", "off", "on"]),
  get: Schema.String,
})
export const OwnChromeMessage = UiSchema.TaggedEnum({ Looked: { own: Schema.NullOr(Own) } })
const looks = Effect.promise(() => ownChrome().catch(() => null)).pipe(
  Effect.map((own) => OwnChromeMessage.Looked({ own })),
)
export const LookAtChrome = Command.make("own-chrome/Look", {}, () => looks)
/** What the person does in the extension's window is seen here a moment later. */
export const LookAgain = Command.make("own-chrome/LookAgain", {}, () =>
  Effect.sleep("3 seconds").pipe(Effect.andThen(looks)),
)

const words: Record<(typeof Own.Type)["stands"], string> = {
  missing:
    "It takes Throne's extension in Chrome on a computer. Add it there, and then load this page again.",
  unconnected:
    "The extension is in this browser. Press its button beside the address, and say there that your agents may use this browser.",
  off: "Off in this browser. The extension's button beside the address turns it on.",
  on: "On in this browser, while this page is open. The extension's button beside the address has the list of sites, what was done, and the way to stop it.",
}

const short: Record<(typeof Own.Type)["stands"], string> = {
  missing: "Not in this browser",
  unconnected: "Not connected yet",
  off: "Off in this browser",
  on: "On in this browser",
}

export const OwnChromePanel = Html.component({
  name: "OwnChromePanel",
  props: Schema.Struct({ open: Schema.optional(Schema.NullOr(Schema.String)) }),
  model: Schema.Struct({ own: Schema.NullOr(Own) }),
  message: OwnChromeMessage,
}).make({
  init: ($) => $.set({ own: null }).run(LookAtChrome.make()),
  // Where throne has no such thing to say, there is nothing to look at again.
  update: {
    Looked: ($, { own }) => (own === null ? $.set({ own }) : $.set({ own }).run(LookAgain.make())),
  },
  view: (h, { own }) =>
    Setting(
      h,
      {
        section: "connections",
        row: "own-chrome",
        open: h.props.open,
        title: "Your own Chrome",
        summary: own === null ? null : short[own.stands],
        description:
          "Agents have a browser of their own. For a site that needs your sign-in, or that turns theirs away, they can use yours: only on sites you allow, each to read or to act on, in tabs of a group named Throne that you can watch. Press Throne’s toolbar button on an agent’s tab to chat beside the page. Passwords, codes and card numbers stay yours to type.",
      },
      own !== null &&
        h.p.class("text-13 text-strong").attr("role", "status").children(words[own.stands]),
      own?.stands === "missing" &&
        h.div.children(
          h.a
            .class(buttonClass("secondary"), "no-underline")
            .attr("href", own.get)
            .attr("target", "_blank")
            .attr("rel", "noreferrer")
            .children("Get the extension"),
        ),
    ),
})
