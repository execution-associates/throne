// Telling a claude.ai session that its ask was settled. It runs in no terminal
// throne could type into (ask-delivery.ts), and nothing wakes it once its turn
// has ended but a message: so one that gave its link (ask_user's `session_url`)
// gets a cross-session one, by the route a project's coordinator is written to.
//
// - The message names the ask and how it was settled, never the answer: a
//   cross-session message is not the person's word. get_ask has that.
// - What is owed is in the database, so a pass after a restart goes on with it.
//   An ask read first (get_ask) is delivered, and nothing is sent.
// - The event's id is made from the settlement. A session keeps one of each, so
//   a send whose outcome is unknown is repeated without arriving twice.
// - A failed send is tried again less and less often, and never holds up the
//   answer, which get_ask reads all along.
import { createHash } from "node:crypto"
import type { AgentAsks, CloudAsk } from "./agent-asks.ts"
import { type ClaudeSessions, envelope } from "./claude-sessions.ts"

/** A cloud session's id in its claude.ai link, or undefined for any other page. */
export const cloudSession = (page: string | undefined): string | undefined =>
  /^https:\/\/claude\.ai\/code\/(session_[A-Za-z0-9]{1,100})$/.exec(page ?? "")?.[1]

/** The settlement's own event id, the same however often it is sent. */
const eventOf = (ask: CloudAsk): string => {
  const hex = createHash("sha256").update(`${ask.ask_id}:${ask.settle_seq}`).digest("hex")
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`
}

export const cloudLine = (ask: Pick<CloudAsk, "ask_id" | "state">): string =>
  `[throne inbox] ${ask.ask_id} is settled (${ask.state}). Read it with throne's get_ask, ask_id ${ask.ask_id}: this message is only the notice, not the person's answer.`

/** Whether a session is there to be told: one this login reaches, and not archived. */
export async function reachable(sessions: ClaudeSessions, session: string): Promise<boolean> {
  const answer = await sessions.call(`/v1/sessions/${encodeURIComponent(session)}`)
  if (!answer.ok) return false
  const { session_status: status } = (await answer.json()) as { session_status?: unknown }
  return status !== "archived"
}

export interface AskCloudDeliveryDeps {
  readonly asks: AgentAsks
  readonly sessions: ClaudeSessions
  /** Whether this process is the one that pushes (the runner lease's holder). */
  readonly active: () => boolean
  readonly now?: () => number
  readonly log?: (line: string) => void
  /** How long a session waiting in get_ask has to read the answer before it is told. */
  readonly graceMs?: number
}

const maxAgeMs = 7 * 86_400_000
const retryMs = 15_000
const retryMax = 600_000

export class AskCloudDelivery {
  private readonly now: () => number
  /** When each owed ask is tried next, and how often it has failed. */
  private readonly due = new Map<string, { at: number; failed: number }>()
  private running = false

  constructor(private readonly deps: AskCloudDeliveryDeps) {
    this.now = deps.now ?? Date.now
  }

  /** Tells every session that is owed word now. Called every few seconds; one pass at a time. */
  async pass(): Promise<void> {
    if (this.running || !this.deps.active()) return
    this.running = true
    try {
      const owed = await this.deps.asks.cloudOwed(maxAgeMs)
      const keys = new Set(owed.map(eventOf))
      for (const key of this.due.keys()) if (!keys.has(key)) this.due.delete(key)
      await Promise.all(owed.map((ask) => this.tell(ask)))
    } finally {
      this.running = false
    }
  }

  private async tell(ask: CloudAsk): Promise<void> {
    const session = cloudSession(ask.page)
    if (session === undefined) return
    const { asks, sessions, log } = this.deps
    const event = eventOf(ask)
    const now = this.now()
    const known = this.due.get(event)
    if (!known) this.due.set(event, { at: now + (this.deps.graceMs ?? 3000), failed: 0 })
    if ((this.due.get(event)?.at ?? 0) > now) return
    if (!(await asks.hold(ask.ask_id, 60_000))) return
    let gone = false
    try {
      const line = cloudLine(ask)
      const answer = await sessions.post(
        session,
        envelope("throne", "throne", line),
        "throne",
        "throne",
        line,
        { event, to: async () => {}, refused: () => {} },
      )
      if (answer.ok) {
        await asks.delivered(ask.ask_id, "push")
        log?.(`ask ${ask.ask_id}: ${ask.state}, told ${session}`)
        return
      }
      // Archived or deleted: it stays so.
      gone = answer.status === 404 || answer.status === 410 || (await sessions.inactive(answer))
      throw await sessions.apiError("Claude refused it", answer)
    } catch (error) {
      await asks.release(ask.ask_id)
      const failed = (known?.failed ?? 0) + 1
      const at = gone ? Infinity : this.now() + Math.min(retryMs * 2 ** (failed - 1), retryMax)
      this.due.set(event, { at, failed })
      log?.(
        `ask ${ask.ask_id}: ${session} not told${gone ? ", nor will it be" : ""}: ${error instanceof Error ? error.message : String(error)}`,
      )
    }
  }
}
