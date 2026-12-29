// A database from a throne that kept tasks: its rows stay, and nothing trips over them.
import { afterEach, expect, test } from "bun:test"
import { AskRequest, decodeExplained } from "../../chat/protocol/src/index.ts"
import { Store } from "@throne/chat-server"
import type { Db } from "@throne/chat-server/pg"
import { harness } from "../../chat/server/test/helpers.ts"
import { newAskOf } from "../src/agent-asks-http.ts"
import { AgentAsks } from "../src/agent-asks.ts"
import type { ClaudeUpdates } from "../src/claude-updates.ts"
import { startDurable } from "../src/durable.ts"
import { inboxEntry } from "../src/inbox-tools.ts"
import { migrateAll, memoryStore } from "../src/store.ts"

const dbs: Db[] = []
afterEach(async () => {
  for (const db of dbs.splice(0)) await db.close()
})

const kept = (db: Db) =>
  db.all("SELECT id, data, series FROM plan_tasks UNION ALL SELECT id, data, '' FROM plan_areas")

test("asks linked to tasks are read, asked again and settled, and every task is kept", async () => {
  const db = await memoryStore()
  dbs.push(db)
  await db.run(
    `INSERT INTO plan_tasks (id, data, series) VALUES ('k1', '{"title":"Ship","status":"todo"}', 'k1')`,
  )
  const asks = new AgentAsks(db, {})
  const chat = new Store(db, { dataDir: "." })
  const person = await chat.addPerson("Ann")
  const bot = await chat.addBot("clem")
  await chat.grant(person.id, bot.name, true)
  const from = { address: "t7", title: "Builder" }
  const first = await asks.create(from, { question: "Ready?", dedupe_key: "a" })
  const second = await chat.ask(bot.id, { question: "Ship?", dedupe_key: "b" })
  await db.run("UPDATE agent_asks SET task_id = 'k1'")
  await db.run("UPDATE chat_asks SET task_id = 'k1'")
  const before = await kept(db)

  // The next start finds nothing to migrate.
  await migrateAll(db)
  expect(await kept(db)).toEqual(before)

  // A client from then still names a task, even one that was never there.
  const again = await asks.create(
    from,
    newAskOf({ question: "Ready?", dedupe_key: "a", task: "gone" }),
  )
  expect(again).toMatchObject({ created: false, ask: { id: first.ask.id } })
  expect((await asks.create(from, newAskOf({ question: "And now?", task: 7 }))).created).toBe(true)
  const old = decodeExplained(AskRequest, { question: "Ship it?", dedupe_key: "b", task: "gone" })
  if (!old.ok) throw new Error(old.reason)
  expect(await chat.ask(bot.id, old.value)).toMatchObject({
    ask_id: second.ask_id,
    state: "updated",
  })

  // Nothing shown of an ask says it.
  const shown = [
    again.ask,
    inboxEntry({ kind: "ask", ask: again.ask } as never),
    await chat.getAsk(person.id, second.ask_id),
  ]
  expect(JSON.stringify(shown)).not.toMatch(/task|k1/)
  await asks.drop(first.ask.id)
  await chat.askWithdraw(bot.id, { ask_id: second.ask_id })
  expect(
    await db.all(
      "SELECT state, task_id FROM agent_asks WHERE id = ? UNION ALL SELECT state, task_id FROM chat_asks",
      first.ask.id,
    ),
  ).toEqual([
    { state: "dropped", task_id: "k1" },
    { state: "withdrawn", task_id: "k1" },
  ])
  expect(await kept(db)).toEqual(before)
})

test("the schedules that sent briefs are taken out as throne starts", async () => {
  const h = await harness()
  // As a throne with them left its database: in a process of its own, since DBOS is one a process.
  const seed = Bun.spawn(
    [
      process.execPath,
      "-e",
      `import { withPassword } from "@throne/chat-server/pg"
       import { Effect, ManagedRuntime, Schema } from "effect"
       import * as Durable from "effect-dbos"
       import { FORMER_NAME } from "@throne/protocol"
       const briefs = Durable.schedule("plan-briefs", { context: Schema.Boolean, success: Schema.Void, execute: () => Effect.void })
       const runtime = ManagedRuntime.make(Durable.layer({ name: FORMER_NAME, applicationVersion: "1", systemDatabaseUrl: withPassword(process.env.URL) }, [briefs]))
       for (const [name, context] of [["weekdays", false], ["friday", true]])
         await runtime.runPromise(briefs.apply(name, { cron: "0 8 1 1 *", cronTimezone: "UTC", context, automaticBackfill: false }))
       await runtime.dispose()
       process.exit(0)`,
    ],
    { cwd: import.meta.dir, env: { ...process.env, URL: h.address }, stderr: "inherit" },
  )
  expect(await seed.exited).toBe(0)
  const schedules = async () =>
    (
      await h.store.db.all<{ schedule_name: string }>(
        "SELECT schedule_name FROM dbos.workflow_schedules ORDER BY schedule_name",
      )
    ).map((one) => one.schedule_name)
  expect(await schedules()).toEqual(["friday", "weekdays"])
  const work = await startDurable({
    url: h.address,
    updates: { passAt: async () => false } as unknown as ClaudeUpdates,
    runner: {} as never,
    log: () => {},
  })
  try {
    expect(await schedules()).toEqual([])
    await work.schedule("04:00", "UTC")
    expect(await schedules()).toEqual(["daily"])
  } finally {
    await work.close()
    await h.close()
  }
}, 60_000)
