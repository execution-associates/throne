// The machines this page has together, and the way to add one: only on a page that can take in more.
import type { Html } from "effect/ui/html"
import { reachWords } from "../domain/others.ts"
import { mainOf } from "../domain/together.ts"
import { canAdd } from "../machines/commands.ts"
import { machines } from "../machines/machines.ts"
import { AppMessage } from "../messages.ts"
import type { AppModel } from "../model.ts"
import { kindWords } from "../shell/Machines.ts"
import { Button } from "../ui/Button.ts"
import { Table } from "../ui/Table.ts"
import { Setting } from "./Setting.ts"

export const MachinesPanel = (h: Html.H<AppMessage>, model: AppModel, open: string | null) => {
  if (!machines()) return false
  const { front, others = [] } = model.world
  const main = mainOf(model.world)
  const all = [
    ...(front ? [{ ...front, says: "In front" }] : []),
    ...others.map((one) => ({ ...one, says: reachWords(one, model.now) || "Open" })),
  ]
  return Setting(
    h,
    {
      section: "server",
      row: "beside",
      open,
      summary: all.map((one) => one.name).join(", "),
      title: "Your machines",
      description:
        "Each runs a Throne of its own and keeps its own data. This page shows them together. What is on your main machine carries no label.",
      actions: canAdd()
        ? [
            Button(h, { kind: "secondary", label: "Add a machine" }).on(
              "click",
              AppMessage.AskedToAddMachine(),
            ),
          ]
        : [],
    },
    Table(h, {
      hook: "your-machines",
      label: "Your machines",
      rowHeader: true,
      columns: [
        { label: "Name" },
        { label: "Where" },
        { label: "State" },
        { label: "Actions", hidden: true },
      ],
      rows: all.map((one) => ({
        key: one.id,
        cells: [
          one.id === main && all.length > 1 ? `${one.name} (main)` : one.name,
          kindWords[one.kind],
          one.says,
          h.div.class("flex flex-wrap justify-end gap-1").children(
            one.id !== main &&
              all.length > 1 &&
              Button(h, { kind: "quiet", label: "Make main" })
                .attr("aria-label", `Make ${one.name} the main machine`)
                .on("click", AppMessage.PickedMainMachine({ machine: one.id })),
            Button(h, { kind: "quiet", label: "Rename" })
              .attr("aria-label", `Rename ${one.name}`)
              .on("click", AppMessage.AskedRenameMachine({ machine: one.id })),
            // The one in front stays: the page would be of nothing.
            one.kind === "own" &&
              one.id !== front?.id &&
              Button(h, { kind: "quiet", label: "Remove" })
                .attr("aria-label", `Remove ${one.name} from this browser`)
                .on("click", AppMessage.ForgotMachine({ machine: one.id })),
          ),
        ],
      })),
    }),
  )
}
