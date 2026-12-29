// Throne's database interface (packages/chat/server/src/pg.ts, `Db`) on a Durable Object's SQLite.
// Throne's SQL goes through as it is but for `dialect`, which says in SQLite what Postgres says
// another way. A statement it cannot say is an error, never a guess.
import { AsyncLocalStorage } from "node:async_hooks"
import { createHash } from "node:crypto"
import type { Db, Param } from "@throne/chat-server/pg"
import { agentTables } from "../agents/tables.ts"
import { fileTables } from "../files/store.ts"
import { fits, type Room } from "./room.ts"
import schema from "./schema.json"

const each = (list: string) => `json_each(${list})`
const rules: ReadonlyArray<readonly [RegExp, string]> = [
  [
    /SELECT value::bigint FROM jsonb_array_elements_text\((\?)::jsonb\)/g,
    `SELECT CAST(value AS INTEGER) FROM ${each("$1")}`,
  ],
  [/SELECT jsonb_array_elements_text\((\?)::jsonb\)/g, `SELECT value FROM ${each("$1")}`],
  [
    /COALESCE\(output,'\[\]'::jsonb\) \|\| jsonb_build_array\(\?::jsonb\)/g,
    `json_insert(COALESCE(output,'[]'),'$[#]',json(?))`,
  ],
  // Which rows hold a graph with this part: the one shape of `@>` throne asks.
  [
    /(\w+\.graph) @> \?::jsonb/g,
    `EXISTS (SELECT 1 FROM json_each($1,'$.nodes') node WHERE node.value->>'ref'=json_extract(?,'$.nodes[0].ref'))`,
  ],
  // A time kept as text, in ms since 1970.
  [
    /\(extract\(epoch from ([\w.]+)::timestamptz\)\s*\*\s*1000\)::bigint/g,
    "CAST(round((julianday($1)-2440587.5)*86400000) AS INTEGER)",
  ],
  [/([\w.]+)::timestamptz\s*(>=|<=|<|>)\s*\?::timestamptz/g, "julianday($1) $2 julianday(?)"],
  [
    /([\w.]+->'\w+')\s*@>\s*jsonb_build_array\(([\w.]+|\?)(?:::\w+)?\)/g,
    "EXISTS (SELECT 1 FROM json_each($1) held WHERE held.value=$2)",
  ],
  [/\bdata-'(\w+)'-'(\w+)'/g, "json_remove(data,'$.$1','$.$2')"],
  [/jsonb_set\((\w+),\s*'\{(\w+)\}',\s*'(\w+)'::jsonb\)/g, "json_set($1,'$.$2',json('$3'))"],
  [
    /SELECT to_regclass\('(\w+)'\)::text AS (\w+)/g,
    "SELECT max(name) AS $2 FROM sqlite_master WHERE name='$1'",
  ],
  // Nothing else is at work in this object while a transaction is: no row needs a lock.
  [/SELECT pg_advisory_xact_lock\(hashtextextended\(\?,0\)\)/g, "SELECT ?"],
  [/SELECT pg_advisory_xact_lock\(\d+\)/g, "SELECT 1"],
  [/SELECT pg_advisory_xact_lock\(hashtextextended\('\w+',\s*0\)\)/g, "SELECT 1"],
  // How long a statement may take: here Cloudflare says.
  [/SELECT set_config\('statement_timeout',\s*\?,\s*true\)/g, "SELECT ?"],
  // On whose behalf an ask is closed, until the transaction ends (`askEvents` reads it).
  [
    /SELECT set_config\('lasso\.ask_by', \?, true\)( AS v)?/g, // former-name
    "INSERT INTO said(name,value) VALUES('ask_by',?) ON CONFLICT(name) DO UPDATE SET value=excluded.value RETURNING value",
  ],
  [/ COLLATE "C"/g, ""],
  [/\bstarts_with\((\w+),\s*('[^']*'|\?)\)/g, "instr($1,$2)=1"],
  [/\?=ANY\(string_to_array\((\w+),' '\)\)/g, "instr(' '||$1||' ',' '||?||' ')>0"],
  [
    /jsonb_path_exists\((\w+), '\$\.rules\[\*\]\.answers\[\*\]'\)/g,
    "EXISTS (SELECT 1 FROM json_each($1,'$.rules') rule WHERE json_array_length(rule.value,'$.answers')>0)",
  ],
  // The newest of a group.
  [
    /\(array_agg\(([\w.]+) ORDER BY ([^()]+)\)( FILTER \(WHERE [^()]+\))?\)\[1\]/g,
    "(json_group_array($1 ORDER BY $2)$3)->>0",
  ],
  // The log's words (`words` below), as people type them.
  [
    /\bwords @@ websearch_to_tsquery\('english',\?\)/g,
    "log_entries.id IN (SELECT rowid FROM log_words WHERE log_words MATCH typed(?))",
  ],
  [
    /ts_headline\('english',left\((\w+),(\d+)\),websearch_to_tsquery\('english',\?\),\s*'[^']*'\)/g,
    "COALESCE((SELECT snippet(log_words,3,'**','**',' ... ',30) FROM log_words WHERE log_words MATCH typed(?) AND log_words.rowid=log_entries.id),substr($1,1,300))",
  ],
  [/\bDELETE FROM (\w+) ([a-z])\b(?= WHERE)/g, "DELETE FROM $1 AS $2"],
  [/ OVERRIDING SYSTEM VALUE\b/g, ""],
  [/\bjsonb_agg\(/g, "json_group_array("],
  [/\barray_agg\(DISTINCT ([\w.]+)\)/g, "json_group_array(DISTINCT $1)"],
  [/=\s*ANY\(\?(?:::\w+(?:\[\])?)?\)/g, " IN (SELECT value FROM json_each(listed(?)))"],
  [/<>\s*ALL\(\?(?:::\w+(?:\[\])?)?\)/g, " NOT IN (SELECT value FROM json_each(listed(?)))"],
  [/\bbool_or\(/g, "max("],
  // Postgres takes the two in either order.
  [/\bOFFSET (\d+|\?) LIMIT (\d+)/g, "LIMIT $2 OFFSET $1"],
  [/(?<!LIMIT (?:\d+|\?|-1)) OFFSET (\d+|\?)(?=\s*(?:\)|$))/g, " LIMIT -1 OFFSET $1"],
  [/\bgreatest\(/gi, "max("],
  [/\bleast\(/gi, "min("],
  [/jsonb_set\((\w+), '\{(\w+)\}', '(\[\])'\)/g, "json_set($1,'$.$2',json('$3'))"],
  [/\bpolicy\|\|('\{[^']*\}')/g, "json_patch(policy,$1)"],
  [
    /\bgenerate_series\((\d+),\s*(\d+|\?)(?:::int)?\) (\w+)/g,
    "(WITH RECURSIVE counted($3) AS (SELECT $1 UNION ALL SELECT $3+1 FROM counted WHERE $3<$2) SELECT $3 FROM counted) $3",
  ],
  [
    /jsonb_array_elements\((\?)::jsonb\) WITH ORDINALITY/g,
    "(SELECT value, key AS ordinality FROM json_each($1)) AS listed_",
  ],
  // Without it SQLite reads the ON as a join's.
  [/(\bSELECT [^()]* FROM \w+) (ON CONFLICT\b)/g, "$1 WHERE true $2"],
  [/\(SELECT FROM /g, "(SELECT 1 FROM "],
  [/\s+FOR UPDATE( OF \w+)?( SKIP LOCKED)?/g, ""],
  [/\bUPDATE (\w+) ([a-z])\b(?= SET)/g, "UPDATE $1 AS $2"],
  [/\bRETURNING [a-z]\.(\w+)$/g, "RETURNING $1"],
  // One row for each: the first by an order (the bare columns beside a max() are that row's), or any.
  [
    /SELECT DISTINCT ON \(step\) \* FROM job_run_steps WHERE run_id = \? ORDER BY step, attempt DESC/g,
    "SELECT *, max(attempt) AS newest FROM job_run_steps WHERE run_id = ? GROUP BY step",
  ],
  [/SELECT DISTINCT ON \(j\.id\) ([\s\S]*?) LIMIT 100/g, "SELECT $1 GROUP BY j.id LIMIT 100"],
  [
    /SELECT DISTINCT ON \(call_id\) line\.back, ([\s\S]*?) ORDER BY call_id, line\.back, s\.attempt/g,
    "SELECT min(line.back * 1000 + s.attempt) AS first_try, line.back, $1 GROUP BY call_id",
  ],
  // JSON's true is 1 here once it is read out.
  [/(->>'\w+')\s*=\s*'true'/g, "$1 = 1"],
  [/\bleft\((\w+(?:\.\w+)?),\s*(\d+)\)/g, "substr($1,1,$2)"],
  [/\bstrpos\(/g, "instr("],
  [/\bchr\(/g, "char("],
  // A column read as another type is that type: a number is never equal to its text here.
  [/(?<![\w.?')])([a-z_][\w.]*)::text\b/g, "CAST($1 AS TEXT)"],
  [/(?<![\w.?')])([a-z_][\w.]*)::(?:bigint|integer|int)\b/g, "CAST($1 AS INTEGER)"],
  [/([\w.]+->>'port') = \?/g, "CAST($1 AS TEXT) = ?"],
  [/::[a-z]+(\[\])?/g, ""],
  // Words anywhere in a text, whatever their case: throne asks for no other pattern this way. SQLite
  // has no escapes in one unless told, and Cloudflare takes none past fifty bytes.
  [/(\((?:'[^']*'|[^()'])*\)|\b[\w.]+) ILIKE \?/g, "instr(lower($1),lower(within(?)))>0"],
]
const foreign =
  /\b(ILIKE|jsonb_\w+|to_regclass|to_tsvector|ts_headline|websearch_to_tsquery|DISTINCT ON|string_to_array|pg_\w+)\b|@>/i
const known = new Map<string, string>()
export function dialect(sql: string): string {
  let said = known.get(sql)
  if (said === undefined) {
    said = rules.reduce((text, [from, to]) => text.replaceAll(from, to), sql)
    const left = foreign.exec(said)
    if (left)
      throw new Error(`SQLite has no ${left[0]}: ${sql.replaceAll(/\s+/g, " ").slice(0, 200)}`)
    known.set(sql, said)
  }
  return said
}

/**
 * What somebody typed to search for, as SQLite's word index asks it: every word, "a phrase",
 * one or another, and -not. A word goes in quotes, so nothing in it is an operator.
 */
export function typed(text: string): string {
  const quoted = (one: string) => `"${one.replaceAll('"', '""')}"`
  const wanted: string[] = []
  const not: string[] = []
  let or = false
  for (const [, minus, phrase, word] of text.matchAll(/(-?)(?:"([^"]*)"|([^\s"]+))/g)) {
    const one = (phrase ?? word ?? "").trim()
    if (word?.toLowerCase() === "or" && !minus) {
      or = wanted.length > 0
      continue
    }
    if (!/[\p{L}\p{N}]/u.test(one)) continue
    if (minus) not.push(quoted(one))
    else if (or) wanted.push(`${wanted.pop()} OR ${quoted(one)}`)
    else wanted.push(quoted(one))
    or = false
  }
  // Nothing to look for finds nothing.
  if (wanted.length === 0) return '""'
  const all = wanted.map((one) => `(${one})`).join(" AND ")
  return not.length === 0 ? all : `(${all}) NOT (${not.join(" OR ")})`
}

/** An array as Postgres writes one, {1,2}, or a list, as JSON. */
const listed = (list: Param): Param =>
  typeof list === "string" && list.startsWith("{") ? JSON.stringify(read(list)) : list
/** What a rule leaves to be said of a value: it is given in place of `name(?)`. */
const spoken: Readonly<Record<string, (value: Param) => Param>> = {
  typed: (value) => typed(String(value)),
  listed,
  within: (value) => {
    const inner = /^%([\s\S]*)%$/.exec(String(value))?.[1]
    if (inner === undefined) throw new Error("only words within a text can be looked for here")
    return inner.replaceAll(/\\([\\%_])/g, "$1")
  },
}

/**
 * Postgres writes and reads in one statement (WITH gone AS (DELETE … RETURNING …) …), and every
 * part sees the rows as they were before it. SQLite does not: each part runs first, in order, and
 * what it answered stands in its place.
 */
const partsOf = new Map<
  string,
  { first: ReadonlyArray<{ name: string; sql: string }>; rest: string }
>()
function parts(sql: string) {
  let found = partsOf.get(sql)
  if (!found) partsOf.set(sql, (found = split(sql)))
  return found
}
function split(sql: string): { first: ReadonlyArray<{ name: string; sql: string }>; rest: string } {
  const none = { first: [], rest: sql }
  const start = /^\s*WITH\s+(?!RECURSIVE\b)/i.exec(sql)
  if (!start || !/\bAS\s*\(\s*(?:INSERT|UPDATE|DELETE)\b/i.test(sql)) return none
  const first: Array<{ name: string; sql: string }> = []
  let at = start[0].length
  for (;;) {
    const head = /^\s*(\w+)\s+AS\s*\(/i.exec(sql.slice(at))
    if (!head) return none
    const from = at + head[0].length
    let to = from
    let deep = 1
    for (let quoted = false; deep > 0; to++) {
      const one = sql[to]
      if (one === undefined) return none
      if (one === "'") quoted = !quoted
      else if (!quoted && one === "(") deep++
      else if (!quoted && one === ")") deep--
    }
    first.push({ name: head[1]!, sql: sql.slice(from, to - 1) })
    at = to
    const more = /^\s*,/.exec(sql.slice(at))
    if (!more) return { first, rest: sql.slice(at) }
    at += more[0].length
  }
}

const tables = Object.keys(schema.json) as Array<keyof typeof schema.json>
const jsonOf = new Map<string, ReadonlySet<string>>()
/** The columns a statement answers as JSON: those that are in the tables it names, and in no other of them as something else. */
function jsonIn(sql: string): ReadonlySet<string> {
  let found = jsonOf.get(sql)
  if (!found) {
    const named = tables.filter((table) => new RegExp(`\\b${table}\\b`).test(sql))
    const plain = new Set(named.flatMap((table) => schema.others[table] as string[]))
    const json = new Set(
      named.flatMap((table) => schema.json[table] as string[]).filter((name) => !plain.has(name)),
    )
    for (const [, name] of sql.matchAll(/\barray_agg\([^()]*\) AS (\w+)/g)) json.add(name!)
    // A part of a column that is JSON.
    for (const [, name] of sql.matchAll(/->'\w+' AS (\w+)/g)) json.add(name!)
    // A list that a query of its own makes: (SELECT jsonb_agg(…) …) AS name.
    for (const { index } of sql.matchAll(/\(SELECT (?:jsonb_agg|array_agg)\(/g)) {
      let deep = 0
      let at = index
      do {
        if (sql[at] === "(") deep++
        else if (sql[at] === ")") deep--
      } while (++at < sql.length && deep > 0)
      const name = /^\s*AS "?(\w+)"?/.exec(sql.slice(at))?.[1]
      if (name) json.add(name)
    }
    // Under another name it is still what it was.
    for (const [, from, to] of sql.matchAll(/\b(\w+) AS "?(\w+)"?/g))
      if (json.has(from!)) json.add(to!)
    found = json
    jsonOf.set(sql, found)
  }
  return found
}

const trueOf = new Map<string, ReadonlySet<string>>()
/** The columns a statement answers as true or false, by the same rule. */
function trueIn(sql: string): ReadonlySet<string> {
  let found = trueOf.get(sql)
  if (!found) {
    const named = tables.filter((table) => new RegExp(`\\b${table}\\b`).test(sql))
    const plain = new Set(
      named.flatMap((table) => [
        ...(schema.others[table] as string[]),
        ...(schema.json[table] as string[]),
      ]),
    )
    // One worked out under a column's name is what the statement makes of it.
    for (const [, name] of sql.matchAll(/\)\s*(?:::\w+\s*)?AS "?(\w+)"?/g)) plain.add(name!)
    found = new Set(
      named
        .flatMap((table) => schema.booleans[table] as string[])
        .filter((name) => !plain.has(name)),
    )
    trueOf.set(sql, found)
  }
  return found
}

/** JSON, or one of Postgres's arrays of plain things: {1,2}. */
const read = (text: string): unknown =>
  /^\{([^":]*)\}$/.test(text) && text !== "{}"
    ? text
        .slice(1, -1)
        .split(",")
        .map((one) => (/^-?\d+$/.test(one) ? Number(one) : one))
    : JSON.parse(text)
interface Open {
  live: boolean
  committed: Array<() => void>
}
/** How many statements ran and rows were written: what a month of it would cost. */
export const spent = { statements: 0, read: 0, written: 0 }

export function sqliteDb(storage: DurableObjectStorage, room?: Room): Db {
  const current = new AsyncLocalStorage<Open>()
  // One transaction at a time, and nothing beside it: there is one connection.
  let last: Promise<unknown> = Promise.resolve()
  const alone = <T>(work: () => Promise<T>): Promise<T> => {
    const mine = last.then(work, work)
    last = mine.catch(() => {})
    return mine
  }
  const bound = (one: Param) =>
    one === undefined
      ? null
      : typeof one === "boolean"
        ? Number(one)
        : typeof one === "bigint"
          ? Number(one)
          : Array.isArray(one)
            ? JSON.stringify(one)
            : one
  type Row = Record<string, SqlStorageValue>
  const now = (whole: string, given: Param[]): Row[] => {
    const native = /^SELECT mcp_emit\(\?,(\?|NULL)\)$/.exec(whole.trim())
    if (native) {
      const { head } = one(
        "UPDATE mcp_native_position SET head=head+1 WHERE id=1 RETURNING head",
        [],
      ).rows[0]!
      one("INSERT INTO mcp_native_events(seq,name,occurred_at,data) VALUES(?,?,?,?)", [
        head as number,
        given[0]!,
        Date.now(),
        native[1] === "?" ? given[1]! : null,
      ])
      return []
    }
    const { first, rest } = parts(whole)
    let left = given
    const known: string[] = []
    const values: Param[] = []
    const ask = (sql: string, raw: boolean) => {
      const count = sql.split("?").length - 1
      const mine = left.slice(0, count)
      left = left.slice(count)
      return one(
        known.length === 0 ? sql : `WITH ${known.join(", ")} ${sql}`,
        [...values, ...mine],
        raw ? undefined : whole,
      )
    }
    for (const part of first) {
      const { rows, names } = ask(part.sql, true)
      // One that answers nothing is not asked for again.
      if (names.length === 0) continue
      known.push(
        `${part.name}(${names.join(",")}) AS (SELECT ${names.map((_, at) => `value->>${at}`).join(",")} FROM json_each(?))`,
      )
      values.push(JSON.stringify(rows.map((row) => names.map((name) => row[name]))))
    }
    return ask(rest, false).rows
  }
  /** One statement of SQLite's; its JSON is read by the tables that `of` names, or left as text. */
  const one = (sql: string, given: Param[], of?: string): { rows: Row[]; names: string[] } => {
    let params = given
    let text = dialect(sql)
    for (const [name, say] of Object.entries(spoken)) {
      const mark = `${name}(?)`
      for (let at = text.indexOf(mark); at >= 0; at = text.indexOf(mark)) {
        const which = text.slice(0, at).split("?").length - 1
        params = params.with(which, say(params[which]))
        text = `${text.slice(0, at)}?${text.slice(at + mark.length)}`
      }
    }
    // A sequence is a counter of this object's.
    text = text.replaceAll(/nextval\('(\w+)'\)/g, (_, name: string) =>
      String(
        storage.sql
          .exec(
            "INSERT INTO sequences(name,n) VALUES(?,1) ON CONFLICT(name) DO UPDATE SET n=n+1 RETURNING n",
            name,
          )
          .one().n,
      ),
    )
    const cursor = storage.sql.exec(text, ...(params.map(bound) as never[]))
    const json: ReadonlySet<string> = of === undefined ? new Set() : jsonIn(of)
    const truth: ReadonlySet<string> = of === undefined ? new Set() : trueIn(of)
    const rows = cursor.toArray().map((row) => {
      for (const [name, one] of Object.entries(row))
        if (one instanceof ArrayBuffer) (row as Record<string, unknown>)[name] = Buffer.from(one)
        else if (typeof one === "string" && json.has(name))
          (row as Record<string, unknown>)[name] = read(one)
        else if ((one === 0 || one === 1) && truth.has(name))
          (row as Record<string, unknown>)[name] = one === 1
      return row
    })
    spent.statements++
    spent.read += cursor.rowsRead
    spent.written += cursor.rowsWritten
    return { rows, names: cursor.columnNames }
  }
  const said = (sql: string, params: Param[]) => {
    try {
      return now(sql, params)
    } catch (error) {
      console.log(`SQL: ${error} in ${sql.replaceAll(/\s+/g, " ").slice(0, 300)}`)
      throw error
    }
  }
  /** One statement by itself: undone where it takes more room than there is. A transaction is looked at whole. */
  const single = (sql: string, params: Param[]): Row[] => {
    if (!room || /^\s*SELECT\b/i.test(sql)) return said(sql, params)
    return storage.transactionSync(() => {
      const before = storage.sql.databaseSize
      const rows = said(sql, params)
      fits(room, before, storage.sql.databaseSize)
      return rows
    })
  }
  const query = async (sql: string, params: Param[]) =>
    current.getStore()?.live ? said(sql, params) : alone(async () => single(sql, params))
  const db: Db = {
    get: async <T>(sql: string, ...params: Param[]) =>
      (await query(sql, params))[0] as T | undefined,
    all: async <T>(sql: string, ...params: Param[]) => (await query(sql, params)) as T[],
    run: async (sql, ...params) => {
      // A row back for each one changed: the only count that is this statement's alone.
      // Of the last part, where there are several: the count Postgres gives too.
      const counted =
        /^\s*(INSERT|UPDATE|DELETE|WITH)\b/i.test(sql) && !/\bRETURNING\b/i.test(parts(sql).rest)
          ? `${sql} RETURNING 1 AS n`
          : sql
      return { changes: (await query(counted, params)).length }
    },
    exec: async (sql) => {
      // A check added to a table that is there, as a test does to make a write fail: a trigger here.
      const check = /^ALTER TABLE (\w+) ADD CONSTRAINT (\w+) CHECK \((\w+)([^)]*)\)$/.exec(sql)
      storage.sql.exec(
        check
          ? `CREATE TRIGGER ${check[2]} BEFORE INSERT ON ${check[1]} WHEN NOT (NEW.${check[3]}${check[4]}) BEGIN SELECT RAISE(ABORT, '${check[2]}'); END`
          : dialect(sql),
      )
    },
    tx: (fn) => {
      if (current.getStore()?.live) return fn()
      return alone(async () => {
        const open: Open = { live: true, committed: [] }
        try {
          return await storage.transaction(() =>
            current.run(open, async () => {
              const before = storage.sql.databaseSize
              const answer = await fn()
              storage.sql.exec("DELETE FROM said")
              if (room) fits(room, before, storage.sql.databaseSize)
              return answer
            }),
          )
        } finally {
          open.live = false
        }
      }).then((answer) => answer)
    },
    afterCommit: (fn) => {
      const open = current.getStore()
      if (open?.live) open.committed.push(fn)
      else fn()
    },
    close: async () => {},
  }
  // What waits for the commit is told after it, and not when it was undone.
  const tx = db.tx
  db.tx = async <T>(fn: () => Promise<T>) => {
    if (current.getStore()?.live) return fn()
    let open: Open | undefined
    const answer = await tx(() => {
      open = current.getStore()
      return fn()
    })
    for (const after of open?.committed ?? []) after()
    return answer
  }
  return db
}

/** throne's triggers that its tasks need, as SQLite says them: an ask on a task is a change of the plan. */
const triggers = ["agent_asks", "chat_asks"].flatMap((table) =>
  ["INSERT", "UPDATE OF state,task_id,question", "DELETE"].map(
    (what, at) =>
      `CREATE TRIGGER ${table}_plan_${at} AFTER ${what} ON ${table} WHEN ${[at === 2 ? "" : "NEW.task_id IS NOT NULL", at === 0 ? "" : "OLD.task_id IS NOT NULL"].filter(Boolean).join(" OR ")} BEGIN UPDATE plan_version SET revision=revision+1; END`,
  ),
)

/** An event of throne's own for each change of a run's status (schema.ts, mcp_job_status). */
const native = ["INSERT", "UPDATE OF status"].map(
  (what, at) =>
    `CREATE TRIGGER mcp_job_status_${at} AFTER ${what} ON job_runs${at === 0 ? "" : " WHEN NEW.status IS NOT OLD.status"} BEGIN UPDATE mcp_native_position SET head=head+1 WHERE id=1; INSERT INTO mcp_native_events(seq,name,occurred_at,data) SELECT head,'lasso.job.run_status',CAST(unixepoch('subsec')*1000 AS INTEGER),json_object('jobId',NEW.job_id,'runId',NEW.id,'status',NEW.status) FROM mcp_native_position WHERE id=1; END`,
)

/** A row of a table as JSON, as Postgres's to_jsonb has it, less `without`. */
const rowJson = (table: keyof typeof schema.json, without: ReadonlyArray<string>): string => {
  const json = new Set<string>(schema.json[table])
  const booleans = new Set<string>(schema.booleans[table])
  // Put together piece by piece: a Durable Object's json_object takes sixteen names at most.
  const pieces = [...json, ...booleans, ...(schema.others[table] as string[])]
    .filter((name) => !without.includes(name))
    .map((name) => {
      const value = `NEW."${name}"`
      const said = json.has(name)
        ? `COALESCE(json(${value}),'null')`
        : booleans.has(name)
          ? `CASE ${value} WHEN 1 THEN 'true' WHEN 0 THEN 'false' ELSE 'null' END`
          : `json_quote(${value})`
      return `'"${name}":'||${said}`
    })
  // In groups: a hundred steps deep is as far as it reads.
  const groups: string[] = []
  for (let at = 0; at < pieces.length; at += 8)
    groups.push(`(${pieces.slice(at, at + 8).join("||','||")})`)
  return groups.join("||','||")
}
/** Every change of an ask's state or text (schema.ts, ask_event). */
const askEvents = (["agent_asks", "chat_asks"] as const).flatMap((table) => {
  const columns = new Set<string>([
    ...schema.json[table],
    ...schema.booleans[table],
    ...schema.others[table],
  ])
  const text = [
    "question",
    "why",
    "options",
    "allow_other",
    "answer",
    "category",
    "deadline_at",
    "deadline_ms",
    "task_id",
  ].filter((name) => columns.has(name))
  const bot =
    table === "chat_asks"
      ? `||',"bot_name":'||json_quote((SELECT name FROM chat_bots WHERE id=NEW.bot_id))`
      : ""
  const put = (kind: string) =>
    `BEGIN INSERT INTO ask_events(source,kind,settled_by,ask) VALUES('${table === "agent_asks" ? "agent" : "bot"}',${kind},NULLIF((SELECT value FROM said WHERE name='ask_by'),''),'{'||${rowJson(table, ["permission", "permission_request_id"])}${bot}||'}'); END`
  return [
    `CREATE TRIGGER ${table}_event_0 AFTER INSERT ON ${table} ${put("'raised'")}`,
    `CREATE TRIGGER ${table}_event_1 AFTER UPDATE ON ${table} WHEN ${["state", ...text].map((name) => `NEW.${name} IS NOT OLD.${name}`).join(" OR ")} ${put("CASE WHEN NEW.state IS OLD.state THEN 'revised' WHEN NEW.state='open' THEN 'reopened' WHEN NEW.state='dropped' THEN 'dismissed' ELSE NEW.state END")}`,
  ]
})

/** A connected app that was changed, made again or signed out of is not the one somebody agreed to. */
const generation =
  "INSERT INTO sequences(name,n) VALUES('mcp_source_generation',1) ON CONFLICT(name) DO UPDATE SET n=n+1; UPDATE gateway_servers SET event_generation=(SELECT n FROM sequences WHERE name='mcp_source_generation') WHERE"
const sources = [
  `CREATE TRIGGER change_event_source AFTER UPDATE OF config ON gateway_servers WHEN NEW.config IS NOT OLD.config BEGIN ${generation} id=NEW.id; END`,
  `CREATE TRIGGER disconnect_event_source AFTER DELETE ON secrets WHEN OLD.name LIKE 'gateway:%:credential:%' BEGIN ${generation} id=substr(OLD.name,9,instr(substr(OLD.name,9),':')-1); END`,
]

/** What is said for the length of one transaction. */
const said = ["CREATE TABLE said (name TEXT PRIMARY KEY, value TEXT NOT NULL)"]

/** Where each run of a job is, and when it goes on (jobs/flows.ts): what DBOS keeps on a machine. */
const flows = [
  `CREATE TABLE job_flows (
  "run" TEXT PRIMARY KEY,
  "input" TEXT NOT NULL,
  "stage" TEXT NOT NULL,
  "wake_at" INTEGER,
  "woken" INTEGER NOT NULL DEFAULT 0,
  "tries" INTEGER NOT NULL DEFAULT 0,
  "held_for" TEXT,
  "held_since" INTEGER
)`,
  // Each time that a run was held at a limit (limits.ts), until it is over.
  `CREATE TABLE job_holds (
  "run" TEXT NOT NULL,
  "since" INTEGER NOT NULL,
  "until" INTEGER,
  PRIMARY KEY ("run","since")
)`,
]

/** The log's words, kept beside it: what Postgres does with a column of its own. */
const words = [
  `CREATE VIRTUAL TABLE log_words USING fts5(title,from_who,to_who,body,content='log_entries',content_rowid='id',tokenize='porter unicode61')`,
  ...(
    [
      ["insert", "INSERT", ["NEW"]],
      ["delete", "DELETE", ["OLD"]],
      ["update", "UPDATE OF title,from_who,to_who,body", ["OLD", "NEW"]],
    ] as const
  ).map(
    ([name, what, sides]) =>
      `CREATE TRIGGER log_words_${name} AFTER ${what} ON log_entries BEGIN ${sides
        .map((side) =>
          side === "OLD"
            ? "INSERT INTO log_words(log_words,rowid,title,from_who,to_who,body) VALUES('delete',OLD.id,OLD.title,OLD.from_who,OLD.to_who,OLD.body);"
            : "INSERT INTO log_words(rowid,title,from_who,to_who,body) VALUES(NEW.id,NEW.title,NEW.from_who,NEW.to_who,NEW.body);",
        )
        .join(" ")} END`,
  ),
]

/** What this database says of itself, beside throne's own tables. */
const about = ["CREATE TABLE about (name TEXT PRIMARY KEY, value TEXT NOT NULL)"]

/** All of it, in the order it is made. */
export const everything = [
  ...about,
  ...schema.statements,
  ...said,
  ...flows,
  ...agentTables,
  ...fileTables,
  ...triggers,
  ...native,
  ...askEvents,
  ...sources,
  ...words,
]

/** What this program's schema is, so that a database that has it is not looked through again. */
const version = createHash("sha256").update(everything.join(";")).digest("hex").slice(0, 32)
const versionOf = (storage: DurableObjectStorage): string | undefined =>
  storage.sql.exec<{ value: string }>("SELECT value FROM about WHERE name='schema'").toArray()[0]
    ?.value
const keepVersion = (storage: DurableObjectStorage) =>
  storage.sql.exec(
    "INSERT INTO about(name,value) VALUES('schema',?) ON CONFLICT(name) DO UPDATE SET value=excluded.value",
    version,
  )

/**
 * The database that is there, brought up to this program's schema, or an empty one where there is
 * none. One that is not understood, or cannot be brought up to date, is left as it is and the
 * machine does not start: it is never emptied, and never used by a program that expects another.
 */
export async function opened(storage: DurableObjectStorage, room?: Room): Promise<Db> {
  const tables = new Set(
    storage.sql
      .exec<{ name: string }>(
        "SELECT name FROM sqlite_master WHERE type='table' AND name NOT GLOB 'sqlite_*' AND name NOT GLOB '_cf_*'",
      )
      .toArray()
      .map((one) => one.name),
  )
  if (tables.size === 0) return fresh(storage, room)
  if (!tables.has("about")) throw new Error("this machine's database is not one of throne's")
  if (versionOf(storage) !== version) grow(storage)
  return sqliteDb(storage, room)
}

const seed = (storage: DurableObjectStorage, tables?: ReadonlySet<string>) => {
  for (const { table, row } of schema.seeds as Array<{
    table: string
    row: Record<string, unknown>
  }>)
    if (!tables || tables.has(table))
      storage.sql.exec(
        `INSERT INTO "${table}"(${Object.keys(row).map((name) => `"${name}"`)}) VALUES(${Object.keys(row).map(() => "?")})`,
        ...Object.values(row).map(
          (one) => (typeof one === "object" && one !== null ? JSON.stringify(one) : one) as never,
        ),
      )
}

/**
 * Adds the tables, columns and indexes that throne's schema has and this database hasn't, and puts
 * its triggers and indexes in the place of those that differ, all or none. It takes no row or column
 * away: a column that can't be added to rows that exist is an error, and the database stays as it
 * was. A migration that changes rows needs its own step here, by the version before it.
 */
export function grow(storage: DurableObjectStorage): void {
  storage.transactionSync(() => {
    const has = new Map(
      storage.sql
        .exec<{ name: string; sql: string | null }>("SELECT name, sql FROM sqlite_master")
        .toArray()
        .map((one) => [one.name, one.sql]),
    )
    const made = new Set<string>()
    for (const statement of everything) {
      const [, kind, name] =
        /^CREATE (?:UNIQUE |VIRTUAL )?(TABLE|INDEX|TRIGGER) "?(\w+)"?/.exec(statement) ?? []
      if (!kind || !name) throw new Error(`not understood: ${statement.slice(0, 80)}`)
      if (!has.has(name)) {
        storage.sql.exec(statement)
        if (kind === "TABLE") made.add(name)
        continue
      }
      if (kind !== "TABLE") {
        if (has.get(name) === statement) continue
        storage.sql.exec(`DROP ${kind} "${name}"`)
        storage.sql.exec(statement)
        continue
      }
      if (statement.startsWith("CREATE VIRTUAL")) continue
      const columns = new Set(
        storage.sql
          // The generated ones too, which table_info leaves out.
          .exec<{ name: string }>(`SELECT name FROM pragma_table_xinfo('${name}')`)
          .toArray()
          .map((one) => one.name),
      )
      for (const [, line, column] of statement.matchAll(/^ {2}("(\w+)" .*?),?$/gm)) {
        if (columns.has(column!)) continue
        if (/ NOT NULL(?!.* DEFAULT )| PRIMARY KEY| STORED/.test(line!))
          throw new Error(`${name}.${column} can't be added to a database that has rows`)
        storage.sql.exec(`ALTER TABLE "${name}" ADD COLUMN ${line}`)
      }
    }
    seed(storage, made)
    keepVersion(storage)
  })
}

/** An empty database with throne's whole schema: whatever is there goes. */
export async function fresh(storage: DurableObjectStorage, room?: Room): Promise<Db> {
  await storage.deleteAll()
  storage.transactionSync(() => {
    storage.sql.exec("PRAGMA defer_foreign_keys=ON")
    for (const statement of everything) storage.sql.exec(statement)
    // What throne's migrations put in: the counters that start at one row, the Personal area.
    seed(storage)
    keepVersion(storage)
  })
  return sqliteDb(storage, room)
}
