// The machines this page has: each a whole Throne with a way of its own to it. One is in front, and
// the app is that machine's; the others are followed (follow.ts) for the rail and the Inbox. They
// come together here and nowhere else: no server is told what another machine holds.
import { offMachine } from "../domain/machineId.ts"
import type { Arrived } from "../embed/bridge.ts"
import { guarded } from "./guarded.ts"

export interface Way {
  readonly request: (request: Request) => Promise<Response>
  /** A stream or a socket; what comes of it is heard until its close. */
  readonly open: (
    path: string,
    hear: (event: Arrived) => void,
  ) => { readonly send: (data: string | Uint8Array) => void; readonly close: () => void }
}

export type Reach =
  | { readonly at: "open" }
  | { readonly at: "opening" }
  /** Tried again by itself. `since` is when it was last heard. */
  | { readonly at: "offline"; readonly since: number | null }
  /** Until the person opens it: a tap, with their passkey. */
  | { readonly at: "locked"; readonly why?: string; readonly signedOut?: true }
  | { readonly at: "refused"; readonly why: string }

export interface Machine {
  /** Never changes, and is what everything of the machine's is known by. */
  readonly id: string
  /** What the person calls it. Two may have one name. */
  readonly name: string
  readonly kind: "cloud" | "own"
  readonly way: Way
  /** The path on this page's own origin that its sockets are below, where it has one. */
  readonly at?: string
  readonly reach: Reach
  /**
   * What it can do, by its own word: each of its API's methods and paths, "POST agents". None: all
   * that this page knows of.
   */
  readonly offers?: ReadonlyArray<string>
  /** Opens a locked one; from a press, since a passkey is asked for. */
  readonly unlock?: () => void
  /** The person did something on it, though another is in front. */
  readonly touch?: () => void
  /** Takes it out of this browser; it comes back with a new code. */
  readonly forget?: () => void
}

/** What the person calls their machines, and how they put them. */
export interface Kept {
  readonly order: ReadonlyArray<string>
  readonly names: Readonly<Record<string, string>>
  /** Whose things carry no label, once the person has said. */
  readonly main?: string | undefined
  /** The sidebar's folds, how its agents are listed, and the order of what is pinned: of all machines at once. */
  readonly folded?: Readonly<Record<string, boolean>> | undefined
  readonly agentOrder?: "priority" | "grouped" | undefined
  readonly pins?: ReadonlyArray<string> | undefined
}
/** Where that is kept, for as many of the person's devices as can share it. */
export interface Keeper {
  readonly load: () => Promise<Kept>
  readonly save: (kept: Kept) => Promise<void>
}

export class Machines {
  private readonly all = new Map<string, Machine>()
  private readonly listeners = new Set<() => void>()
  private ahead: string | undefined
  private kept: Kept = { order: [], names: {} }
  private saving: Promise<unknown> = Promise.resolve()

  constructor(private readonly keeper?: Keeper) {}

  async load() {
    const kept = await this.keeper?.load().catch(() => undefined)
    if (!kept) return
    this.kept = kept
    this.tell()
  }
  private keep(kept: Kept) {
    this.kept = kept
    this.tell()
    // One after the other, so that the last one said is the one that stays.
    this.saving = this.saving.then(() => this.keeper?.save(kept)).catch(() => undefined)
  }
  rename(id: string, name: string) {
    const plain = name.trim().slice(0, 60)
    const { [id]: _, ...rest } = this.kept.names
    // Left empty, it goes by the name it gave itself.
    this.keep({ ...this.kept, names: plain === "" ? rest : { ...rest, [id]: plain } })
  }
  /** What is kept for the page as a whole. */
  page(): Omit<Kept, "order" | "names"> {
    const { order: _, names: __, ...page } = this.kept
    return page
  }
  change(change: Omit<Partial<Kept>, "order" | "names">) {
    this.keep({ ...this.kept, ...change })
  }

  private named(one: Machine): Machine {
    const name = this.kept.names[one.id]
    return name === undefined ? one : { ...one, name }
  }
  /** In the person's order; one they never placed goes last. Which is in front changes nothing. */
  list(): ReadonlyArray<Machine> {
    const at = (id: string) => {
      const place = this.kept.order.indexOf(id)
      return place < 0 ? this.kept.order.length : place
    }
    const names = new Map<string, number>()
    return [...this.all.values()]
      .map((one) => this.named(one))
      .toSorted((a, b) => at(a.id) - at(b.id))
      .map((one) => {
        // Two that are called the same are told apart, for as long as they are.
        const n = (names.get(one.name) ?? 0) + 1
        names.set(one.name, n)
        return n === 1 ? one : { ...one, name: `${one.name} (${n})` }
      })
  }
  get(id: string): Machine | undefined {
    return this.list().find((one) => one.id === id)
  }
  /** The one in front. */
  front(): Machine | undefined {
    return this.ahead === undefined ? undefined : this.get(this.ahead)
  }
  others(): ReadonlyArray<Machine> {
    return this.list().filter((one) => one.id !== this.ahead)
  }

  put(machine: Machine) {
    // What it says can name nothing of another machine's.
    this.all.set(machine.id, { ...machine, way: guarded(machine.way) })
    // A place of its own from the first time on, so that which is first never depends on which is open.
    if (!this.kept.order.includes(machine.id))
      return this.keep({ ...this.kept, order: [...this.kept.order, machine.id] })
    this.tell()
  }
  reached(id: string, reach: Reach) {
    const one = this.all.get(id)
    if (!one) return
    // How long it has been away counts from the first miss, not from the last try.
    const kept = reach.at === "offline" && one.reach.at === "offline" ? one.reach.since : undefined
    this.all.set(id, {
      ...one,
      reach: kept === undefined ? reach : ({ ...reach, since: kept } as Reach),
    })
    this.tell()
  }
  remove(id: string) {
    if (!this.all.delete(id)) return
    if (this.ahead === id) this.ahead = undefined
    this.tell()
  }
  bringForward(id: string) {
    if (!this.all.has(id)) throw new Error("There is no such machine here.")
    this.ahead = id
    this.tell()
  }

  /** Asks a machine that is not in front, or that is. */
  async ask(id: string, path: string, init?: RequestInit): Promise<Response> {
    if (offMachine(path).machine) throw new Error("A path is a machine's own.")
    const one = this.all.get(id)
    if (!one) throw new Error("That machine is no longer in this page.")
    // Nothing is kept to be sent later, when the person may no longer mean it.
    if (one.reach.at !== "open") throw new Error(`${one.name} can't be reached now.`)
    // A list that is read again by itself is nobody's touch.
    if (init?.method && init.method !== "GET") one.touch?.()
    return one.way.request(new Request(new URL(path, location.href), init))
  }

  hear(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => void this.listeners.delete(listener)
  }
  private tell() {
    for (const one of this.listeners) one()
  }
}

/**
 * The page's own `fetch` and `WebSocket` go to whichever machine is in front as they are called. Work
 * of several steps takes this at its first one: all of them go to the machine it was begun on, also
 * when another has come to the front meanwhile.
 */
export interface Steady {
  /** The machine; none on a page of one Throne. */
  readonly machine: string | undefined
  readonly fetch: typeof fetch
  /** Whether the app that took it is over, so that nothing it returns is heard. */
  readonly over?: () => boolean
}
let now: Steady | undefined
const plain: Steady = {
  machine: undefined,
  fetch: ((input: RequestInfo | URL, init?: RequestInit) => fetch(input, init)) as typeof fetch,
}
export const steady = (): Steady => now ?? plain
export const setSteady = (next: Steady) => void (now = next)

/** Whether the machine in front can do this: `what` is a method and a path of its API's. */
export const offers = (what: string): boolean => offered()?.includes(what) ?? true
/** The same of what a throne on a machine has not, or has in another way: only where it is said. */
export const says = (what: string): boolean => offered()?.includes(what) ?? false
/** Whether there are terminals to open. */
export const hasTerminals = (): boolean => offers("POST terminals")
/** Whether an agent runs in one, to be looked at beside its Chat: on a machine, and nowhere else. */
export const agentsInTerminals = (): boolean => hasTerminals() && !says("GET shell")
/** Whether the throne in front is on no machine: only such a one asks before its own tools act. */
export const noMachine = (): boolean => says("PUT agents/allowed-tools")

/** The browser's own, whatever stands in their place on a page of several machines (front.ts). */
export const NativeSocket = globalThis.WebSocket
export const nativeFetch = globalThis.fetch.bind(globalThis)

/** What the one Throne of a page said, where it said anything (`commands.ts`, fleetChanges). */
let said: ReadonlyArray<string> | undefined
export const setSaid = (can: ReadonlyArray<string> | undefined) => void (said = can)
const offered = () => (here ? here.front()?.offers : said)

/** This page's machines; none on a page that has one Throne and nothing else. */
let here: Machines | undefined
export const machines = (): Machines | undefined => here
export const setMachines = (all: Machines | undefined) => void (here = all)
