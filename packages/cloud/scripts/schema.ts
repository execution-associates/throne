// Writes throne's schema as it stands after every migration, for SQLite: read out of a Postgres
// that throne's own migrations made, so it is never a second description of it.
//   THRONE_TEST_DATABASE_URL=… bun packages/cloud/scripts/schema.ts
import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { memoryStore } from "../../server/src/store.ts"

const db = await memoryStore()
/** The brackets a match took that close others than its own. */
const extra = (whole: string) =>
  ")".repeat(Math.max(0, whole.split(")").length - whole.split("(").length))
const plain = (text: string) =>
  text
    .replaceAll(/::[a-z_ ]+(\[\])?(?=[\s),\]]|$)/g, "")
    .replaceAll("public.", "")
    .replaceAll(" USING btree", "")
    .replaceAll(/SET NULL \([^)]*\)/g, "SET NULL")
    .replaceAll(
      /= ANY \(+ARRAY\[([^\]]*)\]\)+/g,
      (whole, list: string) => `IN (${list})${extra(whole)}`,
    )
    .replaceAll(
      /<> ALL \(+ARRAY\[([^\]]*)\]\)+/g,
      (whole, list: string) => `NOT IN (${list})${extra(whole)}`,
    )
    .replaceAll("!~~", "NOT LIKE")
    .replaceAll("~~", "LIKE")
const tables = await db.all<{ oid: number; name: string }>(
  "SELECT c.oid::int AS oid, c.relname AS name FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE c.relkind='r' AND n.nspname='public' ORDER BY c.relname",
)
/** The next number of a sequence, which is a row of `sequences`. */
const next = (sequence: string) =>
  `INSERT INTO sequences(name,n) VALUES('${sequence}',1) ON CONFLICT(name) DO UPDATE SET n=n+1;`
const statements: string[] = ["CREATE TABLE sequences (name TEXT PRIMARY KEY, n INTEGER NOT NULL)"]
const left: string[] = []
const later: string[] = []
const json = new Map<string, Set<string>>()
/** By table: which of its columns are JSON. */
const byTable: Record<string, string[]> = {}
const others: Record<string, string[]> = {}
/** Those that are true or false: 1 or 0 there. */
const booleans: Record<string, string[]> = {}
for (const { oid, name } of tables) {
  const columns = await db.all<{
    name: string
    type: string
    needed: number
    value: string | null
    identity: string
    made: string
  }>(
    `SELECT a.attname AS name, format_type(a.atttypid,a.atttypmod) AS type, a.attnotnull AS needed, a.attidentity::text AS identity, a.attgenerated::text AS made,
       pg_get_expr(d.adbin,d.adrelid) AS value FROM pg_attribute a LEFT JOIN pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum
       WHERE a.attrelid=? AND a.attnum>0 AND NOT a.attisdropped ORDER BY a.attnum`,
    oid,
  )
  // Words to search by are Postgres's own kind: the log's search is another thing here.
  if (columns.some((one) => one.type === "tsvector")) left.push(`${name}: its search words`)
  columns.splice(0, columns.length, ...columns.filter((one) => one.type !== "tsvector"))
  const constraints = await db.all<{ kind: string; def: string }>(
    "SELECT contype::text AS kind, pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conrelid=? AND contype IN ('p','u','f','c') ORDER BY contype",
    oid,
  )
  const counted = columns.find((one) => one.identity !== "" || one.value?.startsWith("nextval"))
  const type = (one: string) =>
    /^(bigint|integer|smallint|boolean)$/.test(one)
      ? "INTEGER"
      : one === "bytea"
        ? "BLOB"
        : /^(double|real|numeric)/.test(one)
          ? "REAL"
          : "TEXT"
  byTable[name] = columns.filter((one) => /json|\[\]/.test(one.type)).map((one) => one.name)
  others[name] = columns
    .filter((one) => !/json|\[\]|^boolean$/.test(one.type))
    .map((one) => one.name)
  booleans[name] = columns.filter((one) => one.type === "boolean").map((one) => one.name)
  const lines = columns.map((one) => {
    if (/json/.test(one.type)) json.set(one.name, (json.get(one.name) ?? new Set()).add("json"))
    else json.set(one.name, (json.get(one.name) ?? new Set()).add("other"))
    if (
      one === counted &&
      constraints.some((c) => c.kind === "p" && c.def === `PRIMARY KEY (${one.name})`)
    )
      return `"${one.name}" INTEGER PRIMARY KEY AUTOINCREMENT`
    if (one.made !== "")
      return `"${one.name}" ${type(one.type)} GENERATED ALWAYS AS (${plain(one.value!)}) STORED`
    return `"${one.name}" ${type(one.type)}${one.needed && one !== counted ? " NOT NULL" : ""}${one.value !== null && one !== counted ? ` DEFAULT ${/^[\w'.-]+$/.test(plain(one.value)) ? plain(one.value) : `(${plain(one.value)})`}` : ""}`
  })
  // A number of its own beside its key, never given twice: not its place among the rows, which
  // a row made after another went would have again.
  const sequence = /nextval\('(\w+)'/.exec(counted?.value ?? "")?.[1] ?? `${name}_${counted?.name}`
  if (
    counted &&
    !constraints.some((c) => c.kind === "p" && c.def === `PRIMARY KEY (${counted.name})`)
  )
    later.push(
      `CREATE TRIGGER "${name}_${counted.name}" AFTER INSERT ON "${name}" WHEN NEW."${counted.name}" IS NULL BEGIN ${next(sequence)} UPDATE "${name}" SET "${counted.name}"=(SELECT n FROM sequences WHERE name='${sequence}') WHERE rowid=NEW.rowid; END`,
    )
  for (const { kind, def } of constraints) {
    if (kind === "p" && counted && def === `PRIMARY KEY (${counted.name})`) continue
    // A check that SQLite cannot read is left to Postgres: it guards, and changes nothing.
    if (kind === "c" && /ANY|ARRAY|jsonb|~|octet_length|length/.test(plain(def)))
      left.push(`${name}: ${def}`)
    else if (kind === "p" && columns.some((one) => one.made !== "" && def.includes(one.name)))
      lines.push(plain(def).replace("PRIMARY KEY", "UNIQUE"))
    else lines.push(plain(def))
  }
  statements.push(`CREATE TABLE "${name}" (\n  ${lines.join(",\n  ")}\n)`)
}
for (const { def, name } of await db.all<{ def: string; name: string }>(
  `SELECT pg_get_indexdef(i.indexrelid) AS def, c.relname AS name FROM pg_index i JOIN pg_class c ON c.oid=i.indexrelid JOIN pg_namespace n ON n.oid=c.relnamespace
     WHERE n.nspname='public' AND NOT EXISTS (SELECT 1 FROM pg_constraint k WHERE k.conindid=i.indexrelid AND k.contype IN ('p','u'))`,
))
  if (/USING gin|jsonb|ANY|~/.test(plain(def))) left.push(`index ${name}`)
  else statements.push(plain(def))
for (const { name, on } of await db.all<{ name: string; on: string }>(
  "SELECT t.tgname AS name, c.relname AS on FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid WHERE NOT t.tgisinternal",
))
  left.push(`trigger ${name} on ${on}`)
const seeds: Array<{ table: string; row: Record<string, unknown> }> = []
for (const { oid, name } of tables) {
  if (/migrations|_version$/.test(name) && name !== "plan_version") continue
  const made = new Set(
    (
      await db.all<{ name: string }>(
        "SELECT attname AS name FROM pg_attribute WHERE attrelid=? AND attnum>0 AND (attgenerated<>'' OR attidentity<>'')",
        oid,
      )
    ).map((one) => one.name),
  )
  for (const row of await db.all<Record<string, unknown>>(`SELECT * FROM "${name}"`))
    seeds.push({
      table: name,
      row: Object.fromEntries(Object.entries(row).filter(([one]) => !made.has(one))),
    })
}
console.log(`rows from the start: ${seeds.map((one) => one.table).join(", ")}`)
statements.push(...later)
const { Database } = await import("bun:sqlite")
const tried = new Database(":memory:")
for (const statement of statements)
  try {
    tried.run(statement)
  } catch (error) {
    console.log(`SQLite refuses: ${error}\n${statement}`)
  }
const mixed = [...json].filter(([, kinds]) => kinds.size === 2).map(([name]) => name)
const out = join(import.meta.dir, "../src/db")
mkdirSync(out, { recursive: true })
writeFileSync(
  join(out, "schema.json"),
  JSON.stringify({ statements, json: byTable, booleans, others, seeds }, null, 1),
)
console.log(
  `${tables.length} tables, ${statements.length} statements; left out:\n  ${left.join("\n  ")}\nnames that are JSON in one table and not in another: ${mixed.join(", ")}`,
)
await db.close()
