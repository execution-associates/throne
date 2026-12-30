// Under a question that an agent asked at what the person didn't begin: that their answer also lets it
// act in their own Chrome, and the way to leave that out (cloud/src/browser/own-asks.ts). Throne says it
// and not the agent, whose question may look harmless.
import { Command, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Effect, Schema } from "effect"

const Lets = Schema.NullOr(Schema.Boolean)
export const OwnChromeLineMessage = UiSchema.TaggedEnum({
  Read: { lets: Lets },
  /** Throne didn't say, or didn't take it: it stands as it was, which is asked again. */
  Failed: { was: Lets },
  Turned: { lets: Schema.Boolean },
})
const ask = (id: string, was: boolean | null, init?: RequestInit) =>
  Effect.promise(async () => {
    try {
      const got = await fetch("/api/own-chrome/asks", init)
      if (!got.ok) return OwnChromeLineMessage.Failed({ was })
      const { asks } = (await got.json()) as { asks: Record<string, boolean> }
      return OwnChromeLineMessage.Read({ lets: asks[id] ?? null })
    } catch {
      return OwnChromeLineMessage.Failed({ was })
    }
  })
export const ReadLets = Command.make(
  "own-chrome-line/Read",
  { args: { id: Schema.String } },
  ({ id }) => ask(id, null),
)
export const ReadAgain = Command.make(
  "own-chrome-line/ReadAgain",
  { args: { id: Schema.String, was: Lets } },
  ({ id, was }) => Effect.sleep("3 seconds").pipe(Effect.andThen(ask(id, was))),
)
export const TurnLets = Command.make(
  "own-chrome-line/Turn",
  { args: { id: Schema.String, lets: Schema.Boolean } },
  ({ id, lets }) =>
    ask(id, !lets, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ask: id, lets }),
    }),
)

export const OwnChromeLine = Html.component({
  name: "OwnChromeLine",
  props: Schema.Struct({ ask: Schema.String }),
  model: Schema.Struct({ lets: Lets, failed: Schema.Boolean }),
  message: OwnChromeLineMessage,
}).make({
  init: ($) => $.set({ lets: null, failed: false }).run(ReadLets.make({ id: $.props.ask })),
  update: {
    Read: ($, { lets }) => $.set({ lets, failed: false }),
    // A line that isn't there would say that the answer opens nothing.
    Failed: ($, { was }) =>
      $.set({ lets: was, failed: true }).run(ReadAgain.make({ id: $.props.ask, was })),
    Turned: ($, { lets }) =>
      $.set({ lets, failed: false }).run(TurnLets.make({ id: $.props.ask, lets })),
  },
  view: (h, { lets, failed }) =>
    lets === null
      ? h.div.class("hidden")
      : h.label.class("own-chrome-line flex items-start gap-2 text-13 text-strong").children(
          h.input
            .attr("type", "checkbox")
            .class("mt-1 flex-none")
            .checked(lets)
            .on("change", () => OwnChromeLineMessage.Turned({ lets: !lets })),
          h.span.children(
            "My answer also lets it act in my own Chrome, on the sites I allowed there.",
            failed && h.span.attr("role", "alert").children(" Throne didn't take that just now."),
          ),
        ),
})
