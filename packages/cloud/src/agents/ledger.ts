// What an account's agents asked of models, kept by its guard: each call is one row from before it is
// made until the meter has said that it heard what it used, so none is ever missed, whatever is cut
// off between. One that the meter heard, and whose answer did not come back (this went meanwhile, or
// the answer was late), is told again by the same id: a meter counts an id once, at its largest.
import type { DurableObjectStorage } from "@cloudflare/workers-types"
import { inTime } from "./time.ts"
import { type Asked, type Meter, type ModelEnv, priceOf, type Tokens, usdOf } from "./model.ts"

const table = `CREATE TABLE IF NOT EXISTS model_calls (
  id TEXT PRIMARY KEY, asked TEXT NOT NULL, seen TEXT, tokens TEXT, cut INTEGER NOT NULL DEFAULT 0
)`
/** When to try again at a meter that did not answer. */
const againMs = 60_000
/** How long the meter may take to answer. */
const waitMs = 10_000
type Row = { id: string; asked: string; seen: string | null; tokens: string | null; cut: number }

export class Ledger {
  constructor(
    private readonly storage: DurableObjectStorage,
    private readonly env: ModelEnv,
  ) {
    this.open()
  }
  /** Makes the table: again after all of the storage went, as a reader may still say what it had. */
  open(): void {
    const { storage } = this
    storage.sql.exec(table)
    // A table that is there is given what it has not: no guard is ever begun anew.
    const has = new Set(
      storage.sql
        .exec<{ name: string }>("PRAGMA table_info(model_calls)")
        .toArray()
        .map((one) => one.name),
    )
    if (!has.has("seen")) storage.sql.exec("ALTER TABLE model_calls ADD COLUMN seen TEXT")
  }

  private get meter(): Meter | undefined {
    return this.env.METER
  }

  /** Why the call may not be made; null when it may, and then it is on the books. */
  async may(asked: Asked): ReturnType<Meter["may"]> {
    // It decides on what was spent, so it hears all of that first.
    await this.tell()
    // Without somebody who counts there is no limit, so nothing is spent.
    if (!this.meter) return "Models can't be used here yet: nobody counts what they cost."
    try {
      const no = await inTime(this.meter.may(asked), waitMs)
      if (no !== null) return no
    } catch {
      return "Throne could not ask whether this may be spent, so it did not ask the model. Try again in a minute."
    }
    this.storage.sql.exec(
      "INSERT INTO model_calls(id,asked) VALUES(?,?)",
      asked.id,
      JSON.stringify(asked),
    )
    return null
  }

  /** What a call has used so far, should nobody be there to say it at its end. */
  seen(id: string, tokens: Tokens): void {
    this.storage.sql.exec(
      "UPDATE model_calls SET seen=? WHERE id=? AND tokens IS NULL",
      JSON.stringify(tokens),
      id,
    )
  }

  /** What a call used. Said twice before the meter has heard of it, the larger is true. */
  async spent(id: string, tokens: Tokens, cut: boolean): Promise<void> {
    const [row] = this.storage.sql.exec<Row>("SELECT * FROM model_calls WHERE id=?", id).toArray()
    if (!row || (row.tokens !== null && total(JSON.parse(row.tokens) as Tokens) >= total(tokens)))
      return
    this.storage.sql.exec(
      "UPDATE model_calls SET tokens=?, cut=? WHERE id=?",
      JSON.stringify(tokens),
      Number(cut),
      id,
    )
    await this.tell()
  }

  /**
   * Nobody goes on with this call any more, or with any: it was cut off, and used what was last seen
   * of it, or else what it was sent. One that is `live` is counted by who reads it (model.ts).
   */
  async left(id: string | undefined, live: ReadonlySet<string>): Promise<void> {
    const rows = this.storage.sql
      .exec<Row>("SELECT * FROM model_calls WHERE tokens IS NULL AND id=coalesce(?,id)", id ?? null)
      .toArray()
    for (const row of rows) {
      if (live.has(row.id)) continue
      const { about } = JSON.parse(row.asked) as Asked
      const seen = row.seen === null ? undefined : (JSON.parse(row.seen) as Tokens)
      await this.spent(
        row.id,
        seen ?? { input: about, output: 0, cache_read: 0, cache_write: 0 },
        true,
      )
    }
  }

  private telling: Promise<void> = Promise.resolve()
  private next: Promise<void> | undefined
  /** Tells the meter of each call that is over. Never rejects. */
  tell(): Promise<void> {
    // One round waits behind the one under way, and tells all there is by then.
    this.next ??= this.telling = this.telling.then(async () => {
      this.next = undefined
      const rows = this.storage.sql
        .exec<Row>("SELECT * FROM model_calls WHERE tokens IS NOT NULL")
        .toArray()
      for (const row of rows) {
        const asked = JSON.parse(row.asked) as Asked
        const tokens = JSON.parse(row.tokens!) as Tokens
        try {
          await inTime(
            Promise.resolve(
              this.meter?.spent({
                ...asked,
                tokens,
                usd: usdOf(tokens, priceOf(this.env, asked.model)),
                cut: row.cut === 1,
              }),
            ),
            waitMs,
          )
        } catch (error) {
          console.error("the meter did not hear what was spent:", String(error))
          await this.again()
          return
        }
        // Unless more was said of it while the meter heard this: then that is told too.
        this.storage.sql.exec("DELETE FROM model_calls WHERE id=? AND tokens=?", row.id, row.tokens)
      }
    })
    return this.next
  }

  /** When there is still something to tell: the guard's alarm is no later. */
  owes(): number | undefined {
    const [row] = this.storage.sql
      .exec("SELECT 1 FROM model_calls WHERE tokens IS NOT NULL LIMIT 1")
      .toArray()
    return row ? Date.now() + againMs : undefined
  }
  private async again(): Promise<void> {
    const at = Date.now() + againMs
    const set = await this.storage.getAlarm()
    if (set === null || set > at) await this.storage.setAlarm(at)
  }
}

const total = (tokens: Tokens): number =>
  tokens.input + tokens.output + tokens.cache_read + tokens.cache_write
