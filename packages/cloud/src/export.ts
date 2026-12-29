// Everything a machine keeps, for its person to take away: a line of JSON for each thing. The docs
// come first as text, to be read by anybody; after them every table as it is, so that nothing is left
// out by not being thought of. What would open something elsewhere is named and not given.
import type { DocStore } from "../../server/src/docs.ts"

/** The database's own, and the log's index, whose words are in the log. */
const notTheirs = /^(sqlite_|_cf_|log_words|sequences$|said$)/
const withheld = /^(secret|token|key_hash|sealed)$/
const rowsAtOnce = 100

const plain = (table: string, column: string, value: SqlStorageValue): unknown =>
  value !== null && (withheld.test(column) || (table === "secrets" && column === "value"))
    ? "(not in this file)"
    : value instanceof ArrayBuffer
      ? { base64: Buffer.from(value).toString("base64") }
      : value

export async function* everythingOf(
  storage: DurableObjectStorage,
  docs: Pick<DocStore, "list" | "read">,
): AsyncGenerator<object> {
  yield {
    throne: "everything on this machine",
    at: new Date().toISOString(),
    note: "One thing a line. The values of secrets and keys are not in this file.",
  }
  for (const archived of [false, true])
    for (const { id, title } of await docs.list({ archived })) {
      const doc = await docs.read(id).catch(() => undefined)
      if (doc) yield { doc: id, title, text: doc.text }
    }
  const tables = storage.sql
    .exec<{ name: string }>("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")
    .toArray()
    .filter(({ name }) => !notTheirs.test(name))
  for (const { name } of tables)
    for (let after = -1; ;) {
      const rows = storage.sql
        .exec<Record<string, SqlStorageValue>>(
          `SELECT rowid AS "rowid ", * FROM "${name}" WHERE rowid > ? ORDER BY rowid LIMIT ${rowsAtOnce}`,
          after,
        )
        .toArray()
      if (rows.length === 0) break
      for (const { "rowid ": at, ...row } of rows) {
        after = Number(at)
        yield {
          table: name,
          row: Object.fromEntries(
            Object.entries(row).map(([column, value]) => [column, plain(name, column, value)]),
          ),
        }
      }
    }
}

/** The same as a file, made as it is read: a machine's whole log never stands in memory at once. */
export function asFile(things: AsyncGenerator<object>): Response {
  const text = new TextEncoder()
  return new Response(
    new ReadableStream({
      type: "bytes",
      async pull(to) {
        const { done, value } = await things.next()
        if (done) {
          to.close()
          // A reader waiting with a buffer of its own is told of the end by this.
          ;(to as { byobRequest?: { respond(n: number): void } | null }).byobRequest?.respond(0)
        } else to.enqueue(text.encode(`${JSON.stringify(value)}\n`))
      },
      async cancel() {
        await things.return(undefined)
      },
    } as UnderlyingByteSource),
    { headers: { "content-type": "application/x-ndjson" } },
  )
}
