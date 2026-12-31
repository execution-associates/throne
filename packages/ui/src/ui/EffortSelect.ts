import type { Html } from "effect/ui/html"
import { effortName } from "../domain/effort.ts"
import { fieldClass } from "./Field.ts"

export const EffortSelect = <M>(
  h: Html.H<M>,
  levels: ReadonlyArray<string>,
  current: string,
  pick: (value: string) => M,
  style = fieldClass(),
) =>
  h.select
    .class(style)
    .attr("aria-label", "Thinking effort")
    .value(current)
    .on("change", ({ value }) => pick(value))
    .children(
      ["", ...levels].map((one) =>
        h.option
          .key(one)
          .attr("value", one)
          .selected(one === current)
          .children(effortName(one)),
      ),
    )
