// The machines beside the one in front, as the app keeps them: what it shows of each, everything
// in it named with its machine (machineId.ts).
import { Bot, Parked, Terminal } from "@throne/protocol"
import { Schema } from "effect"
import { RunSummary } from "../jobs/client.ts"
import { Ask } from "./chat.ts"
import { keyOff, offMachine } from "./machineId.ts"

export const OtherMachine = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  kind: Schema.Literals(["cloud", "own"]),
  at: Schema.Literals(["open", "opening", "offline", "locked", "refused"]),
  /** When it was last heard, once it is offline. */
  since: Schema.NullOr(Schema.Number),
  /** Why it was refused, in words. */
  why: Schema.String,
  loaded: Schema.Boolean,
  terminals: Schema.Array(Terminal),
  asks: Schema.Array(Ask),
  bots: Schema.Array(Bot),
  /** What the person has looked at there and pinned, as that machine keeps it. */
  seen: Schema.Record(Schema.String, Schema.Number),
  pins: Schema.Array(Schema.String),
  /** What is done there, and running. An archived agent's number is that machine's own. */
  closedAsks: Schema.Array(Ask),
  parked: Schema.Array(Parked),
  runs: Schema.Array(RunSummary),
  failed: Schema.Number,
})
export type OtherMachine = typeof OtherMachine.Type

/** What is kept for the page as a whole, whichever machine is in front (machines.ts, `Kept`). */
export const PageKept = Schema.Struct({
  main: Schema.optional(Schema.String),
  folded: Schema.optional(Schema.Record(Schema.String, Schema.Boolean)),
  agentOrder: Schema.optional(Schema.Literals(["priority", "grouped"])),
  pins: Schema.optional(Schema.Array(Schema.String)),
})
export type PageKept = typeof PageKept.Type

/** The machine in front, when there are others beside it. */
export const FrontMachine = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  kind: Schema.Literals(["cloud", "own"]),
})
export type FrontMachine = typeof FrontMachine.Type

interface WithOthers {
  readonly asks: ReadonlyArray<Ask>
  readonly others?: ReadonlyArray<OtherMachine> | undefined
}

/** Every open ask the page knows of, whatever machine it is on. */
export const everyAsk = (world: WithOthers): ReadonlyArray<Ask> =>
  world.others === undefined || world.others.length === 0
    ? world.asks
    : [...world.asks, ...world.others.flatMap((one) => one.asks)]

export const everyTerminal = (world: {
  readonly terminals: ReadonlyArray<Terminal>
  readonly others?: ReadonlyArray<OtherMachine> | undefined
}): ReadonlyArray<Terminal> =>
  world.others === undefined || world.others.length === 0
    ? world.terminals
    : [...world.terminals, ...world.others.flatMap((one) => one.terminals)]

export const everyBot = (world: {
  readonly bots: ReadonlyArray<Bot>
  readonly others?: ReadonlyArray<OtherMachine> | undefined
}): ReadonlyArray<Bot> => [...world.bots, ...(world.others ?? []).flatMap((one) => one.bots)]

/** What is pinned on the machine that a pin is of, as this page names it. */
export const pinsWith = (
  pins: ReadonlyArray<string>,
  others: ReadonlyArray<OtherMachine> | undefined,
  key: string,
): ReadonlyArray<string> => {
  const { machine } = keyOff(key)
  return machine === undefined ? pins : (others?.find((one) => one.id === machine)?.pins ?? [])
}

/** What the person calls a machine of this page, the one in front too. */
export const calledOf = (
  world: {
    readonly front?: FrontMachine | undefined
    readonly others?: ReadonlyArray<OtherMachine> | undefined
  },
  id: string,
): string | undefined =>
  world.front?.id === id ? world.front.name : world.others?.find((one) => one.id === id)?.name

/** The name of the machine a thing is on; none for the one in front. */
export const machineNameOf = (
  world: { readonly machineNames?: Readonly<Record<string, string>> | undefined },
  id: string,
): string | undefined => {
  const { machine } = offMachine(id)
  return machine === undefined ? undefined : (world.machineNames?.[machine] ?? "Another machine")
}

/** The clock's time today, with the day before that. */
const clock = (at: number, now: number): string => {
  const when = new Date(at)
  const time = when.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })
  return when.toDateString() === new Date(now).toDateString()
    ? time
    : `${when.toLocaleDateString(undefined, { month: "short", day: "numeric" })}, ${time}`
}

/** What is said beside a machine's name; nothing while it is open. */
export const reachWords = (one: OtherMachine, now: number): string => {
  switch (one.at) {
    case "open":
      return one.loaded ? "" : "Reading…"
    case "opening":
      return "Connecting…"
    case "offline":
      return one.since === null ? "Offline" : `Offline since ${clock(one.since, now)}`
    case "locked":
      return "Locked"
    case "refused":
      return one.why
  }
}
