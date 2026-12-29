// Whose the page is, said in its header. A single thing (a doc, a job, a run) is where it is: a
// label, and none on the main machine, as in the lists. A page that every machine has one of
// (Settings, Logs, New job) says which it is, and is the way to another's.
import { machines } from "./machines.ts"

let now:
  | {
      readonly name: string
      readonly shown: "label" | "menu" | undefined
      readonly main: string | undefined
    }
  | undefined
/** Told by the app before it draws: the headers are drawn by parts of it that know no machines. */
export const setWhose = (next: typeof now): void => void (now = next)
/** The person's main machine, by its ID. */
export const mainName = (): string | undefined => now?.main
export const nameOfMachine = (id: string): string | undefined => machines()?.get(id)?.name
/** The machine in front, where there are several. */
export const whoseName = (): string | undefined => now?.name
export const whoseShown = (): { readonly name: string; readonly menu: boolean } | undefined =>
  now?.shown === undefined ? undefined : { name: now.name, menu: now.shown === "menu" }
