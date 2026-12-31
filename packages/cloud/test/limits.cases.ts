// What the machine's own limits come to in its database (src/db/room.ts, src/jobs/flows.ts), with
// writes and guards that a whole machine can't be made to have at will: run by run.ts.
import { expect, test } from "bun:test"
import { opened } from "../src/db/sqlite.ts"
import { beyond, writing } from "../src/db/room.ts"
import { Flows } from "../src/jobs/flows.ts"
import type { Refusal } from "../src/limits.ts"
import { speakAs } from "../src/agents/who.ts"
import { memoryStore, storageHere } from "./store.ts"

const size = () => storageHere().sql.databaseSize
/** A database that is full to the byte, and how often it said so. */
const fullOne = async () => {
  await memoryStore()
  let told = 0
  const room = { most: size(), full: () => (told++, "no room") }
  return { db: await opened(storageHere(), room), room, told: () => told }
}
const big = "x".repeat(200_000)
const put = "INSERT INTO kv(key,value) VALUES(?,?)"

test("a full database takes nothing large, by itself or in a transaction, and is as it was", async () => {
  const { db, told } = await fullOne()
  const before = size()
  await expect(db.run(put, "a", big)).rejects.toThrow("no room")
  await expect(
    db.tx(async () => {
      for (let n = 0; n < 40; n++) await db.run(put, `n${n}`, big.slice(0, 4000))
    }),
  ).rejects.toThrow("no room")
  expect(size()).toBe(before)
  expect(await db.all("SELECT key FROM kv")).toEqual([])
  expect(told()).toBe(2)
})

test("what a person needs to get out goes on when it is full, and so does what was done already", async () => {
  const { db, room } = await fullOne()
  await writing("kept", () => db.run(put, "answer", big.repeat(20)))
  expect(size()).toBeGreaterThan(room.most + beyond(room.most))
  // Now far beyond: a word, a switch and a deletion, and nothing large from anyone.
  await speakAs({ by: "person" }, () => db.run(put, "word", "yes"))
  await db.run("UPDATE kv SET value='off' WHERE key='word'")
  for (const who of ["own", "person", "plain"] as const)
    await expect(writing(who, () => db.run(put, who, big.repeat(20)))).rejects.toThrow("no room")
  await db.run("UPDATE kv SET value=? WHERE key='answer'", big)
  await db.run("DELETE FROM kv WHERE key='answer'")
  await db.run(put, "again", "yes")
})

test("little by little nobody goes far beyond either", async () => {
  const { db, room } = await fullOne()
  let n = 0
  const fill = async (who: "plain" | "person") => {
    for (;;) await writing(who, () => db.run(put, `w${n++}`, big.slice(0, 20_000)))
  }
  await expect(fill("plain")).rejects.toThrow("no room")
  expect(size()).toBeLessThanOrEqual(room.most + 2 * beyond(room.most))
  await expect(fill("person")).rejects.toThrow("no room")
  expect(size()).toBeLessThanOrEqual(2 * room.most + 2 * beyond(room.most))
})

/** Runs that go on as the test says, over a database of their own. */
const flowing = async (atOnce: number) => {
  const db = await memoryStore()
  const under = new Set<Promise<unknown>>()
  const parts = new Map<string, (end: { kind: "done" }) => void>()
  const asked = { may: 0, compute: 0 }
  const says: { no: Refusal | null } = { no: null }
  const flows = new Flows({
    db,
    atOnce,
    noPlace: () => {},
    work: {
      begin: async () => ({ name: "job" }),
      part: (run) => new Promise((end) => void parts.set(run, end)),
      end: async () => ({ parent: null }),
      prepareRetry: async () => ({ kind: "none" }),
      dropRetry: async () => {},
    },
    may: async () => (asked.may++, says.no),
    mayBegin: async () => says.no,
    mayCompute: async () => (asked.compute++, says.no),
    mayBox: async () => says.no,
    hold: (work) => {
      const one = work.finally(() => under.delete(one))
      under.add(one)
    },
    changed: async () => {},
    log: () => {},
  })
  /** Until nothing goes on but the parts. */
  const settle = () => new Promise((done) => setTimeout(done, 60))
  const input = { job: "j", revision: 1, trigger_kind: "manual", input: null }
  const held = () => db.all<{ run: string }>("SELECT run FROM job_flows WHERE held_for IS NOT NULL")
  return {
    db,
    flows,
    parts,
    asked,
    says,
    settle,
    held,
    start: (run: string) => flows.start(run, input),
  }
}

test("of many that wait for a place, as many are moved as there are places, and one question is asked", async () => {
  const { flows, parts, asked, settle, held, start } = await flowing(2)
  for (let n = 0; n < 30; n++) await start(`run_${n}`)
  await settle()
  expect(parts.size).toBe(2)
  expect(await held()).toHaveLength(28)
  asked.may = 0
  for (let n = 0; n < 3; n++) await flows.due()
  await settle()
  expect(asked).toEqual({ may: 0, compute: 0 })
  const [first, end] = [...parts][0]!
  parts.delete(first)
  end({ kind: "done" })
  await settle()
  expect(parts.size).toBe(2)
  expect(asked.compute).toBe(1)
  // Its beginning and its first part.
  expect(asked.may).toBeLessThanOrEqual(2)
})

test("those held for the day are asked for once, and those that come after wait behind them", async () => {
  const { db, flows, parts, asked, says, settle, held, start } = await flowing(5)
  says.no = { limit: "cpu_minutes", why: "spent", until: Date.now() + 3_600_000 }
  for (let n = 0; n < 20; n++) await start(`run_${n}`)
  await settle()
  expect(await held()).toHaveLength(20)
  await start("run_late")
  await settle()
  asked.may = asked.compute = 0
  await db.run("UPDATE job_flows SET wake_at=1")
  await flows.due()
  await settle()
  expect(asked).toEqual({ may: 0, compute: 1 })
  says.no = null
  await db.run("UPDATE job_flows SET wake_at=1")
  await flows.due()
  await settle()
  expect(parts.size).toBe(5)
})

test("computing that is only set aside holds a run until it is back, not for an hour", async () => {
  const { flows, parts, says, settle, held, start } = await flowing(5)
  says.no = { limit: "cpu_minutes", why: "set aside", until: null, soon: true }
  await start("run_a")
  await settle()
  expect(await held()).toHaveLength(1)
  says.no = null
  await flows.room()
  await settle()
  expect(parts.size).toBe(1)
})

test("a place comes back when a write fails after it was taken", async () => {
  const { db, flows, parts, settle, start } = await flowing(1)
  await db.exec(
    "CREATE TRIGGER broken BEFORE UPDATE OF tries ON job_flows WHEN json_extract(NEW.stage,'$.at')='part' AND NEW.tries>0 BEGIN SELECT RAISE(ABORT, 'broken'); END",
  )
  await start("run_a")
  await settle()
  expect(parts.size).toBe(0)
  await db.exec("DROP TRIGGER broken")
  await start("run_b")
  await flows.due()
  await settle()
  expect(parts.size).toBe(1)
})

test("what a run waits for below it was held too: once where at the same time, and none beside it", async () => {
  const { db, flows } = await flowing(1)
  const hold = (run: string, since: number, until: number) =>
    db.run("INSERT INTO job_holds(run,since,until) VALUES(?,?,?)", run, since, until)
  await hold("run_a", 1000, 2000)
  await hold("run_a.cx", 1500, 3000)
  await hold("run_a.cx.cy", 5000, 6000)
  await hold("run_a.cz", 5500, 5800)
  await hold("run_ab", 0, 9000)
  expect(await flows.held("run_a")).toBe(3000)
  expect(await flows.held("run_a.cx")).toBe(2500)
})
