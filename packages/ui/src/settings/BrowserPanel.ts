// Settings › Connections, where agents are in the cloud: the browser that they have there
// (packages/cloud/src/browser), how long it was open today, and the sign-ins that it keeps.
import { Command, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Effect, Schema } from "effect"
import { Button } from "../ui/Button.ts"

const About = Schema.Struct({ minutes: Schema.Number, most: Schema.Number, kept: Schema.Boolean })
export const BrowserMessage = UiSchema.TaggedEnum({
  Read: { about: Schema.NullOr(About) },
  Forgets: {},
})
const ask = (path: string, method: string) =>
  Effect.promise(() =>
    fetch(path, { method })
      .then(async (one) => (one.ok ? ((await one.json()) as typeof About.Type) : null))
      .catch(() => null),
  ).pipe(Effect.map((about) => BrowserMessage.Read({ about })))
export const ReadBrowser = Command.make("browser/Read", {}, () => ask("/api/browser", "GET"))
export const ForgetSignIns = Command.make("browser/Forget", {}, () =>
  ask("/api/browser/forget", "POST"),
)

export const BrowserPanel = Html.component({
  name: "BrowserPanel",
  props: Schema.Struct({}),
  model: Schema.Struct({
    about: Schema.NullOr(About),
    busy: Schema.Boolean,
    wrong: Schema.Boolean,
  }),
  message: BrowserMessage,
}).make({
  init: ($) => $.set({ about: null, busy: false, wrong: false }).run(ReadBrowser.make()),
  update: {
    // What was not answered leaves standing what was known.
    Read: ($, { about }) =>
      $.set({ about: about ?? $.model.about, busy: false, wrong: about === null }),
    Forgets: ($) => $.evolve({ busy: true }).run(ForgetSignIns.make()),
  },
  view: (h, { about, busy, wrong }) =>
    h.section.class("mb-4 flex flex-col gap-3 border-b border-line pb-4").children(
      h.h3.class("text-14 font-medium text-strong").children("Your agents' browser"),
      h.p
        .class("text-13 text-muted")
        .children(
          "Your agents open websites in a browser of their own, in a tab beside them that you can watch. Take over there to sign in to a site: passwords, codes and card numbers are yours to type. The sign-ins are kept sealed, and go after 30 days without use.",
        ),
      about !== null &&
        h.p
          .class("text-13 text-strong")
          .attr("role", "status")
          .children(
            `Open for ${about.minutes} of ${about.most} minutes today. ${about.kept ? "It keeps sign-ins of yours." : "It keeps no sign-ins."}`,
          ),
      wrong &&
        h.p
          .class("text-13 text-bad")
          .attr("role", "alert")
          .children("Your machine did not answer. Try again in a moment."),
      about?.kept === true &&
        h.div.children(
          Button(h, { kind: "secondary", label: "Forget sign-ins", pending: busy })
            .disabled(busy)
            .on("click", BrowserMessage.Forgets()),
        ),
    ),
})
