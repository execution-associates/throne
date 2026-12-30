// Settings › Connections, where agents are in the cloud: the browser that they have there
// (packages/cloud/src/browser), how long it was open today, and the sign-ins that it keeps.
import { Command, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Effect, Schema } from "effect"
import { byOwnClock } from "../domain/time.ts"
import { Button } from "../ui/Button.ts"
import { ErrorLine } from "./parts.ts"
import { Setting, unread } from "./Setting.ts"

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
  props: Schema.Struct({ open: Schema.optional(Schema.NullOr(Schema.String)) }),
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
  view: (h, { about, busy, wrong }) => {
    const spent = about !== null && about.minutes >= about.most
    return Setting(
      h,
      {
        section: "connections",
        row: "browser",
        open: h.props.open,
        title: "Your agents' browser",
        summary:
          about === null
            ? unread(wrong ? "no answer" : null)
            : `${about.kept ? "Keeps sign-ins" : "No sign-ins"} · open ${about.minutes} of ${about.most} minutes today`,
        description:
          "Your agents open websites in a browser of their own, in a tab beside the chat where you can watch. When a site wants you to sign in, press Take over there, do it yourself, and give the browser back. Throne keeps the sign-in, sealed, so you needn't do it each time, for 30 days after it was last used.",
      },
      about !== null &&
        h.p
          .class("text-13 text-strong")
          .attr("role", "status")
          .children(
            spent
              ? byOwnClock(
                  "It was open for as long as it may be today. It works again from 00:00 UTC.",
                )
              : `It was open for ${about.minutes} of the ${about.most} minutes it has for today.`,
          ),
      wrong && ErrorLine(h, "Your machine did not answer. Try again in a moment."),
      about !== null &&
        (about.kept
          ? h.div.children(
              Button(h, { kind: "secondary", label: "Forget sign-ins", pending: busy })
                .disabled(busy)
                .on("click", BrowserMessage.Forgets()),
            )
          : h.p.class("text-13 text-muted").children("It keeps no sign-ins.")),
    )
  },
})
