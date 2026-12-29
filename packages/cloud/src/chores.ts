// What a machine tidies of itself, once a day: the log's entries past the days they are kept
// (log/settings.ts). An empty machine has nothing to tidy and is not woken for it. And what its agents
// have due (agents/agents.ts).
import type { Db } from "@throne/chat-server/pg"
import type { EventLog } from "../../server/src/log/log.ts"

const day = 86_400_000

export class Chores {
  constructor(
    private readonly db: Db,
    private readonly log: Pick<EventLog, "prune">,
    private readonly agents: () => {
      readonly at: () => Promise<number | null>
      readonly tick: () => Promise<void>
    },
  ) {}

  async at(): Promise<number | null> {
    const times = [await this.agents().at(), await this.tidyAt()]
    const soonest = Math.min(...times.filter((one) => one !== null))
    return Number.isFinite(soonest) ? soonest : null
  }

  async tick(): Promise<void> {
    await this.agents().tick()
    await this.tidy()
  }

  private async tidyAt(): Promise<number | null> {
    const row = await this.db.get<{ last: string | null; any: number }>(
      "SELECT (SELECT value FROM about WHERE name='tidied') AS last, EXISTS(SELECT 1 FROM log_entries) AS any",
    )
    return row?.any ? Number(row.last ?? 0) + day : null
  }

  private async tidy(): Promise<void> {
    const at = await this.tidyAt()
    if (at === null || at > Date.now()) return
    // Said first: one that cannot be done is tried again tomorrow, not every second.
    await this.db.run(
      "INSERT INTO about(name,value) VALUES('tidied',?) ON CONFLICT(name) DO UPDATE SET value=excluded.value",
      String(Date.now()),
    )
    await this.log.prune()
  }
}
