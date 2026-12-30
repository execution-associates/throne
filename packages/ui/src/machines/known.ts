// What is known of each machine, in that machine's own words, whichever is in front. It is what one
// app hands the next when another machine comes forward: the next begins with what the page showed
// already, so that nothing which stays the same goes and comes back.
import { pinInFront } from "../docs/client.ts"
import type { Bot, Parked, Terminal } from "@throne/protocol"
import type { Ask } from "../domain/chat.ts"
import {
  askOn,
  draftOff,
  draftOn,
  keyOff,
  keyOn,
  keysOn,
  offMachine,
  onMachine,
  terminalOn,
} from "../domain/machineId.ts"
import type { OtherMachine } from "../domain/others.ts"
import { runOn, type RunSummary } from "../jobs/client.ts"
import type { AppModel } from "../model.ts"
import { type Machine, machines, type Machines } from "./machines.ts"

export interface Known {
  readonly terminals: ReadonlyArray<Terminal>
  readonly asks: ReadonlyArray<Ask>
  readonly bots: ReadonlyArray<Bot>
  readonly seen: Readonly<Record<string, number>>
  readonly pins: ReadonlyArray<string>
  readonly closedAsks: ReadonlyArray<Ask>
  readonly parked: ReadonlyArray<Parked>
  readonly runs: ReadonlyArray<RunSummary>
  /** Runs that failed in the last day. */
  readonly failed: number
  /** Whether its agents and asks were read once: until then nothing is known of it. */
  readonly loaded: boolean
}
export const nothing: Known = {
  terminals: [],
  asks: [],
  bots: [],
  seen: {},
  pins: [],
  closedAsks: [],
  parked: [],
  runs: [],
  failed: 0,
  loaded: false,
}

/** The same with everything named by its machine, as the app keeps one that isn't in front. */
export const knownOn = (machine: string, known: Known): Known => ({
  ...known,
  terminals: known.terminals.map((one) => terminalOn(machine, one)),
  asks: known.asks.map((one) => askOn(machine, one)),
  bots: known.bots.map((one) => ({ ...one, name: onMachine(machine, one.name) })),
  seen: keysOn(machine, known.seen),
  pins: known.pins.map((one) => keyOn(machine, one)),
  closedAsks: known.closedAsks.map((one) => askOn(machine, one)),
  runs: known.runs.map((one) => runOn(machine, one)),
})

export const otherOf = (machine: Machine, known: Known): OtherMachine => ({
  ...knownOn(machine.id, known),
  id: machine.id,
  name: machine.name,
  kind: machine.kind,
  at: machine.reach.at,
  since: machine.reach.at === "offline" ? machine.reach.since : null,
  why:
    machine.reach.at === "refused" || machine.reach.at === "locked"
      ? (machine.reach.why ?? "")
      : "",
})

export const namesOf = (all: Machines): Readonly<Record<string, string>> =>
  Object.fromEntries(all.list().map((one) => [one.id, one.name]))

const held = new WeakMap<Machines, Map<string, Known>>()
export const knownOf = (all: Machines): Map<string, Known> => {
  let its = held.get(all)
  if (!its) held.set(all, (its = new Map()))
  return its
}

/** The look and the shape of the page, which are the person's and no machine's. */
type Carried = Pick<
  AppModel,
  | "appearance"
  | "customThemes"
  | "appearanceStored"
  | "appearanceBefore"
  | "systemDark"
  | "narrow"
  | "railOpen"
  | "atLeast1440"
  | "atLeast1248"
  | "atLeast1024"
>
let carried: Carried | undefined
/** What is typed and not sent, and the files that landed for it, by their machine: every app shows it. */
let typed: Readonly<Record<string, string>> = {}
let typedOf: Pick<AppModel, "draftMentions" | "draftFiles"> = { draftMentions: {}, draftFiles: {} }
let files: AppModel["chatFiles"] = {}
let wordsOf: AppModel["wordsOf"] = {}
let answersOf: AppModel["answersOf"] = {}
/** And what is on its way, until its machine has said. */
let sending: AppModel["chatSending"] = {}
/** What came of a message that was sent before the app that is there now began. */
export type Outcome =
  | { readonly id: string; readonly owner?: string; readonly taken: true }
  | {
      readonly id: string
      readonly owner?: string
      readonly taken: false
      readonly text: string
      readonly reason: string
    }
let hearOutcome: ((one: Outcome) => void) | undefined
let untold: ReadonlyArray<{ readonly machine: string; readonly one: Outcome }> = []
/** `one` as the app in front knows its agent. */
const inFront = (machine: string, one: Outcome): Outcome => {
  const { machine: said, local } = offMachine(one.id)
  const of = said ?? machine
  return { ...one, id: of === machines()?.front()?.id ? local : keyOn(of, local) }
}
/** Told to whichever app is there; one that is only beginning hears it once it listens. */
export const tellOutcome = (machine: string, one: Outcome): void => {
  if (hearOutcome) hearOutcome(inFront(machine, one))
  else untold = [...untold, { machine, one }]
}
export const setHearOutcome = (hear: typeof hearOutcome): void => {
  hearOutcome = hear
  if (!hear) return
  const waited = untold
  untold = []
  for (const { machine, one } of waited) hear(inFront(machine, one))
}
/** A draft is of a thing after a word (`chat:t7`); a chat's files are under the agent alone (`t7`). */
const byWord = { on: draftOn, off: draftOff }
const byAgent = { on: keyOn, off: keyOff }
/** Named for the page: with their machine, also those of the one in front. */
const forPage = <A>(
  front: string,
  record: Readonly<Record<string, A>>,
  { on, off } = byWord,
): Record<string, A> =>
  Object.fromEntries(
    Object.entries(record).map(([key, value]) => [
      off(key).machine === undefined ? on(front, key) : key,
      value,
    ]),
  )
/** And as the app on `front` knows them. */
const forApp = <A>(
  front: string,
  record: Readonly<Record<string, A>>,
  { off } = byWord,
): Record<string, A> =>
  Object.fromEntries(
    Object.entries(record).map(([key, value]) => {
      const { machine, key: own } = off(key)
      return [machine === front ? own : key, value]
    }),
  )
/** What is pinned in every Library, as the app of `front` named it. */
let libraryPins: { readonly front: string; readonly pins: AppModel["libraryPins"] } | undefined
let again = false
/** Whether this app took over a page that was open already, rather than opening it. */
export const cameForward = (): boolean => again

/** What the next app is to do first, on the machine that comes forward for it. */
let first: "new-agent" | "new-terminal" | undefined
export const doFirst = (what: typeof first): void => void (first = what)
export const takeFirst = (): typeof first => {
  const what = first
  first = undefined
  return what
}

/** Told as the app draws itself: what the next one would begin with. */
export const noteFront = (model: AppModel): void => {
  const all = machines()
  const front = all?.front()
  // The front changes once the app is over: what it still draws is of the one it was of.
  if (!all || !front || model.world.front?.id !== front.id) return
  const { world } = model
  knownOf(all).set(front.id, {
    terminals: world.terminals,
    asks: world.asks.filter((one) => one.state === "open"),
    bots: world.bots,
    seen: model.seen,
    pins: model.pins,
    closedAsks: world.closedAsks,
    parked: world.parked,
    runs: model.jobRuns?.live ?? [],
    failed: model.jobRuns?.failed ?? 0,
    loaded: world.fleetLoaded,
  })
  typed = forPage(front.id, model.drafts)
  typedOf = {
    draftMentions: forPage(front.id, model.draftMentions),
    draftFiles: forPage(front.id, model.draftFiles),
  }
  files = forPage(
    front.id,
    Object.fromEntries(
      Object.entries(model.chatFiles).map(([key, all]) => [
        key,
        // One still on its way ends with the app that sent it, and says so.
        all.map((one) =>
          one.state === "sending"
            ? { ...one, state: "failed" as const, error: "you turned to another machine meanwhile" }
            : one,
        ),
      ]),
    ),
    byAgent,
  )
  sending = forPage(front.id, model.chatSending, byAgent)
  wordsOf = forPage(front.id, model.wordsOf, byAgent)
  answersOf = forPage(front.id, model.answersOf, byAgent)
  libraryPins = { front: front.id, pins: model.libraryPins }
  carried = {
    appearance: model.appearance,
    customThemes: model.customThemes,
    appearanceStored: model.appearanceStored,
    // What wasn't read is still to be told what was pressed meanwhile: the next machine is.
    appearanceBefore: /^(unknown|lost)$/.test(model.appearanceStored)
      ? model.appearanceBefore
      : model.appearance,
    systemDark: model.systemDark,
    narrow: model.narrow,
    railOpen: model.railOpen,
    atLeast1440: model.atLeast1440,
    atLeast1248: model.atLeast1248,
    atLeast1024: model.atLeast1024,
  }
}

/** `model`, with what the page knows already of the machine that has come to the front. */
export const withKnown = (model: AppModel): AppModel => {
  const all = machines()
  const front = all?.front()
  if (!all || !front || !carried) return model
  again = true
  const known = knownOf(all).get(front.id)
  return {
    ...model,
    ...carried,
    libraryPins:
      libraryPins?.pins.map((pin) => pinInFront(pin, libraryPins?.front, front.id)) ?? [],
    drafts: forApp(front.id, typed),
    draftMentions: forApp(front.id, typedOf.draftMentions),
    draftFiles: forApp(front.id, typedOf.draftFiles),
    chatFiles: forApp(front.id, files, byAgent),
    chatSending: forApp(front.id, sending, byAgent),
    wordsOf: forApp(front.id, wordsOf, byAgent),
    answersOf: forApp(front.id, answersOf, byAgent),
    ...(known
      ? {
          seen: known.seen,
          pins: known.pins,
        }
      : {}),
    world: {
      ...model.world,
      front: { id: front.id, name: front.name, kind: front.kind },
      others: all.others().map((one) => otherOf(one, knownOf(all).get(one.id) ?? nothing)),
      machineOrder: all.list().map((one) => one.id),
      machineNames: namesOf(all),
      page: all.page(),
      ...(known?.loaded
        ? {
            connected: true,
            fleetLoaded: true,
            terminals: known.terminals,
            asks: known.asks,
            bots: known.bots,
            botsLoaded: true,
            closedAsks: known.closedAsks,
            parked: known.parked,
          }
        : {}),
    },
  }
}
