// How full something is, drawn one way everywhere: a ring where it sits among
// text (the footer's readings, a chat's context) and a bar in the tip that
// tells more of it. Both in the colour of its level (app.css `.gauge`).
import type { Html } from "effect/ui/html"
import { cx } from "./cx.ts"

export type Level = "ok" | "warn" | "bad"

/** A ring filled clockwise from the top to `percent`. */
export const Gauge = <M>(h: Html.H<M>, percent: number, level: Level) =>
  h.span
    .class("gauge size-4 flex-none rounded-full")
    .style({ "--gauge": `${percent}%` })
    .attr("data-level", level)
    .attr("aria-hidden", "true")

/** A bar filled from the left to `percent`. */
export const GaugeBar = <M>(h: Html.H<M>, percent: number, level: Level, hook?: string) =>
  h.span
    .class(cx("gauge-bar block h-1 w-full rounded-full", hook))
    .style({ "--gauge": `${percent}%` })
    .attr("data-level", level)
    .attr("aria-hidden", "true")
