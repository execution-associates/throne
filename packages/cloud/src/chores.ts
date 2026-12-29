// What comes round on a machine by itself, as it has one alarm for all of it (guard.ts): what each of
// its parts has due, by that part's own word; and once a day its tidying, of the log's entries past
// the days they are kept (log/settings.ts) and of what the parts keep. An empty machine has nothing
// to tidy and is not woken for it.
import type { Db } from "@throne/chat-server/pg"
import type { EventLog } from "../../server/src/log/log.ts"

const day = 86_400_000
/** How long one part's work is waited for. It goes on meanwhile, and is not begun again beside itself. */
const mostMs = 20_000
const failedMs = 60_000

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
    const again = Date.now() + mostMs
    const times = [
      await this.tidying(),
      ...(await Promise.all(
        this.parts.map(async (one) => {
          if (this.busy.has(one.name)) return again
          const next = await one.next()
          return next === undefined ? undefined : Math.max(next, this.later.get(one.name) ?? 0)
        }),
      )),
    ]
    const known = times.filter((one) => typeof one === "number")
    return known.length > 0 ? Math.min(...known) : null
  }

  private readonly busy = new Set<string>()
  /** One that failed is left alone for a while: what it has due is due still, and would wake the machine each second. */
  private readonly later = new Map<string, number>()
  private async part({ name, tick }: Chore): Promise<void> {
    if (this.busy.has(name) || (this.later.get(name) ?? 0) > Date.now()) return
    this.later.delete(name)
    this.busy.add(name)
    const work = tick()
      .catch((error: unknown) => {
        this.later.set(name, Date.now() + failedMs)
        console.log(`${name}: put off: ${error instanceof Error ? error.message : error}`)
      })
      .finally(() => this.busy.delete(name))
    let timer: ReturnType<typeof setTimeout> | undefined
    await Promise.race([work, new Promise((done) => (timer = setTimeout(done, mostMs)))])
    clearTimeout(timer)
  }

  private async tidying(): Promise<number | null> {
    const row = await this.db.get<{ last: string | null; any: number }>(
      "SELECT (SELECT value FROM about WHERE name='tidied') AS last, (EXISTS(SELECT 1 FROM log_entries) OR EXISTS(SELECT 1 FROM cloud_notes) OR EXISTS(SELECT 1 FROM secrets WHERE name LIKE 'oauth-pending:%')) AS any",
    )
    return row?.any ? Number(row.last ?? 0) + day : null
  }

  async tick(): Promise<void> {
    // One that fails, or takes for ever, keeps none of the others.
    for (const one of this.parts) await this.part(one)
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
