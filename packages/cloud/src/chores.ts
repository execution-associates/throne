// What comes round on a machine by itself, as it has one alarm for all of it (guard.ts): what each of
// its parts has due, by that part's own word; and once a day its tidying, of the log's entries past
// the days they are kept (log/settings.ts) and of what the parts keep. An empty machine has nothing
// to tidy and is not woken for it.
import type { Db } from "@throne/chat-server/pg"
import type { EventLog } from "../../server/src/log/log.ts"

const day = 86_400_000

export interface Chore {
  readonly name: string
  /** When it next has something to do. */
  readonly next: () => Promise<number | undefined>
  readonly tick: () => Promise<void>
}

export class Chores {
  constructor(
    private readonly db: Db,
    private readonly log: Pick<EventLog, "prune">,
    private readonly parts: ReadonlyArray<Chore>,
    /** What else is tidied once a day. */
    private readonly tidy: ReadonlyArray<() => Promise<unknown>>,
  ) {}

  async at(): Promise<number | null> {
    const times = [
      await this.tidying(),
      ...(await Promise.all(this.parts.map((one) => one.next()))),
    ]
    const known = times.filter((one) => typeof one === "number")
    return known.length > 0 ? Math.min(...known) : null
  }

  private async tidying(): Promise<number | null> {
    const row = await this.db.get<{ last: string | null; any: number }>(
      "SELECT (SELECT value FROM about WHERE name='tidied') AS last, EXISTS(SELECT 1 FROM log_entries) AS any",
    )
    return row?.any ? Number(row.last ?? 0) + day : null
  }

  async tick(): Promise<void> {
    // One that fails keeps none of the others.
    for (const one of this.parts)
      await one
        .tick()
        .catch((error: unknown) =>
          console.log(`${one.name}: put off: ${error instanceof Error ? error.message : error}`),
        )
    const at = await this.tidying()
    if (at === null || at > Date.now()) return
    // Said first: one that cannot be done is tried again tomorrow, not every second.
    await this.db.run(
      "INSERT INTO about(name,value) VALUES('tidied',?) ON CONFLICT(name) DO UPDATE SET value=excluded.value",
      String(Date.now()),
    )
    await this.log.prune()
    for (const work of this.tidy) await work()
  }
}
