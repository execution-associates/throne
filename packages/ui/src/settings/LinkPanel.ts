// Settings › Server, in the linked page alone: what this browser or app does with the machine
// it has open. Everything else about who gets in is decided at the machine's own terminal.
import { Command, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Effect, Schema } from "effect"
import { linkControls } from "../linked/marker.ts"
import { Button } from "../ui/Button.ts"
import { fieldClass } from "../ui/Field.ts"

const Act = Schema.Literals(["people", "invite", "lock", "leave"])
const Message = UiSchema.TaggedEnum({
  Pressed: { act: Act },
  Picked: { which: Schema.Literals(["idle", "longest"]), value: Schema.String },
  Set: { error: Schema.NullOr(Schema.String) },
  Done: {},
})
const Run = Command.make("link/Act", { args: { act: Act } }, ({ act }) =>
  Effect.sync(() => {
    linkControls()?.[act]?.()
    return Message.Done()
  }),
)
const words: Record<string, string> = {
  passkey: "The machine did not take the passkey, so nothing was changed.",
  fresh:
    "Longer times take a passkey that was just used. Choose Lock now, unlock with your passkey, and choose again.",
  "browsers-only": "Longer times are set at the machine's terminal: throne devices times 24h 90d.",
  owner: "How long this machine stays open is its owner's to choose.",
}
const SetTimes = Command.make(
  "link/SetTimes",
  { args: { idle: Schema.Number, longest: Schema.Number } },
  (times) =>
    Effect.promise(async () => {
      try {
        await linkControls()!.setTimes(times)
        return Message.Set({ error: null })
      } catch (error) {
        const why = error instanceof Error ? error.message : ""
        return Message.Set({
          error: words[why] ?? "Nothing was changed. Try again when you are ready.",
        })
      }
    }),
)
const hour = 60 * 60_000
const day = 24 * hour
const idles = [
  [30 * 60_000, "30 minutes"],
  [hour, "1 hour"],
  [4 * hour, "4 hours"],
  [12 * hour, "12 hours"],
  [day, "1 day"],
  [7 * day, "7 days"],
] as const
const longests = [
  [12 * hour, "12 hours"],
  [day, "1 day"],
  [7 * day, "7 days"],
  [30 * day, "30 days"],
  [90 * day, "90 days"],
  [365 * day, "1 year"],
] as const

export const LinkPanel = Html.component({
  name: "LinkPanel",
  props: Schema.Struct({}),
  model: Schema.Struct({
    idle: Schema.Number,
    longest: Schema.Number,
    error: Schema.NullOr(Schema.String),
  }),
  message: Message,
}).make({
  init: () => ({
    ...(linkControls()?.times() ?? { idle: 12 * hour, longest: 30 * day }),
    error: null,
  }),
  update: {
    Pressed: ($, { act }) => $.run(Run.make({ act })),
    Picked: ($, { which, value }) => {
      const next = { idle: $.model.idle, longest: $.model.longest, [which]: Number(value) }
      // One cannot be past the other.
      const times =
        which === "idle"
          ? { idle: next.idle, longest: Math.max(next.idle, next.longest) }
          : { idle: Math.min(next.idle, next.longest), longest: next.longest }
      return $.evolve({ ...times, error: null }).run(SetTimes.make(times))
    },
    // What stands is the machine's word, whatever was picked.
    Set: ($, { error }) => $.evolve({ ...linkControls()?.times(), error }),
    Done: ($) => $,
  },
  view: (h, model) => {
    const browser = linkControls()?.name === "browser"
    const cloud = linkControls()?.cloud === true
    const act = (label: string, does: typeof Act.Type) =>
      Button(h, { kind: "secondary", label }).on("click", Message.Pressed({ act: does }))
    const pick = (
      which: "idle" | "longest",
      label: string,
      all: ReadonlyArray<readonly [number, string]>,
    ) =>
      h.label.class("flex flex-col gap-1 text-12 text-muted").children(
        label,
        h.select
          .class(fieldClass())
          .attr("aria-label", label)
          .value(String(model[which]))
          .on("change", ({ value }) => Message.Picked({ which, value }))
          .children(
            ...[
              ...all,
              ...(all.some(([ms]) => ms === model[which])
                ? []
                : [[model[which], `${Math.round(model[which] / hour)} hours`] as const]),
            ].map(([ms, text]) =>
              h.option.key(String(ms)).attr("value", String(ms)).children(text),
            ),
          ),
      )
    return h.section
      .class("flex flex-col gap-3 border-b border-line p-panel")
      .children(
        h.h3
          .class("text-14 font-medium text-strong")
          .children(browser ? "This browser" : "This app"),
        h.p
          .class("text-13 text-muted")
          .children(
            cloud
              ? "Your sign-in opens your cloud machine here, and it stays open for as long as you say, in every browser of yours. It runs on this site's servers, which can read what is in it while it works."
              : browser
                ? "It opens this machine with your passkey, and stays open for as long as you say here. The machine counts it, for every browser and app that opens it."
                : "Its key for this machine never leaves this computer. How long it stays open is the machine's to count, for every browser and app that opens it.",
          ),
        h.div
          .class("grid grid-cols-2 gap-3 max-md:grid-cols-1")
          .children(
            pick("idle", "Lock when untouched for", idles),
            pick(
              "longest",
              browser ? "Ask for the passkey at least every" : "Lock at least every",
              longests,
            ),
          ),
        model.error !== null &&
          h.p.class("text-13 text-bad").attr("role", "alert").children(model.error),
        h.div
          .class("flex flex-wrap gap-2")
          .children(
            linkControls()?.people && act("People", "people"),
            linkControls()?.invite && act("Connect another browser or phone", "invite"),
            act("Lock now", "lock"),
            !cloud && act("Your machines", "leave"),
          ),
      )
  },
})
