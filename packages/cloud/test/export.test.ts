// What a person takes away of their machine: whatever is in any of its tables, and nothing that
// opens anything. Every column of every table is filled here, so that none is out of sight.
import { Database } from "bun:sqlite"
import { expect, test } from "bun:test"
import { randomBytes } from "node:crypto"
import { Sealer } from "../../server/src/sealer.ts"
import { everything } from "../src/db/sqlite.ts"
import { everythingOf } from "../src/export.ts"

/**
 * The tables somebody has looked at. A new one fails here until its columns were: whether any holds
 * what opens something, and whether export.ts withholds it for what it is. Then it is named here.
 */
const looked = new Set(
  `about agent_asks agent_messages agent_replies alert_channels alert_deliveries ask_events
  bot_alert_state bot_claude_updates bot_people bots browsers cf_accounts chat_asks chat_attachments
  chat_bot_events chat_bot_tokens chat_bots chat_channel_seen chat_devices chat_event_tokens
  chat_events chat_grants chat_jobs chat_locks chat_messages chat_notifications chat_people
  chat_push_subscriptions chat_schema_migrations chat_settings chat_threads cloud_agents cloud_bots
  cloud_callers cloud_calls cloud_channels cloud_talk_asks cloud_talks
  cloud_file_parts cloud_files cloud_given cloud_inputs cloud_jobs cloud_lines cloud_runs cloud_sessions
  doc_clients doc_snapshots doc_updates docs gateway_custom gateway_grants gateway_servers
  gateway_settings job_alert_fired job_alert_rules job_bot_moves job_events job_flows job_holds
  job_hook_deliveries job_run_logs job_run_mail job_run_steps job_runs job_services job_touches
  job_triggers job_versions jobs kv leases library_pages log_entries mcp_event_items
  mcp_event_policy mcp_event_receipts mcp_event_subscriptions mcp_native_events mcp_native_position
  omp_projects page_deletes page_event_notices page_event_sequence page_events page_owners
  page_state page_state_revisions parked pipeline_clocks pipelines plan_areas plan_briefs
  plan_milestones plan_projects plan_reminder_runs plan_rhythm_hits plan_rhythms plan_task_after
  plan_task_events plan_tasks plan_updates plan_version push_deliveries push_routes push_seen
  push_sources said schema_migrations scheduled_commands secret_callers secret_reads secrets
  sequences share_failures share_hosts share_people share_redirects share_requests shares`.split(
    /\s+/,
  ),
)
/** What sounds like it opens something and is a name, or says which thing is meant. */
const names = new Set(
  `chat_settings.key kv.key page_state.key page_state_revisions.key page_deletes.key
  agent_asks.dedupe_key agent_asks.group_key chat_asks.dedupe_key push_deliveries.gather_key`.split(
    /\s+/,
  ),
)
const sounds = /secret|token|key|hash|nonce|passw|auth|cred|seal|sign|p256|cookie|verif/i

const sealer = new Sealer(() => key)
const key = randomBytes(32)
const machine = () => {
  const db = new Database(":memory:")
  for (const one of everything.filter((said) => said.startsWith("CREATE TABLE"))) db.run(one)
  db.run("PRAGMA ignore_check_constraints=ON")
  const storage = {
    sql: {
      exec: (sql: string, ...given: never[]) => {
        const rows = (db.query(sql).all(...given) as Record<string, unknown>[]).map((row) =>
          Object.fromEntries(
            Object.entries(row).map(([name, value]) => [
              name,
              value instanceof Uint8Array ? Uint8Array.from(value).buffer : value,
            ]),
          ),
        )
        return { toArray: () => rows, [Symbol.iterator]: () => rows[Symbol.iterator]() }
      },
    },
  }
  const tables = (
    db.query("SELECT name FROM sqlite_master WHERE type='table'").all() as { name: string }[]
  )
    .map(({ name }) => name)
    .filter((name) => !name.startsWith("sqlite_"))
  /** A row with this in every column that can hold it. */
  const fill = (table: string, text: (column: string) => string): void => {
    const columns = db.query(`PRAGMA table_info("${table}")`).all() as {
      name: string
      type: string
    }[]
    db.query(
      `INSERT INTO "${table}" (${columns.map(({ name }) => `"${name}"`).join()}) VALUES (${columns.map(() => "?").join()})`,
    ).run(
      ...columns.map(({ name, type }, at) =>
        type === "TEXT"
          ? // Other columns are made of this one's fields.
            table.startsWith("plan_") && name === "data"
            ? JSON.stringify({ said: text(name) })
            : text(name)
          : type === "BLOB"
            ? Buffer.from(text(name))
            : 1000 + at + ++n,
      ),
    )
  }
  let n = 0
  const out = async () => {
    const all: Record<string, any>[] = []
    for await (const one of everythingOf(
      storage as never,
      { list: async () => [], read: async () => undefined as never },
      (sealed) => sealer.open(sealed),
    ))
      all.push(one)
    return all
  }
  return { db, tables, fill, out }
}
const texts = (all: ReadonlyArray<Record<string, any>>) =>
  all
    .map((one) =>
      JSON.stringify(one, (_, value) =>
        typeof value?.base64 === "string" ? Buffer.from(value.base64, "base64").toString() : value,
      ),
    )
    .join("\n")

test("every table was looked at", () => {
  expect(machine().tables.filter((one) => !looked.has(one))).toEqual([])
})

test("whatever sounds like it opens something is withheld in every table, and the rest is there", async () => {
  const { tables, fill, out } = machine()
  for (const table of tables) fill(table, (column) => `it-is-${table}-${column}`)
  const rows = await out()
  for (const table of tables) {
    if (/^(said|sequences)$/.test(table)) continue
    const row = rows.find((one) => one.table === table)?.row as Record<string, unknown>
    expect({ table, there: row !== undefined }).toEqual({ table, there: true })
    for (const [column, value] of Object.entries(row)) {
      const at = `${table}.${column}`
      if (typeof value !== "string") continue
      if (sounds.test(column) && !names.has(at))
        expect({ at, value }).toEqual({ at, value: "(not in this file)" })
      else if (value !== "(not in this file)")
        expect({ at, value }).toEqual({
          at,
          value: expect.stringContaining(`it-is-${table}-${column}`),
        })
    }
  }
  const at = (table: string) => rows.find((one) => one.table === table)!.row
  expect(at("secrets").value).toBe("(not in this file)")
  // Whoever has this address may write to the person's browser.
  expect(at("chat_push_subscriptions").endpoint).toBe("(not in this file)")
  expect(at("agent_asks").question).toBe("it-is-agent_asks-question")
})

test("nothing that is sealed comes out of any table, nor the value of it, however it is written there", async () => {
  const { db, tables, fill, out } = machine()
  const keep = (name: string, value: string) =>
    db.query("INSERT INTO secrets(name,value) VALUES(?,?)").run(name, value)
  const quoted = 'say "tide" \\ 7'
  keep("agent-secret:ONE", `kept:${sealer.seal(`sealed:${sealer.seal("value-of-one")}`)}`)
  keep("agent-secret:PIN", `sealed:${sealer.seal("47114711")}`)
  keep("agent-secret:QUOTED", `kept:${sealer.seal(quoted)}`)
  keep("push:a", `kept:${sealer.seal(sealer.seal("hook-of-push"))}`)
  keep("gateway:a:header", `kept:${sealer.seal(JSON.stringify({ "X-Tide": "header-of-a" }))}`)
  keep("gateway:b:bearer", `kept:${sealer.seal("Bearer bearer-of-b")}`)
  keep(
    "gateway:c:credential:owner",
    `kept:${sealer.seal(JSON.stringify({ tokens: { access_token: "access-of-c", refresh_token: "refresh-of-c", token_type: "Bearer" }, issuer: "https://c.example" }))}`,
  )
  keep(
    "oauth-pending:state-of-sign-in",
    JSON.stringify({
      id: "github",
      issuer: "https://door.example",
      codeVerifier: `kept:${sealer.seal("verifier-of-d")}`,
    }),
  )
  const opens = [
    "value-of-one",
    "47114711",
    "hook-of-push",
    "header-of-a",
    "bearer-of-b",
    "access-of-c",
    "refresh-of-c",
    "verifier-of-d",
    "state-of-sign-in",
    quoted,
    JSON.stringify(quoted).slice(1, -1),
  ]
  const strange = sealer.seal("nobody knows this")
  const said = [
    `${opens.join(" ")} ${strange} kept:${strange} at github, https://c.example`,
    JSON.stringify({
      input: { apiKey: "field-of-json", text: `with ${quoted} in it` },
      headers: [{ Authorization: "nested-of-json", tokens: 7 }],
      said: strange,
      also: JSON.stringify({ client_secret: "field-of-json", place: "harbour" }),
    }),
  ]
  for (const table of tables)
    if (table !== "secrets") for (const one of said) fill(table, () => one)
  const all = await out()
  const text = texts(all)
  for (const one of [...opens, strange.slice(3)])
    expect([one, text.includes(one)]).toEqual([one, false])
  // A file is the person's own, and is not read for what its fields are called.
  const rows = texts(all.filter((one) => !JSON.stringify(one).includes('{"base64":')))
  for (const one of ["field-of-json", "nested-of-json"])
    expect([one, rows.split("\n").filter((row) => row.includes(one))]).toEqual([one, []])
  expect(text).not.toMatch(/\b(kept|sealed|v1):[\w+/]/)
  // Only that: what stands beside it is all there.
  for (const one of ["at github, https://c.example", "harbour", '\\"tokens\\":7', "⟨secret ONE⟩"])
    expect([one, text.includes(one)]).toEqual([one, true])
  // A sign-in under way is nothing yet, and only its own state would tell of it.
  expect(text).not.toContain("oauth-pending")
})
