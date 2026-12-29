// What a machine tidies of itself, once a day: the log's entries past the days they are kept
// (log/settings.ts). An empty machine has nothing to tidy and is not woken for it.
import type { Db } from "@throne/chat-server/pg"
import type { EventLog } from "../../server/src/log/log.ts"

const day = 86_400_000

export class Chores {
  constructor(
    private readonly db: Db,
    private readonly log: Pick<EventLog, "prune">,
  ) {}

  async at(): Promise<number | null> {
    const row = await this.db.get<{ last: string | null; any: number }>(
      "SELECT (SELECT value FROM about WHERE name='tidied') AS last, EXISTS(SELECT 1 FROM log_entries) AS any",
    )
    return row?.any ? Number(row.last ?? 0) + day : null
  }

  async tick(): Promise<void> {
    const at = await this.at()
    if (at === null || at > Date.now()) return
    // Said first: one that cannot be done is tried again tomorrow, not every second.
    await this.db.run(
      "INSERT INTO about(name,value) VALUES('tidied',?) ON CONFLICT(name) DO UPDATE SET value=excluded.value",
      String(Date.now()),
    )
    await this.log.prune()
  }
}
