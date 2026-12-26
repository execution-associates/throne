import type { Html } from "@effect/ui/html"
import { ariaKeys, withKeyInBrackets } from "../domain/shortcuts.ts"
import { Button } from "./Button.ts"

/**
 * An agent's or a bot's header button for its pane: the side area put away
 * (its tabs kept, its terminals running) or shown again. Put away with asks
 * open, it carries their count. Its other tabs wait on nobody, and a number
 * here reads as an ask, so they add none.
 */
export const PaneToggle = <M>(
  h: Html.H<M>,
  options: {
    readonly shown: boolean
    /** How many asks it has open. */
    readonly asks: number
    readonly beside: boolean
    readonly message: M
  },
) => {
  const { shown, asks } = options
  const waiting = !shown && asks > 0
  const label = shown
    ? "Hide the pane"
    : asks === 0
      ? "Show the pane"
      : `Show the pane, ${asks} open ${asks === 1 ? "ask" : "asks"}`
  return Button(h, {
    kind: waiting ? "secondary" : "icon",
    icon: options.beside ? "pane-beside" : "pane-below",
    hook: "toggle pane-toggle",
    ariaLabel: label,
    pressed: shown,
    ...(waiting ? { label: String(asks) } : {}),
  })
    .attr("aria-keyshortcuts", ariaKeys("pane"))
    .attr("title", withKeyInBrackets(label, "pane"))
    .on("click", options.message)
}
