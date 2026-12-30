// What the sidebar and a phone's lists say of machines, on a page of several: a quiet label on
// what isn't on the main one, and a line at the foot for one that is out of reach.
import type { Html } from "effect/ui/html"
import { type OtherMachine, reachWords } from "../domain/others.ts"
import { labelOf } from "../domain/together.ts"
import { AppMessage } from "../messages.ts"
import type { AppModel } from "../model.ts"

/** Where a machine is, in the words the site uses. */
export const kindWords = { cloud: "In our cloud", own: "Your machine" } as const

/** The machine a row's thing is on, which is never cut for its title's sake; false on the main one's. */
export const MachineLabel = (h: Html.H<AppMessage>, model: AppModel, thing: string) => {
  const name = labelOf(model, thing)
  return (
    name !== undefined &&
    h.span
      .class("row-machine max-w-machine flex-none truncate-1 text-11 font-normal text-muted")
      .attr("title", `On ${name}`)
      .children(name)
  )
}

const line = (one: OtherMachine, now: number): string => {
  const words = reachWords(one, now)
  if (one.at === "offline") return `${one.name} is ${words.toLowerCase()}`
  if (one.at === "locked") return `${one.name} is locked${one.why === "" ? "" : `. ${one.why}`}`
  if (one.at === "refused") return `${one.name}: ${words}`
  // While it was open a moment ago, a new try says nothing yet.
  return one.at === "opening" && !one.loaded ? `Connecting to ${one.name}…` : ""
}

/** One line for each machine that can't be reached, and nothing while all can. */
export const MachineNotes = (h: Html.H<AppMessage>, model: AppModel) => {
  const all = (model.world.others ?? [])
    .map((one) => ({ one, says: line(one, model.now) }))
    .filter(({ says }) => says !== "")
  return (
    all.length > 0 &&
    h.ul.class("machine-notes flex flex-col px-4 py-2 text-12 text-muted").children(
      all.map(({ one, says }) =>
        h.li
          .key(one.id)
          .class("flex min-h-row items-center gap-2")
          .attr("data-machine", one.id)
          .attr("data-at", one.at)
          .children(
            h.span
              .class("min-w-0 flex-1 truncate-1 select-text")
              .attr("role", "status")
              .children(says),
            one.at === "locked" &&
              h.button
                .class(
                  "machine-unlock flex-none cursor-pointer rounded-control px-2 font-medium text-strong hover:bg-hover",
                )
                .attr("type", "button")
                .attr("aria-label", `Open ${one.name}`)
                .on("click", AppMessage.UnlockedMachine({ machine: one.id }))
                .children("Open"),
          ),
      ),
    )
  )
}
