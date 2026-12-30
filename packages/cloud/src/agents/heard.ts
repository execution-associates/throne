// What an agent hears of by itself: its pages' events, the MCP events it took, and what is pushed to
// it. Throne's own delivery (server/src/event-delivery.ts), into a conversation where a machine types
// into a terminal: in turn, once the agent is not at work, and never into a question it is stopped at.
// Each line is data, and says whose. Nothing in one can answer for the person: that goes by the
// question's own number (turns.ts), which only throne's page and its Inbox press.
import type { Db } from "@throne/chat-server/pg"
import { idleStates, type Terminal } from "@throne/protocol"
import { readUiState } from "../../../server/src/api-settings.ts"
import { EventDelivery, type EventProvider } from "../../../server/src/event-delivery.ts"
import type { Runtime } from "../../../server/src/gateway/events/model.ts"
import { deliverBots, wakeProvider } from "../../../server/src/gateway/events/wakes.ts"
import { type PageEvents, pageEventProvider } from "../../../server/src/page-events.ts"
import { pageOwnerAt } from "../../../server/src/page-owner.ts"
import type { PushDelivery } from "../../../server/src/push/deliver.ts"

/** When to look again at what should have gone, had the machine not been cut off. */
const againMs = 30_000
const apartMs = 60_000

export interface HeardDeps {
  readonly db: Db
  readonly terminals: () => ReadonlyArray<Terminal>
  readonly send: (address: string, text: string, ifState?: string) => Promise<unknown>
  readonly events: Runtime
  /** Hands a bot what it took, in its chat. */
  readonly wake: Parameters<typeof deliverBots>[1]
  readonly pages: PageEvents
  readonly pushes: Pick<PushDelivery, "provider">
  readonly hold: (work: Promise<unknown>) => void
}

export class Heard {
  private readonly delivery: EventDelivery
  private readonly provider: EventProvider

  constructor(private readonly deps: HeardDeps) {
    const at = (address: string) => deps.terminals().find((one) => one.address === address)
    const page = (address: string) => pageOwnerAt(deps.terminals(), address)?.page
    this.provider = deps.pushes.provider(
      wakeProvider(
        deps.events,
        pageEventProvider(deps.pages, async () => {
          const { panes } = await readUiState(deps.db)
          return (key, id) => {
            const opened = panes?.[key]?.pages?.[id]
            const here = opened?.address ? at(opened.address) : undefined
            // An agent that was resumed is at another address, under the name it had.
            const owner = here ?? deps.terminals().find((one) => one.live && one.name === key)
            const address = owner && page(owner.address) === key ? owner.address : undefined
            return { title: opened?.title, address, createdMs: owner?.createdMs }
          }
        }),
        page,
      ),
      (target) => (at(target.address)?.createdMs === target.createdMs ? "here" : "gone"),
      page,
      (address) => at(address)?.status?.state === "working",
    )
    this.delivery = new EventDelivery({
      provider: this.provider,
      terminal: (address) => {
        const one = at(address)
        return (
          one && {
            // It is no program: delivery only wants to know that it reads what is said to it.
            program: "claude",
            live: one.live,
            state: one.status?.state,
            owner: page(address),
            createdMs: one.createdMs,
          }
        )
      },
      send: (address, text, how) => deps.send(address, text, how?.ifState),
      enter: async () => {},
      // Nobody types in its terminal: there is none.
      drafts: {
        read: async () => ({ status: "unavailable", noBridge: true, text: "" }) as never,
        write: async () => ({ status: "unavailable", noBridge: true, text: "" }) as never,
      },
      human: () => ({ lastKeyAt: null, typing: false }),
      log: (line) => console.log(line),
    })
  }

  /** Something came, or an agent is free to hear it. */
  look(): void {
    this.deps.hold(this.pass())
  }
  async pass(): Promise<void> {
    await deliverBots(this.deps.events, this.deps.wake).catch((error: unknown) =>
      console.log(`bots: not told: ${String(error)}`),
    )
    await this.delivery
      .pass()
      .catch((error: unknown) => console.log(`agents: not told: ${String(error)}`))
  }

  /** When something may go that waits for time alone; what waits for an agent goes as it is free. */
  async next(): Promise<number | undefined> {
    const now = Date.now()
    const free = new Set(
      this.deps
        .terminals()
        .filter((one) => idleStates.has(one.status?.state ?? ""))
        .map((one) => one.address),
    )
    const [pushed, woken] = await Promise.all([
      this.deps.db.get<{ at: number | null }>(
        "SELECT min(d.due) AS at FROM push_deliveries d JOIN push_routes r ON r.id=d.route WHERE d.state='waiting' AND r.enabled=1 AND r.mode='live' AND r.paused_at IS NULL AND r.target->>'kind'='agent' AND d.due>?",
        now,
      ),
      // Two wakes of one agent are a minute apart (wakes.ts).
      this.deps.db.get<{ at: number | null }>(
        "SELECT min(s.last_delivery) AS at FROM mcp_event_subscriptions s JOIN mcp_event_items i ON i.subscription=s.id WHERE s.target->>'kind'='agent' AND s.state='active' AND i.delivered IS NULL AND i.abandoned IS NULL AND s.last_delivery>?",
        now - apartMs,
      ),
    ])
    // A bot's go into its chat, whatever it is doing.
    const bots = await this.deps.db.get(
      "SELECT 1 AS n FROM mcp_event_subscriptions s JOIN mcp_event_items i ON i.subscription=s.id WHERE s.target->>'kind'='bot' AND s.state='active' AND i.delivered IS NULL AND i.abandoned IS NULL LIMIT 1",
    )
    const times = [
      pushed?.at,
      typeof woken?.at === "number" ? woken.at + apartMs : undefined,
      bots ? now + againMs : undefined,
    ]
    if (free.size > 0)
      for (const { address, until } of await this.provider.items())
        if (address && free.has(address)) times.push(Math.max(until ?? 0, now + againMs))
    const known = times.filter((one) => typeof one === "number")
    return known.length > 0 ? Math.min(...known) : undefined
  }
}
