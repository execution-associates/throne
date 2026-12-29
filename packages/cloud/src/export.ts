// Everything a machine keeps, for its person to take away: a line of JSON for each thing. The docs
// come first as text, to be read by anybody; after them every table as it is, so that nothing is left
// out by not being thought of.
//
// What would open something is named and not given, by what it is and not by where it lies: whatever
// is sealed, whatever a column or a field calls a token, a password, or a hash of one, and every
// value the machine keeps sealed wherever else it stands, as in what an agent was told. A sign-in
// under way is nothing yet, and is left out.
import type { DocStore } from "../../server/src/docs.ts"
import { type Mask, maskText } from "../../server/src/mask.ts"

/** The database's own, and the log's index, whose words are in the log. */
const notTheirs = /^(sqlite_|_cf_|log_words|sequences$|said$)/
const underWay = /^oauth-pending:/
const withheld = "(not in this file)"
/** What seals writes, with the marks of who kept it (server/src/sealer.ts, secrets.ts). */
const sealed = /(?:\b(?:kept|sealed):)+[\w+/:=.-]+|\bv1:[\w+/-]{38,}={0,2}/g
const opens =
  /(^|_)(secret|token|password|passphrase|credentials?|nonce|verifier|auth|authorization|p256dh|cookie|signature|hash|digest|sealed)$|(^|_)(private|secret|signing|api|access|client)_?key$/
/** Whether what goes by this name opens something, or is made from what does. */
const isOpener = (name: string): boolean =>
  opens.test(
    name
      .replaceAll(/([a-z\d])([A-Z])/g, "$1_$2")
      .replaceAll("-", "_")
      .toLowerCase(),
  )
/** An address that whoever has it may write to: a browser's, for its notifications. */
const isAddress = (table: string, column: string) =>
  column === "endpoint" && table.includes("subscription")

/** At most so much is read at once: a machine's files are pieces of a megabyte. */
const atOnce = { rows: 100, size: 4 << 20 }

const parsed = (text: string): object | undefined => {
  if (!/^\s*[[{]/.test(text)) return undefined
  try {
    return JSON.parse(text) as object
  } catch {
    return undefined
  }
}
/** A value with whatever a field of it calls a token and the like withheld; the same one if none does. */
const fields = (value: unknown): unknown => {
  if (typeof value !== "object" || value === null) return value
  let changed = false
  const all = Object.entries(value).map(([name, one]) => {
    const kept =
      typeof one === "string" && one !== "" && isOpener(name)
        ? withheld
        : typeof one === "string"
          ? inText(one)
          : fields(one)
    changed ||= kept !== one
    return [name, kept] as const
  })
  if (!changed) return value
  return Array.isArray(value) ? all.map(([, one]) => one) : Object.fromEntries(all)
}
/** The same of JSON that is kept as text, which stays as it was written where nothing is withheld. */
const inText = (text: string): string => {
  const value = parsed(text)
  const kept = fields(value)
  return kept === value ? text : JSON.stringify(kept)
}

/** Every text in it, however deep, by the name of its field. */
const texts = (value: object): (readonly [string, string])[] =>
  Object.entries(value).flatMap(([name, one]: [string, unknown]) =>
    typeof one === "string"
      ? [[name, one] as const]
      : typeof one === "object" && one !== null
        ? texts(one)
        : [],
  )

/** Every value that the machine keeps sealed, however often it was. */
function valuesOf(storage: DurableObjectStorage, open: (sealed: string) => string): Mask[] {
  const values = new Map<string, string>()
  const add = (name: string, text: string): void => {
    const plain = text.replace(/^(?:(?:kept|sealed):)+/, "")
    if (plain.startsWith("v1:")) {
      try {
        return add(name, open(plain))
      } catch {
        // Not of this machine's key: nobody here knows what it is.
        return
      }
    }
    const inside = parsed(plain)
    if (inside) {
      const all = texts(inside)
      const openers = all.filter(([field, one]) => isOpener(field) || one.search(sealed) === 0)
      // None that says so: a server's headers, by names of its own.
      for (const [, one] of openers.length > 0 ? openers : all) add(name, one)
      return
    }
    if (plain === "") return
    values.set(plain, name)
    const bearer = /^bearer\s+(\S+)$/i.exec(plain)?.[1]
    if (bearer) values.set(bearer, name)
  }
  for (const { name, value } of storage.sql.exec<{ name: string; value: string }>(
    "SELECT name, value FROM secrets",
  )) {
    // Its name is the state that whoever finishes it comes back with.
    if (underWay.test(name)) add("sign-in", name.replace(underWay, ""))
    add(underWay.test(name) ? "sign-in" : name, value)
  }
  return [...values].map(([value, name]) => ({ name: name.replace(/^agent-secret:/, ""), value }))
}

export async function* everythingOf(
  storage: DurableObjectStorage,
  docs: Pick<DocStore, "list" | "read">,
  open: (sealed: string) => string,
): AsyncGenerator<object> {
  const values = valuesOf(storage, open)
  // As a file has them, byte by byte.
  const bytes = values.map(({ name, value }) => ({
    name: Buffer.from(name).toString("latin1"),
    value: Buffer.from(value).toString("latin1"),
  }))
  // What stands in place of one is written in letters that a file has as several bytes.
  const latin = (text: string) =>
    text.replaceAll(/[⟨⟩]/g, (one) => Buffer.from(one).toString("latin1"))
  const clean = (text: string) => maskText(text.replaceAll(sealed, withheld), values)
  const plain = (table: string, column: string, value: SqlStorageValue): unknown => {
    if (value === null) return null
    if (value instanceof ArrayBuffer) {
      const kept = latin(
        maskText(Buffer.from(value).toString("latin1").replaceAll(sealed, withheld), bytes),
      )
      return { base64: Buffer.from(kept, "latin1").toString("base64") }
    }
    if (typeof value !== "string" || value === "") return value
    if (table === "secrets" && column === "value") return withheld
    return isOpener(column) || isAddress(table, column) ? withheld : clean(inText(value))
  }
  yield {
    throne: "everything on this machine",
    at: new Date().toISOString(),
    note: "One thing a line. The values of secrets and keys are not in this file.",
  }
  for (const archived of [false, true])
    for (const { id, title } of await docs.list({ archived })) {
      const doc = await docs.read(id).catch(() => undefined)
      if (doc) yield { doc: id, title: clean(title), text: clean(doc.text) }
    }
  const tables = storage.sql
    .exec<{ name: string }>("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")
    .toArray()
    .filter(({ name }) => !notTheirs.test(name))
  for (const { name } of tables)
    for (let after = -1; ;) {
      const rows: Record<string, SqlStorageValue>[] = []
      let size = 0
      for (const row of storage.sql.exec<Record<string, SqlStorageValue>>(
        `SELECT rowid AS "rowid ", * FROM "${name}" WHERE rowid > ? ORDER BY rowid LIMIT ${atOnce.rows}`,
        after,
      )) {
        rows.push(row)
        for (const one of Object.values(row))
          size +=
            typeof one === "string" ? one.length : one instanceof ArrayBuffer ? one.byteLength : 8
        if (size > atOnce.size) break
      }
      if (rows.length === 0) break
      for (const { "rowid ": at, ...row } of rows) {
        after = Number(at)
        if (name === "secrets" && underWay.test(String(row.name))) continue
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
