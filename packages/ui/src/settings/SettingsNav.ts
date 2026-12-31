// Settings' sections down the side.
import { Command, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Effect, Schema } from "effect"
import { linkControls } from "../linked/marker.ts"
import { connectionsRoute, href, SettingsSection, settingsRoute } from "../routes.ts"
import { cx } from "../ui/cx.ts"
import { hasConnections, shownSections } from "./rows.ts"

export const SettingsNavEvents = UiSchema.TaggedEnum({ Feedback: {} })

export const SettingsNavMessage = UiSchema.TaggedEnum({
  ClickedFeedback: {},
  ClickedSignOut: {},
  Done: {},
})
const N = SettingsNavMessage

const SignOut = Command.make("settings/SignOut", {}, () =>
  Effect.sync(() => {
    linkControls()?.signOut()
    return N.Done()
  }),
)

const itemClass =
  "settings-nav-item row-link flex min-h-row items-center gap-2 rounded-control px-3 text-14 no-underline max-md:min-h-touch max-md:border-b max-md:border-line"

/** The sections, the open one marked. On a phone, whose tab bar has no room for it, Connections comes first. */
export const SettingsNav = Html.component({
  name: "SettingsNav",
  props: Schema.Struct({
    section: Schema.NullOr(SettingsSection),
    /** How many apps in Connections need the person. */
    waiting: Schema.Number,
  }),
  model: Schema.Struct({}),
  message: SettingsNavMessage,
  events: SettingsNavEvents,
  restore: false,
}).make({
  init: ($) => $.set({}),
  update: {
    ClickedFeedback: ($) => $.emit(SettingsNavEvents.Feedback()),
    ClickedSignOut: ($) => $.run(SignOut.make()),
    Done: ($) => $,
  },
  view: (h) => {
    const { section, waiting } = h.props
    return h.nav
      .class("settings-nav flex flex-col gap-1", section !== null && "max-md:hidden")
      .attr("aria-label", "Settings sections")
      .children(
        hasConnections() &&
          h.a
            .key("connections")
            .class(itemClass, "text-strong md:hidden")
            .attr("href", href(connectionsRoute()))
            .children(
              "Connections",
              waiting > 0 &&
                h.span
                  .class("settings-nav-dot ml-auto size-mark flex-none rounded-full bg-warn")
                  .attr("role", "img")
                  .attr("aria-label", "Needs you"),
            ),
        shownSections().map((one, i) => {
          // With no section in the URL a desktop shows the first; a phone shows only this list.
          const on = one.id === section || (section === null && i === 0)
          return h.a
            .key(one.id)
            .class(
              cx(
                itemClass,
                on
                  ? "bg-here text-strong md:font-medium max-md:bg-transparent"
                  : "text-muted hover:bg-hover hover:text-strong max-md:text-strong",
              ),
            )
            .attr("href", href(settingsRoute(one.id)))
            .attr("aria-current", on ? "page" : undefined)
            .children(one.label)
        }),
        // A phone has no footer, so its way to say something to the site is here.
        linkControls()?.feedback !== undefined &&
          h.button
            .key("feedback")
            .class(itemClass, "settings-feedback cursor-pointer text-left text-strong md:hidden")
            .attr("type", "button")
            .on("click", N.ClickedFeedback())
            .children("Send feedback"),
        // Only where somebody is signed in to a site: throne's own address has no such thing.
        linkControls() !== undefined &&
          h.button
            .key("sign-out")
            .class(
              "settings-sign-out flex min-h-row cursor-pointer items-center rounded-control px-3 text-left text-14 text-muted hover:bg-hover hover:text-strong md:mt-3 max-md:min-h-touch max-md:text-strong",
            )
            .attr("type", "button")
            .on("click", N.ClickedSignOut())
            .children("Sign out"),
      )
  },
})
