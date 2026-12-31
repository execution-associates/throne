import type { Html } from "effect/ui/html"
import { fieldClass } from "../ui/Field.ts"
import { FormRow, Hint } from "../ui/FormRow.ts"

export const UpdateClock = <M>(
  h: Html.H<M>,
  model: { readonly time: string; readonly zone: string },
  timeId: string,
  zoneId: string,
  editedTime: (field: { value: string }) => M,
  editedZone: (field: { value: string }) => M,
) => [
  FormRow(
    h,
    { label: "Time of day", for: timeId, key: "time" },
    h.input
      .id(timeId)
      .class(fieldClass("max-w-24"))
      .attr("type", "time")
      .value(model.time)
      .on("input", ({ value }) => editedTime({ value })),
    Hint(h, "On a 24-hour clock, in the timezone below."),
  ),
  FormRow(
    h,
    { label: "Timezone", for: zoneId, key: "zone" },
    h.input
      .id(zoneId)
      .class(fieldClass("max-w-field font-mono"))
      .attr("autocomplete", "off")
      .attr("autocapitalize", "none")
      .attr("spellcheck", "false")
      .attr("placeholder", "America/Los_Angeles")
      .value(model.zone)
      .on("input", ({ value }) => editedZone({ value })),
    Hint(h, "An IANA name, such as America/Los_Angeles, Europe/Berlin or UTC."),
  ),
]
