// Whether the person's answer to a question also lets the agent act in their own Chrome (own.ts). It does
// where they were told so: a question asked in a turn that wasn't theirs may look harmless, so throne says
// it under the question, and they can leave it out. Neither is the agent's to say.
import type { Db } from "@throne/chat-server/pg"

const key = "cloud:own-asks"
const most = 200

export class OwnAsks {
  constructor(private readonly db: Db) {}
  /** The questions that this goes for, each with what the person left it at. */
  async all(): Promise<Readonly<Record<string, boolean>>> {
    const row = await this.db.get<{ value: string }>("SELECT value FROM kv WHERE key=?", key)
    return row ? (JSON.parse(row.value) as Record<string, boolean>) : {}
  }
  /** In one with what was there: two at once would undo each other, and a no that is lost is a yes. */
  private put(id: string, lets: boolean, only = false): Promise<void> {
    return this.db.tx(async () => {
      const { [id]: had, ...others } = await this.all()
      if (only && had === undefined) return
      const next = Object.fromEntries([...Object.entries(others), [id, lets] as const].slice(-most))
      await this.db.run(
        "INSERT INTO kv(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
        key,
        JSON.stringify(next),
      )
    })
  }
  /** One was asked at what the person didn't begin. */
  asked(id: string): Promise<void> {
    return this.put(id, true)
  }
  /** The person leaves it out of their answer, or takes it in again. */
  leaves(id: string, lets: boolean): Promise<void> {
    return this.put(id, lets, true)
  }
  /** Whether an answer counts for it: the line that throne tells the agent names its question. */
  async lets(line: string): Promise<boolean> {
    return !Object.entries(await this.all()).some(([id, lets]) => !lets && line.includes(id))
  }
}
/** The id of the question that a tool has asked, by its answer. */
export const askIn = (result: string): string | undefined =>
  /"ask_id":\s*"([\w-]{4,80})"/.exec(result)?.[1]
