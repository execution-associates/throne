// Every machine's things as one: what the lists are drawn from on a page of several machines. The
// thing says which machine it is on, and nothing depends on which one is in front, so that the
// lists stay as they are when another comes forward.
import { withLibrary } from "../docs/client.ts"
import type { Bot, Terminal } from "@throne/protocol"
import type { AppModel } from "../model.ts"
import { heldTerminals } from "../model.ts"
import { keyOff, keyOn, offMachine } from "./machineId.ts"
import type { OtherMachine } from "./others.ts"

/** How a thing of the machine in front is known when it is kept for the page: by its machine too. */
export const kept = (model: AppModel, key: string): string => {
  const front = model.world.front?.id
  return front === undefined || keyOff(key).machine !== undefined ? key : keyOn(front, key)
}
/** And as this app knows it. */
export const known = (model: AppModel, key: string): string => {
  const { machine, key: own } = keyOff(key)
  return machine !== undefined && machine === model.world.front?.id ? own : key
}
/** A fold that is of one thing (`kids:t1`), not of a section every machine shares. */
const ofThing = /^(kids|bot|agent):/
export const keptFold = (model: AppModel, key: string): string =>
  ofThing.test(key) ? kept(model, key) : key

export const several = (model: AppModel): boolean => (model.world.others ?? []).length > 0

/** The person's main machine, whose things carry no label: as they chose, else the cloud, else the first. */
export const mainOf = (world: AppModel["world"]): string | undefined => {
  const { front, others = [], page, machineOrder = [] } = world
  const all = [...(front ? [front] : []), ...others]
  if (page?.main && all.some((one) => one.id === page.main)) return page.main
  return (
    all.find((one) => one.kind === "cloud")?.id ??
    machineOrder.find((id) => all.some((one) => one.id === id)) ??
    front?.id
  )
}

/** The machine to say beside a thing, by its address or a bot's name; none for the main one's. */
export const labelOf = (model: AppModel, thing: string): string | undefined => {
  const { machineNames, front } = model.world
  // One machine alone is not worth a word.
  if (!machineNames || model.mainMachine === undefined) return undefined
  const id = offMachine(thing).machine ?? front?.id
  return id === undefined || id === model.mainMachine ? undefined : machineNames[id]
}

/** Whether a thing's machine is out of reach: it is as it was last known. */
export const isAway = (model: AppModel, thing: string): boolean => {
  const { machine } = offMachine(thing)
  return machine !== undefined && (model.away ?? []).includes(machine)
}

const ahead = (model: AppModel) => model.world.front!.id

/** `model` with every machine's agents, bots, asks and done things in it; as it is where there is one. */
export const together = (model: AppModel): AppModel => {
  const { world } = model
  const others = world.others ?? []
  if (!world.front || others.length === 0) return model
  const front = ahead(model)
  const byId = new Map(others.map((one) => [one.id, one]))
  const order = world.machineOrder ?? []
  const ids = [
    ...order.filter((id) => id === front || byId.has(id)),
    ...[front, ...byId.keys()].filter((id) => !order.includes(id)),
  ]
  /** Each machine's part, in the machines' order. */
  const each = <A>(own: ReadonlyArray<A>, theirs: (one: OtherMachine) => ReadonlyArray<A>) =>
    ids.flatMap((id) => (id === front ? own : theirs(byId.get(id)!)))
  const hidden = heldTerminals(model)
  const page = world.page
  const pins = withLibrary(
    each(model.pins, (one) => one.pins),
    model.libraryPins,
  )
  const placed = (page?.pins ?? []).map((key) => known(model, key))
  const at = (key: string) => {
    const place = placed.indexOf(key)
    // One the page has not placed is newly pinned: it leads.
    return place < 0 ? -1 : place
  }
  const main = mainOf(world)
  const terminals = each(world.terminals, (one) =>
    one.terminals
      .filter((terminal) => !hidden.has(terminal.address))
      // What it last did may be long over: it is neither at work nor asking, as far as anybody knows.
      .map((terminal): Terminal => (one.at === "open" ? terminal : { ...terminal, status: null })),
  )
  const bots: ReadonlyArray<Bot> = each(world.bots, (one) => one.bots)
  return {
    ...model,
    ...(main === undefined ? {} : { mainMachine: main }),
    away: others.filter((one) => one.at !== "open").map((one) => one.id),
    seen: Object.assign({}, model.seen, ...others.map((one) => one.seen)) as AppModel["seen"],
    pins: pins.toSorted((a, b) => at(a) - at(b)),
    folded: Object.fromEntries(
      Object.entries(page?.folded ?? {}).map(([key, on]) => [
        ofThing.test(key) ? known(model, key) : key,
        on,
      ]),
    ),
    agentOrder: page?.agentOrder ?? "priority",
    jobRuns:
      model.jobRuns === null && others.every((one) => one.runs.length === 0 && one.failed === 0)
        ? null
        : {
            live: each(model.jobRuns?.live ?? [], (one) => (one.at === "open" ? one.runs : [])),
            failed: others.reduce(
              (sum, one) => sum + (one.at === "open" ? one.failed : 0),
              model.jobRuns?.failed ?? 0,
            ),
          },
    world: {
      ...world,
      // A group is a project, on whichever machine: its rows say which.
      core: "",
      terminals,
      bots,
      asks: each(world.asks, (one) => (one.at === "open" ? one.asks : [])),
      closedAsks: each(world.closedAsks, (one) => one.closedAsks),
      parkedOn: others.flatMap((one) =>
        one.parked.map((parked) => ({ machine: one.id, away: one.at !== "open", parked })),
      ),
      others: [],
    },
  }
}
