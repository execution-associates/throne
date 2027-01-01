// What the rail and the Inbox need of the machines that are not in front: their agents, as the
// fleet stream tells them, and their open asks. Nothing else is read of them.
import { type Ask, AsksAnswer } from "../domain/chat.ts"
import { RunSummary } from "../jobs/client.ts"
import type { OtherMachine } from "../domain/others.ts"
import { readEvents } from "../embed/shims.ts"
import { Bot, Fleet, Parked } from "@throne/protocol"
import { Schema } from "effect"
import { offMachine } from "../domain/machineId.ts"
import { forgetLists } from "./everywhere.ts"
import { type Known, knownOf, nothing, otherOf } from "./known.ts"
import type { Machine, Machines } from "./machines.ts"

const fleetOf = Schema.decodeUnknownSync(Fleet)
const asksOf = Schema.decodeUnknownSync(AsksAnswer)
const botsOf = Schema.decodeUnknownSync(Schema.Struct({ bots: Schema.Array(Bot) }))
const seenOf = Schema.decodeUnknownSync(
  Schema.Struct({
    seen: Schema.Record(Schema.String, Schema.Number),
  }),
)
const pinsOf = Schema.decodeUnknownSync(Schema.Struct({ pins: Schema.Array(Schema.String) }))
const parkedOf = Schema.decodeUnknownSync(Schema.Struct({ parked: Schema.Array(Parked) }))
const runsOf = Schema.decodeUnknownSync(Schema.Struct({ runs: Schema.Array(RunSummary) }))

/** An ask that no event tells of is found within this. */
const againMs = 20_000
const reopenMs = 2_000
/** Between two looks at what no event tells of. */
const lookMs = 5_000
/** And between two readings of its asks, however much its fleet says. */
const asksMs = 1_000

/** One machine, for as long as it can be reached. */
class Follow {
  now: Known
  private over = false
  private streams: Array<{ close: () => void }> = []
  private readonly timers = new Set<ReturnType<typeof setTimeout>>()
  private fleet = false
  private asked = false
  private reading = 0
  private asking = false
  private askAgain = false
  /** Its agents' asks and its bots', as last read: one that fails leaves the other. */
  private readonly lists: Record<"agents" | "bots", ReadonlyArray<Ask>> = { agents: [], bots: [] }
  private looking = false
  private again = false
  /** Pins being saved, and how many were: an answer from before one of them says nothing of it. */
  private pinning = 0
  private pinned = 0

  constructor(
    private readonly machine: Machine,
    private readonly changed: () => void,
    before: Known | undefined,
  ) {
    this.now = before ?? nothing
    this.stream("/api/fleet", (type, data) => {
      if (type !== "message") return
      this.fleet = true
      this.set({ terminals: fleetOf(JSON.parse(data)).terminals })
      // An agent that began or ended a wait may have asked, or been answered.
      void this.asks()
      void this.look()
    })
    this.stream("/api/chat/stream", (type) => {
      if (type === "ask" || type === "hello") void this.asks()
    })
    void this.asks()
    void this.look()
    this.every()
    document.addEventListener("visibilitychange", this.seen)
  }
  private readonly seen = () => void this.look()

  private every() {
    this.later(againMs, () => {
      void this.asks()
      void this.look()
      this.every()
    })
  }
  private later(ms: number, then: () => void) {
    if (this.over) return
    const timer = setTimeout(() => {
      this.timers.delete(timer)
      then()
    }, ms)
    this.timers.add(timer)
  }

  private set(part: Partial<Known>) {
    if (this.over) return
    this.now = { ...this.now, ...part, loaded: this.now.loaded || (this.fleet && this.asked) }
    this.changed()
  }

  /** A pin of the person's: known here at once, so that nothing told meanwhile takes it back. */
  async pin(key: string, on: boolean, save: () => Promise<boolean>): Promise<boolean> {
    this.pinning++
    this.pinned++
    const had = this.now.pins.filter((one) => one !== key)
    this.set({ pins: on ? [key, ...had] : had })
    try {
      return await save()
    } finally {
      this.pinning--
      // What the machine has now, whether it took it or not.
      void this.look()
    }
  }

  private stream(path: string, hear: (type: string, data: string) => void) {
    if (this.over) return
    let text = ""
    const one = this.machine.way.open(path, (event) => {
      if (this.over) return
      if (event.type === "text") {
        const { events, rest } = readEvents(text + (event.data ?? ""))
        text = rest
        for (const { type, data } of events)
          try {
            hear(type, data)
          } catch {
            // One that does not read is left out; the next is whole.
          }
      } else if (event.type === "close") {
        this.streams = this.streams.filter((other) => other !== one)
        // A machine without chat refuses its stream: that is no fault to try again.
        if (event.code !== 1008) this.later(reopenMs, () => this.stream(path, hear))
      }
    })
    this.streams.push(one)
  }

  private async asks() {
    if (this.asking) return void (this.askAgain = true)
    this.asking = true
    await this.asksOnce()
    this.later(asksMs, () => {
      this.asking = false
      if (!this.askAgain) return
      this.askAgain = false
      void this.asks()
    })
  }
  private async asksOnce() {
    const reading = ++this.reading
    const read = async (path: string) => {
      try {
        const answer = await this.machine.way.request(new Request(new URL(path, location.href)))
        // No chat on that machine, so no bots' asks.
        if (answer.status === 404) return []
        return answer.ok ? asksOf(await answer.json()).asks : undefined
      } catch {
        return undefined
      }
    }
    const [agents, bots] = await Promise.all([read("/api/agent-asks"), read("/api/chat/asks")])
    // It is read again; what was known stays meanwhile.
    if (reading !== this.reading || (!agents && !bots)) return
    if (agents) this.lists.agents = agents
    if (bots) this.lists.bots = bots
    this.asked = true
    this.set({
      asks: [...this.lists.agents, ...this.lists.bots].filter((one) => one.state === "open"),
    })
  }

  /** What its rows need beside the fleet: its bots, what the person has seen and pinned, what is done and what runs. */
  readSoon() {
    void this.look()
  }
  private async look() {
    // Nobody sees it: once the page is looked at again is soon enough.
    if (document.hidden) return
    // A busy fleet says something many times a second: once more after the last of it is enough.
    if (this.looking) return void (this.again = true)
    this.looking = true
    await this.lookOnce().catch(() => undefined)
    this.later(lookMs, () => {
      this.looking = false
      if (!this.again) return
      this.again = false
      void this.look()
    })
  }
  private async lookOnce() {
    const before = this.pinned
    const read = async <A>(path: string, take: (body: unknown) => A): Promise<A | undefined> => {
      try {
        const answer = await this.machine.way.request(new Request(new URL(path, location.href)))
        return answer.ok ? take(await answer.json()) : undefined
      } catch {
        return undefined
      }
    }
    const [bots, seen, pins, parked, runs, failed, agents, chat] = await Promise.all([
      read("/api/bots", (body) => botsOf(body).bots),
      read("/api/seen", (body) => seenOf(body).seen),
      read("/api/pins", (body) => pinsOf(body).pins),
      read("/api/parked", (body) => parkedOf(body).parked),
      read("/api/runs?live=true", (body) => runsOf(body).runs),
      read(
        `/api/runs?status=failed&since=${Date.now() - 86_400_000}&limit=100`,
        (body) => runsOf(body).runs.length,
      ),
      read("/api/agent-asks?state=closed&days=7&limit=100", (body) => asksOf(body).asks),
      read("/api/chat/asks?state=closed&limit=100", (body) => asksOf(body).asks),
    ])
    this.set({
      ...(bots ? { bots } : {}),
      ...(seen ? { seen } : {}),
      ...(pins && this.pinning === 0 && before === this.pinned ? { pins } : {}),
      ...(parked ? { parked } : {}),
      ...(runs ? { runs } : {}),
      ...(failed === undefined ? {} : { failed }),
      ...(agents || chat ? { closedAsks: [...(chat ?? []), ...(agents ?? [])] } : {}),
    })
  }

  stop() {
    this.over = true
    document.removeEventListener("visibilitychange", this.seen)
    for (const timer of this.timers) clearTimeout(timer)
    for (const one of this.streams) one.close()
  }
}

const forget = (last: Map<string, Known>, id: string) => {
  last.delete(id)
  forgetLists(id)
}

let followed: ReadonlyMap<string, Follow> | undefined
/** Reads anew what is on the machine of `thing`, once something of it was changed from here. */
export const lookAgain = (thing: string): void => {
  const { machine } = offMachine(thing)
  if (machine !== undefined) followed?.get(machine)?.readSoon()
}
/** Pins something on a machine that isn't in front, or unpins it, by `save`; whether it was taken. */
export const pinOn = (
  machine: string,
  key: string,
  on: boolean,
  save: () => Promise<boolean>,
): Promise<boolean> => followed?.get(machine)?.pin(key, on, save) ?? save()

/** Follows every machine that is not in front and can be reached, for as long as it is wanted. */
export const followOthers = (
  all: Machines,
  hear: (others: ReadonlyArray<OtherMachine>) => void,
): (() => void) => {
  const following = new Map<string, Follow>()
  followed = following
  // Outlives this app: the one after it begins with what this one knew.
  const last = knownOf(all)
  let telling = false
  // Many changes at once are told once.
  const tell = () => {
    if (telling) return
    telling = true
    queueMicrotask(() => {
      telling = false
      if (over) return
      hear(
        all.others().map((machine) => {
          const now = following.get(machine.id)?.now ?? last.get(machine.id) ?? nothing
          last.set(machine.id, now)
          return otherOf(machine, now)
        }),
      )
    })
  }
  let over = false
  const end = (id: string) => {
    const one = following.get(id)
    if (!one) return
    last.set(id, one.now)
    one.stop()
    following.delete(id)
  }
  const match = () => {
    const wanted = new Map(
      all
        .others()
        .filter((one) => one.reach.at === "open")
        .map((one) => [one.id, one]),
    )
    for (const id of following.keys()) if (!wanted.has(id)) end(id)
    for (const [id, machine] of wanted)
      if (!following.has(id)) following.set(id, new Follow(machine, tell, last.get(id)))
    // Nothing of one that is closed to the person stays on screen, or here.
    for (const id of last.keys()) {
      const at = all.get(id)?.reach.at
      if (at === undefined || at === "locked" || at === "refused") forget(last, id)
    }
    tell()
  }
  const deaf = all.hear(match)
  match()
  return () => {
    over = true
    if (followed === following) followed = undefined
    deaf()
    for (const id of following.keys()) end(id)
  }
}
