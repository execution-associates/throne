// What an account's agents asked of models, kept by its guard: each call is one row from before it is
// made until the meter has heard what it used, so it is told of once, whatever is cut off between.
import { type Asked, type Meter, type ModelEnv, priceOf, type Tokens, usdOf } from "./model.ts"

const table = `CREATE TABLE IF NOT EXISTS model_calls (
  id TEXT PRIMARY KEY, asked TEXT NOT NULL, tokens TEXT, cut INTEGER NOT NULL DEFAULT 0
)`
/** When to try again at a meter that did not answer. */
const againMs = 60_000
type Row = { id: string; asked: string; tokens: string | null; cut: number }

export class Ledger {
  constructor(
    private readonly storage: DurableObjectStorage,
    private readonly env: ModelEnv,
  ) {
    storage.sql.exec(table)
  }

  private get meter(): Meter | undefined {
    return this.env.METER
  }

  /** Why the call may not be made; null when it may, and then it is on the books. */
  async may(asked: Asked): Promise<string | null> {
    // It decides on what was spent, so it hears all of that first.
    await this.tell()
    if (!asked.own) {
      // Without somebody who counts there is no limit, so nothing is spent.
      if (!this.meter) return "Models can't be used here yet: nobody counts what they cost."
      try {
        const no = await this.meter.may(asked)
        if (no !== null) return no
      } catch {
        return "Throne could not ask whether this may be spent, so it did not ask the model. Try again in a minute."
      }
    }
    this.storage.sql.exec(
      "INSERT INTO model_calls(id,asked) VALUES(?,?)",
      asked.id,
      JSON.stringify(asked),
    )
    return null
  }

  /** What a call used. The first word on it stands. */
  async spent(id: string, tokens: Tokens, cut: boolean): Promise<void> {
    this.storage.sql.exec(
      "UPDATE model_calls SET tokens=?, cut=? WHERE id=? AND tokens IS NULL",
      JSON.stringify(tokens),
      Number(cut),
      id,
    )
    await this.tell()
  }

  /** Nobody waits for this call any more, or for any: one that said nothing of itself was cut off. */
  async left(id?: string): Promise<void> {
    const rows = this.storage.sql
      .exec<Row>("SELECT * FROM model_calls WHERE tokens IS NULL AND id=coalesce(?,id)", id ?? null)
      .toArray()
    for (const row of rows) {
      const { about } = JSON.parse(row.asked) as Asked
      await this.spent(row.id, { input: about, output: 0, cache_read: 0, cache_write: 0 }, true)
    }
  }

  private telling: Promise<void> = Promise.resolve()
  /** Tells the meter of each call that is over. Never rejects. */
  tell(): Promise<void> {
    this.telling = this.telling.then(async () => {
      const rows = this.storage.sql
        .exec<Row>("SELECT * FROM model_calls WHERE tokens IS NOT NULL")
        .toArray()
      for (const row of rows) {
        const asked = JSON.parse(row.asked) as Asked
        const tokens = JSON.parse(row.tokens!) as Tokens
        try {
          await this.meter?.spent({
            ...asked,
            tokens,
            usd: usdOf(tokens, priceOf(this.env, asked.model)),
            cut: row.cut === 1,
          })
        } catch (error) {
          console.error("the meter did not hear what was spent:", String(error))
          await this.again()
          return
        }
        this.storage.sql.exec("DELETE FROM model_calls WHERE id=?", row.id)
      }
    })
    return this.telling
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
