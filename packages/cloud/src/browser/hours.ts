// How long a machine's browser was open, for the deployment's bill, kept by its guard until the meter
// has said that it heard it. Each browser is told by its id with all of its time so far: told again,
// it is no other, and a meter counts an id once, at its largest.
import { inTime } from "../agents/time.ts"

const table = `CREATE TABLE IF NOT EXISTS browser_hours (
  id TEXT PRIMARY KEY, since INTEGER NOT NULL, ms INTEGER NOT NULL, told INTEGER NOT NULL DEFAULT 0, over INTEGER NOT NULL DEFAULT 0
)`
type Row = { id: string; since: number; ms: number; told: number; over: number }
/** A method that the deployment's `METER` may have. */
interface Reports {
  browsed?(of: { machine: string; id: string; since: number; ms: number }): Promise<void>
}
const againMs = 60_000
/** One that is open is told of this often, so that a long one is not all told at its end. */
const eachMs = 10 * 60_000

export class Hours {
  constructor(
    private readonly storage: DurableObjectStorage,
    private readonly env: { readonly METER?: unknown },
    private readonly machine: string,
    private readonly now: () => number = Date.now,
  ) {
    this.open()
  }
  open(): void {
    this.storage.sql.exec(table)
  }
  add(id: string, ms: number, over: boolean): void {
    this.storage.sql.exec(
      "INSERT INTO browser_hours(id,since,ms,over) VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET ms=ms+excluded.ms, over=max(over,excluded.over)",
      id,
      this.now() - ms,
      ms,
      Number(over),
    )
  }
  private due(): Row[] {
    return this.storage.sql
      .exec<Row>("SELECT * FROM browser_hours")
      .toArray()
      .filter((one) => one.over === 1 || one.ms - one.told >= eachMs)
  }
  /** Never rejects. */
  async tell(): Promise<void> {
    const meter = this.env.METER as Reports | undefined
    for (const { id, since, ms, over } of this.due()) {
      if (meter)
        try {
          await inTime(
            Promise.resolve(meter.browsed!({ machine: this.machine, id, since, ms })),
            10_000,
          )
        } catch (error) {
          // A binding has every name, and says only once it is called that there is none.
          if (!/does not implement|is not a function/.test(String(error))) {
            console.error("the meter did not hear of a browser:", String(error))
            const set = await this.storage.getAlarm()
            const at = this.now() + againMs
            if (set === null || set > at) await this.storage.setAlarm(at)
            return
          }
        }
      this.storage.sql.exec("UPDATE browser_hours SET told=? WHERE id=?", ms, id)
      if (over === 1) this.storage.sql.exec("DELETE FROM browser_hours WHERE id=? AND ms=?", id, ms)
    }
  }
  owes(): number | undefined {
    return this.due().length > 0 ? this.now() + againMs : undefined
  }
}
