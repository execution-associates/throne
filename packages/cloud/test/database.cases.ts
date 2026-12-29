// What the cloud's database is of itself, beside throne's own store tests: run by run.ts.
import { expect, test } from "bun:test"
import type { Db } from "@throne/chat-server/pg"
import { opened } from "../src/db/sqlite.ts"
import { memoryStore, storageHere } from "./store.ts"

const names = (kind: string) =>
  storageHere()
    .sql.exec<{ name: string; sql: string }>(
      "SELECT name, sql FROM sqlite_master WHERE type=? ORDER BY name",
      kind,
    )
    .toArray()
const doc = (db: Db) =>
  db.run("INSERT INTO kv(key,value) VALUES('kept','yes') ON CONFLICT(key) DO NOTHING")
const kept = (db: Db) => db.get<{ value: string }>("SELECT value FROM kv WHERE key='kept'")
const older = () => storageHere().sql.exec("UPDATE about SET value='older' WHERE name='schema'")

test("a database from before is brought up to date and keeps its rows", async () => {
  const db = await memoryStore()
  await doc(db)
  const { sql } = storageHere()
  const whole = { table: names("table"), index: names("index"), trigger: names("trigger") }
  // As an earlier release would have left it: a table, an index and a rule less, and one that differs.
  sql.exec("DROP TABLE secret_callers")
  sql.exec("DROP INDEX job_runs_retry")
  sql.exec("DROP TRIGGER mcp_job_status_0")
  sql.exec("DROP TRIGGER disconnect_event_source")
  sql.exec(
    "CREATE TRIGGER disconnect_event_source AFTER DELETE ON secrets BEGIN DELETE FROM gateway_servers; END",
  )
  older()
  const again = await opened(storageHere())
  expect((await kept(again))?.value).toBe("yes")
  const by = (all: ReadonlyArray<{ name: string }>) =>
    all.toSorted((a, b) => a.name.localeCompare(b.name))
  expect(by(names("table"))).toEqual(by(whole.table))
  expect(by(names("index"))).toEqual(by(whole.index))
  expect(by(names("trigger"))).toEqual(by(whole.trigger))
})

test("a database that can't be brought up to date is refused, whole and as it was", async () => {
  const db = await memoryStore()
  await doc(db)
  const { sql } = storageHere()
  sql.exec("DROP INDEX job_runs_retry")
  sql.exec("ALTER TABLE kv RENAME COLUMN value TO other")
  older()
  const before = names("table")
  await expect(opened(storageHere())).rejects.toThrow("can't be added")
  expect(names("table")).toEqual(before)
  expect(names("index").map((one) => one.name)).not.toContain("job_runs_retry")
  expect(sql.exec("SELECT other FROM kv WHERE key='kept'").one().other).toBe("yes")
})

test("a database that is not understood is refused, and nothing of it goes", async () => {
  const storage = storageHere()
  await storage.deleteAll()
  storage.sql.exec("CREATE TABLE notes (text TEXT)")
  storage.sql.exec("INSERT INTO notes VALUES('mine')")
  await expect(opened(storage)).rejects.toThrow("not one of throne's")
  expect(storage.sql.exec("SELECT text FROM notes").one().text).toBe("mine")
})

test("words are found with their signs, whatever the case and however long", async () => {
  const db = await memoryStore()
  await db.run("INSERT INTO kv(key,value) VALUES('a','webhook:trg_AB12 is 50% done')")
  const found = async (words: string) =>
    (
      await db.all(
        "SELECT key FROM kv WHERE value ILIKE ?",
        `%${words.replace(/[\\%_]/g, "\\$&")}%`,
      )
    ).length
  expect(await found("TRG_ab12")).toBe(1)
  expect(await found("50%")).toBe(1)
  expect(await found("trgxab12")).toBe(0)
  expect(await found("x".repeat(400))).toBe(0)
})
