// Under a question that an agent asked at what the person didn't begin: that their answer also lets it
// act in their own Chrome, and the way to leave that out (cloud/src/browser/own-asks.ts). Throne says it
// and not the agent, whose question may look harmless.
import { Command, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Effect, Schema } from "effect"

const Lets = Schema.NullOr(Schema.Boolean)
export const OwnChromeLineMessage = UiSchema.TaggedEnum({
  Read: { lets: Lets },
  Turned: { lets: Schema.Boolean },
})
const ask = (id: string, init?: RequestInit) =>
  Effect.promise(() =>
    fetch("/api/own-chrome/asks", init)
      .then(async (one) =>
        one.ok ? ((await one.json()) as { asks: Record<string, boolean> }).asks : {},
      )
      .catch((): Record<string, boolean> => ({})),
  ).pipe(Effect.map((asks) => OwnChromeLineMessage.Read({ lets: asks[id] ?? null })))
export const ReadLets = Command.make(
  "own-chrome-line/Read",
  { args: { id: Schema.String } },
  ({ id }) => ask(id),
)
export const TurnLets = Command.make(
  "own-chrome-line/Turn",
  { args: { id: Schema.String, lets: Schema.Boolean } },
  ({ id, lets }) =>
    ask(id, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ask: id, lets }),
    }),
)

export const OwnChromeLine = Html.component({
  name: "OwnChromeLine",
  props: Schema.Struct({ ask: Schema.String }),
  model: Schema.Struct({ lets: Lets }),
  message: OwnChromeLineMessage,
}).make({
  init: ($) => $.set({ lets: null }).run(ReadLets.make({ id: $.props.ask })),
  update: {
    Read: ($, { lets }) => $.set({ lets }),
    Turned: ($, { lets }) => $.set({ lets }).run(TurnLets.make({ id: $.props.ask, lets })),
  },
  view: (h, { lets }) =>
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
          ),
        ),
})
