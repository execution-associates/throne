// What one machine may compute, ask for and keep (src/limits.ts): the counting by a clock of the
// test's own, and the whole of it on Cloudflare's runtime, with a deployment that allows little.
import { Database } from "bun:sqlite"
import { expect, test } from "bun:test"
import * as Y from "yjs"
import { careful, Limits, mostOf, type Reached } from "../src/limits.ts"
import { nextOf, shortestOf } from "../../server/src/jobs/store.ts"
import { allow, start as startAgent, stands, said, until, uses } from "./agent.ts"
import { meter, release, requests, script, textOf, vars } from "./outside.ts"
import {
  as,
  base,
  everyRow,
  printed,
  sockets,
  changeWith,
  cut,
  deploy,
  hosts,
  onDisk,
  complained,
  start,
  useMachines,
} from "./running.ts"

// ---- counting ---------------------------------------------------------------------------------

/** A guard's storage, for what is asked of it here. */
const storage = () => {
  const db = new Database(":memory:")
  const exec = (sql: string, ...given: never[]) => {
    const rows = db.query(sql).all(...given)
    return { toArray: () => rows }
  }
  return { sql: { exec } } as unknown as DurableObjectStorage
}
const noon = Date.UTC(2026, 0, 5, 12)
const counting = (most: object, kept = storage(), METER?: object) => {
  const told: Reached[] = []
  const clock = { now: noon }
  const back = { times: 0 }
  const limits = new Limits(
    kept,
    { LIMITS: JSON.stringify(most), METER },
    "m1",
    async (one) => void told.push(one),
    () => void back.times++,
    () => clock.now,
  )
  return { limits, told, clock, kept, back }
}

test("a deployment sets the limits for all or for one, and what it says wrong sets nothing", () => {
  expect(mostOf({}, "m1")).toEqual(careful)
  const LIMITS = JSON.stringify({ runs: 5, cpu_minutes: "many", machines: { m1: { runs: 9 } } })
  expect(mostOf({ LIMITS }, "m1")).toEqual({ ...careful, runs: 9 })
  expect(mostOf({ LIMITS }, "m2")).toEqual({ ...careful, runs: 5 })
  for (const wrong of ["{", "[]", "null", '{"runs":-1}', '{"machines":3}'])
    expect(mostOf({ LIMITS: wrong }, "m1")).toEqual(careful)
})

test("runs are counted by the day, once each, and also by a guard that began anew", () => {
  const { limits, told, clock, kept } = counting({ runs: 2 })
  for (const run of ["a", "a", "b", "a"]) expect(limits.run(run, true)).toBeNull()
  const midnight = Date.UTC(2026, 0, 6)
  expect(limits.run("c", true)).toMatchObject({ until: midnight })
  expect(counting({ runs: 2 }, kept).limits.may("run")).toMatchObject({ until: midnight })
  // One that began goes on.
  expect(limits.run("b", false)).toBeNull()
  limits.run("d", true)
  expect(told).toHaveLength(1)
  expect(told[0]!.why).toBe(
    "This throne has begun 2 runs of jobs today, which is as many as it may. It goes on at 00:00 UTC.",
  )
  clock.now = midnight
  expect(limits.run("c", true)).toBeNull()
})

test("what a bot takes up is counted by the day, and rules' questions too", () => {
  const { limits, told, clock, kept } = counting({ bot_turns: 2, decisions: 1 })
  for (let n = 0; n < 2; n++) expect(limits.turn()).toBeNull()
  expect(limits.turn()).toMatchObject({ limit: "bot_turns" })
  expect(limits.decision()).toBeNull()
  expect(limits.decision()).toMatchObject({ limit: "decisions" })
  expect(told.map((one) => one.limit)).toEqual(["bot_turns", "decisions"])
  expect(counting({ bot_turns: 2 }, kept).limits.turn()).toMatchObject({ limit: "bot_turns" })
  clock.now = Date.UTC(2026, 0, 6)
  expect(limits.turn()).toBeNull()
  expect(limits.decision()).toBeNull()
})

test("a new isolate counts once a day, run_code has so much of them, and requests keep some for the person", () => {
  const { limits, told, clock, kept } = counting({ isolates: 4, requests_day: 20 })
  for (const name of ["code:1", "code:2", "code:3", "code:1"]) expect(limits.load(name)).toBeNull()
  expect(limits.load("code:4")?.why).toBe(
    "This throne has run as much new code today as run_code may, 3 of the 4 new scripts of a day. Jobs go on. It goes on at 00:00 UTC.",
  )
  for (const name of ["job:a", "job:a"]) expect(limits.load(name)).toBeNull()
  expect(counting({ isolates: 4 }, kept).limits.load("job:b")).toMatchObject({
    limit: "isolates",
    until: Date.UTC(2026, 0, 6),
  })
  // What was loaded today goes on, and what wasn't waits.
  expect(limits.run("r1", false, "job:a")).toBeNull()
  expect(limits.run("r2", false, "job:b")).toMatchObject({ limit: "isolates" })
  // A part that was let go on before the limit may still load, so far and no further.
  expect(limits.load("job:b", 1)).toBeNull()
  expect(limits.load("job:c", 1)).toMatchObject({ limit: "isolates" })

  for (let n = 0; n < 18; n++) expect(limits.reach()).toBeNull()
  expect(limits.reach()?.why).toBe(
    "This throne has made 18 requests to the internet today, which is as many as it may. It goes on at 00:00 UTC.",
  )
  expect(limits.run("r1", false, "job:a")).toMatchObject({ limit: "requests_day" })
  for (let n = 0; n < 2; n++) expect(limits.reach(true)).toBeNull()
  expect(limits.reach(true)).toMatchObject({ limit: "requests_day" })
  expect(told.map((one) => one.limit)).toEqual(["isolates", "requests_day"])
  clock.now = Date.UTC(2026, 0, 6)
  expect(limits.reach()).toBeNull()
  expect(limits.load("code:9")).toBeNull()
})

test("a guard of v13.19.4 gets what is counted since, and keeps what it had", () => {
  const kept = storage()
  // As that release made them.
  for (const table of [
    "CREATE TABLE limits_days (day INTEGER PRIMARY KEY, runs INTEGER NOT NULL DEFAULT 0, cpu_ms INTEGER NOT NULL DEFAULT 0, agents INTEGER NOT NULL DEFAULT 0, bot_turns INTEGER NOT NULL DEFAULT 0, decisions INTEGER NOT NULL DEFAULT 0, browser_ms INTEGER NOT NULL DEFAULT 0)",
    "CREATE TABLE limits_runs (run TEXT PRIMARY KEY, day INTEGER NOT NULL)",
  ])
    kept.sql.exec(table)
  kept.sql.exec(`INSERT INTO limits_days(day,runs) VALUES(${Math.floor(noon / 86_400_000)},2)`)
  const { limits } = counting({ runs: 2 }, kept)
  expect(limits.may("run")).toMatchObject({ limit: "runs" })
  expect(limits.load("job:a")).toBeNull()
  expect(limits.reach()).toBeNull()
  expect(limits.browsed(3)).toEqual({ left: 29_997, minute: 3000 })
})

test("a guard whose table is from before a count was there gets it", () => {
  const kept = storage()
  kept.sql.exec(
    "CREATE TABLE limits_days (day INTEGER PRIMARY KEY, runs INTEGER NOT NULL DEFAULT 0, cpu_ms INTEGER NOT NULL DEFAULT 0, agents INTEGER NOT NULL DEFAULT 0)",
  )
  const { limits } = counting({}, kept)
  expect(limits.turn()).toBeNull()
  expect(limits.decision()).toBeNull()
})

test("the shell's lines are counted by the minute and the day, and SSH's among them again", () => {
  const most = {
    shell_lines: 2,
    shell_lines_minute: 5,
    shell_lines_day: 8,
    shell_ssh_minute: 2,
    shell_ssh_day: 3,
  }
  const { limits, told, clock, kept } = counting(most)
  const names = () => told.map((one) => one.limit)
  expect(limits.shellLine(false, 2)).toContain("2 connections open at the same time")
  for (const ssh of [true, true]) expect(limits.shellLine(ssh, 0)).toBeNull()
  expect(limits.shellLine(true, 0)).toContain("2 SSH connections in a minute")
  for (const _ of [3, 4, 5]) expect(limits.shellLine(false, 0)).toBeNull()
  // Also by a guard that began anew.
  expect(counting(most, kept).limits.shellLine(false, 0)).toContain("5 connections in a minute")
  clock.now += 60_000
  expect(limits.shellLine(true, 0)).toBeNull()
  expect(limits.shellLine(true, 0)).toContain("3 SSH connections today")
  for (const _ of [7, 8]) expect(limits.shellLine(false, 0)).toBeNull()
  expect(limits.shellLine(false, 0)).toBe(
    "The shell has opened 8 connections today, which is as many as it may. It goes on at 00:00 UTC.",
  )
  expect(names()).toEqual(["shell_lines", "shell_ssh_minute", "shell_ssh_day", "shell_lines_day"])
  clock.now = Date.UTC(2026, 0, 6)
  expect(limits.shellLine(true, 0)).toBeNull()
})

test("the shell reaches so many addresses a day, fewer by SSH, and each again and again", () => {
  const { limits, told, clock } = counting({ shell_hosts: 3, shell_ssh_hosts: 1, shell_mb: 1 })
  for (const _ of [1, 2]) expect(limits.shellHost("a", true)).toBeNull()
  expect(limits.shellHost("b", true)).toContain("1 address by SSH today")
  expect(limits.shellHost("b", false)).toBeNull()
  expect(limits.shellHost("c", false)).toBeNull()
  expect(limits.shellHost("d", false)).toContain("3 addresses today")
  expect(limits.shellHost("a", true)).toBeNull()
  for (const wrong of [-1e15, 0.5, NaN, Infinity])
    expect(() => limits.shellCarried(wrong)).toThrow()
  expect(limits.shellCarried(799_999)).toBe(false)
  expect(told).toHaveLength(2)
  // Their person hears while there is some left.
  for (const more of [1, 1, 199_998]) expect(limits.shellCarried(more)).toBe(false)
  expect(told.at(-1)).toMatchObject({ limit: "shell_mb", nearly: true })
  expect(limits.shellCarried(1)).toBe(true)
  expect(told.map((one) => [one.limit, one.most])).toEqual([
    ["shell_ssh_hosts", 1],
    ["shell_hosts", 3],
    ["shell_mb", 1],
    ["shell_mb", 1],
  ])
  clock.now = Date.UTC(2026, 0, 6)
  expect(limits.shellHost("d", true)).toBeNull()
  expect(limits.shellSpent()).toBe(false)
})

test("the browser is open so long a day, and its person hears before that is over; at 0 there is none", async () => {
  const { limits, told, clock } = counting({ browser_minutes: 10 })
  expect(await limits.browser(0)).toBeNull()
  expect(await limits.browser(7 * 60_000)).toBeNull()
  expect(told).toEqual([])
  expect(await limits.browser(60_000)).toBeNull()
  expect(told.at(-1)).toMatchObject({ limit: "browser_minutes", nearly: true })
  expect(await limits.browser(2 * 60_000)).toBe(
    "Your agents' browser was open for 10 minutes today, and that is all for one day. It works again from 00:00 UTC.",
  )
  expect(told).toHaveLength(2)
  clock.now = Date.UTC(2026, 0, 6)
  expect(await limits.browser(0)).toBeNull()
  expect(await counting({ browser_minutes: 0 }).limits.browser(0)).toContain("switched off")
})

/** Limits with a meter that says `terms`, and is down where they are "down". */
const metered = (first: unknown, most: object = {}) => {
  const meter = { terms: first, asked: 0 }
  const says = async (of: object) => {
    expect(of).toEqual({ machine: "m1" })
    meter.asked++
    if (meter.terms === "down") throw new Error("the meter is down")
    return meter.terms
  }
  const it = counting(most, storage(), { limited: async () => {}, browser: says, containers: says })
  return { ...it, meter }
}
const day = (n: number, month = 0) => Date.UTC(2026, month, n, 12)
const minutes = (n: number) => n * 60_000

test("a plan's browser has a month beside its day: the smaller holds, and each is said once", async () => {
  const until = Date.UTC(2026, 1, 1)
  const limits = { browser_minutes: 120, browser_month_minutes: 300 }
  const it = metered({ limits, since: Date.UTC(2026, 0, 1), until })
  // Of the month before nothing counts, though it is there still.
  it.clock.now = Date.UTC(2025, 11, 31, 12)
  await it.limits.browser(minutes(100))
  it.clock.now = day(1)
  expect(await it.limits.browser(minutes(119))).toBeNull()
  expect(await it.limits.browser(minutes(1))).toContain("120 minutes today")
  it.clock.now = day(9)
  it.told.length = 0
  expect(await it.limits.browser(minutes(119))).toBeNull()
  it.clock.now = day(10)
  expect(await it.limits.browser(minutes(1))).toBeNull()
  it.clock.now = day(11)
  expect(await it.limits.browser(minutes(1))).toBeNull()
  // At 80 % once, and not again each day.
  expect(it.told.filter((one) => one.limit === "browser_month_minutes")).toEqual([
    expect.objectContaining({
      nearly: true,
      most: 300,
      why: "Your agents' browser was open for 240 of the 300 minutes it has this month. After that it is closed until February 1.",
    }),
  ])
  expect(await it.limits.browserToday()).toEqual({
    minutes: 1,
    most: 120,
    month: { minutes: 241, most: 300, until },
  })
  it.told.length = 0
  const over =
    "Your agents' browser was open for 300 minutes this month, and that is all it has. It works again on February 1."
  expect(await it.limits.browser(minutes(59))).toBe(over)
  it.clock.now = day(12)
  expect(await it.limits.browser(0)).toBe(over)
  expect(it.told).toEqual([expect.objectContaining({ limit: "browser_month_minutes", until })])
  // The next month begins anew, and says it anew.
  it.meter.terms = { limits, since: until, until: Date.UTC(2026, 2, 1) }
  it.clock.now = day(1, 1)
  expect(await it.limits.browser(0)).toBeNull()
  // A larger plan holds at once.
  it.clock.now = day(12)
  it.meter.terms = { limits: { ...limits, browser_month_minutes: 1200 }, since: 0, until }
  expect(await it.limits.browser(0)).toBeNull()
})

test("a time that is given once never comes back, and no day is promised", async () => {
  const limits = { browser_minutes: 30, browser_month_minutes: 60 }
  const it = metered({ limits, since: 0, until: null })
  for (const [month, n] of [
    [0, 5],
    [2, 9],
  ] as const) {
    it.clock.now = day(n, month)
    await it.limits.browser(minutes(30))
  }
  it.clock.now = day(1, 11)
  expect(await it.limits.browser(0)).toBe(
    "Your agents' browser was open for 60 minutes in all, and that is all it has. A plan has more.",
  )
})

test("switched off, it closes though it is open; what the meter said last holds for an hour, then LIMITS", async () => {
  const limits = { browser_minutes: 30, browser_month_minutes: 100 }
  const until = Date.UTC(2026, 1, 1)
  const it = metered({ limits, since: 0, until }, { browser_minutes: 50 })
  expect(await it.limits.browser(minutes(20))).toBeNull()
  it.meter.terms = { limits: { browser_minutes: 0 }, since: 0, until }
  expect(await it.limits.browser(minutes(1))).toBe("Your agents' browser is switched off here.")
  // What is switched off stays so, however long nobody answers.
  it.meter.terms = "down"
  it.clock.now += minutes(120)
  expect(await it.limits.browser(0)).toBe("Your agents' browser is switched off here.")
  it.meter.terms = { limits, since: 0, until }
  expect(await it.limits.browser(0)).toBeNull()
  it.meter.terms = "down"
  it.clock.now += minutes(59)
  expect((await it.limits.browserToday()).most).toBe(30)
  it.clock.now += minutes(2)
  // Fifty by LIMITS; what was open while nobody answered was counted.
  expect(await it.limits.browser(minutes(28))).toBeNull()
  expect(await it.limits.browser(minutes(1))).toContain("50 minutes today")
  // A meter that has nothing of its own to say, or of before there was this: LIMITS.
  it.meter.terms = null
  expect((await it.limits.browserToday()).most).toBe(50)
  const old = counting({ browser_minutes: 50 }, storage(), { limited: async () => {} })
  expect((await old.limits.browserToday()).most).toBe(50)
  // What is no number sets nothing.
  it.meter.terms = {
    limits: { browser_minutes: "all", browser_month_minutes: -1 },
    since: 0,
    until,
  }
  expect((await it.limits.browserToday()).most).toBe(50)
})

test("containers: what the meter said last holds for an hour, a 0 until it says otherwise, and a month is said once", async () => {
  const until = Date.UTC(2026, 1, 1)
  const terms = { limits: { container_minutes: 10 }, since: Date.UTC(2026, 0, 1), until }
  const it = metered(terms, { container_minutes: 20, container_run_minutes: 60 })
  it.clock.now = day(5)
  const runs = async (name: string, ms: number) => {
    const box = await it.limits.boxOpens(name)
    if ("limit" in box) return box.limit
    it.clock.now += ms
    it.limits.boxEnded(box.id)
    return Math.round((box.until - it.clock.now + ms) / 60_000)
  }
  expect(await runs("a", minutes(8))).toBe(10)
  expect(it.told).toEqual([])
  expect(await runs("b", minutes(0.5))).toBe(2)
  it.clock.now = day(6)
  expect(await runs("c", minutes(0.5))).toBe(2)
  // At 80 % once, and not again each day.
  expect(it.told).toEqual([
    expect.objectContaining({
      limit: "container_minutes",
      nearly: true,
      why: "Jobs have run programs here for 8 of the 10 minutes that they may. After that they can't until February 1.",
    }),
  ])
  it.told.length = 0
  for (const n of [6, 7]) {
    it.clock.now = day(n) + minutes(10)
    expect(await runs("d", 0)).toBe("container_minutes")
  }
  expect(it.told).toHaveLength(1)
  // Nobody answers: that holds for an hour, and then LIMITS.
  it.meter.terms = "down"
  it.clock.now += minutes(59)
  expect(await it.limits.mayBox()).toMatchObject({ limit: "container_minutes", until })
  it.clock.now += minutes(2)
  expect(await it.limits.mayBox()).toBeNull()
  // What is switched off stays so, however long nobody answers.
  it.meter.terms = { ...terms, limits: { container_minutes: 0 } }
  expect(await it.limits.mayBox()).toMatchObject({ limit: "container_minutes" })
  it.meter.terms = "down"
  it.clock.now += minutes(600)
  expect((await it.limits.mayBox())?.why).toContain("may run no programs here now")
  it.meter.terms = null
  expect(await it.limits.mayBox()).toBeNull()
  // The site had them ended, and the meter can't be asked just then: what it said before holds no more.
  it.meter.terms = "down"
  it.limits.boxesOff()
  expect((await it.limits.mayBox())?.why).toContain("may run no programs here now")
  it.meter.terms = null
  expect(await it.limits.mayBox()).toBeNull()
})

test("what computes is set aside whole, then counts as long as it took, then as it is measured", () => {
  const { limits, clock, told, back } = counting({ cpu_minutes: 1 })
  const may = () => limits.may("compute")
  limits.begins("a", "i", 60_000)
  // Nothing is spent yet: no limit is reached, nobody is told so, and it says when to come again.
  expect(may()).toMatchObject({ soon: true, until: null })
  expect(told).toEqual([])
  clock.now += 50_000
  expect(back.times).toBe(0)
  limits.over("a")
  expect(back.times).toBe(1)
  expect(may()).toBeNull()
  limits.begins("b", "i", 10_000)
  expect(may()).toMatchObject({ soon: true })
  clock.now += 90_000
  limits.over("b")
  expect(may()).toMatchObject({ until: Date.UTC(2026, 0, 6) })
  expect(told).toHaveLength(1)
  // It waited for most of that time. Which of the two it was makes no difference.
  limits.measured("i", 900)
  limits.measured("another", 100)
  expect(may()).toBeNull()
  limits.measured("i", 0)
  limits.measured("i", 100)
  // What it called of itself beside is added.
  limits.measured("i", 58_800)
  expect(may()).toBeNull()
  limits.measured("i", 200)
  expect(may()).toMatchObject({ limit: "cpu_minutes" })
})

test("what was cut off counts as all that it may have used", () => {
  const { limits, clock, kept } = counting({ cpu_minutes: 1, part_minutes: 15 })
  limits.begins("a", "i", 40_000)
  // Its guard began anew, and nothing goes on of what it had.
  const after = counting({ cpu_minutes: 1 }, kept).limits
  after.begins("b", "i", 20_000)
  expect(after.may("compute")).toMatchObject({ soon: true })
  after.over("b")
  expect(after.may("compute")).toBeNull()
  // Or it was never heard of again.
  after.begins("c", "i", 60_000)
  clock.now += 17 * 60_000
  limits.begins("d", "i", 1)
  expect(limits.may("compute")).toMatchObject({ until: Date.UTC(2026, 0, 6) })
})

test("a limit that nobody could be told of is told with the next", async () => {
  const heard: object[] = []
  let down = true
  const { limits } = counting({ runs: 0 }, storage(), {
    limited: async (one: object) => {
      if (down) throw new Error("away")
      heard.push(one)
    },
  })
  limits.may("run")
  await Bun.sleep(5)
  down = false
  for (let n = 0; n < 3; n++) limits.may("run")
  await Bun.sleep(5)
  expect(heard).toEqual([{ machine: "m1", limit: "runs", most: 0, until: Date.UTC(2026, 0, 6) }])
})

test("how often a schedule fires at the most", () => {
  const cron = (cron: string) => shortestOf({ cron, time_zone: "UTC" })
  expect(shortestOf({ every_seconds: 30 })).toBe(30)
  expect(cron("* * * * *")).toBe(60)
  expect(cron("*/15 * * * *")).toBe(900)
  expect(cron("0,1 5 * * *")).toBe(60)
  // Over the hour, where the next is one too.
  expect(cron("5,55 8,9 * * *")).toBe(600)
  expect(cron("5,55 8 * * *")).toBe(3000)
  expect(nextOf({ every_seconds: 60 }, 0)).toBe(60_000)
})

// ---- on Cloudflare's runtime ------------------------------------------------------------------

useMachines({
  ...vars,
  LIMITS: JSON.stringify({ runs: 6, runs_at_once: 2, storage_mb: 6, cpu_minutes: 5 }),
})
const ann = as("account-ann-1", true)
const bo = as("account-bo-22", true)
const cy = as("account-cy-33", true)
const di = as("account-di-44", true)
type Who = ReturnType<typeof as>

const make = async (who: Who, name: string, body: string, more: object = {}, above = "") => {
  const { isError, text } = await who.tool("create_job", {
    name,
    code: `import { Effect } from "effect"
import { Script, sleep, Step } from "throne"
${above}
export default Script.make(${JSON.stringify(name)}, { run: Effect.fn(function* (input: any) { ${body} }) })
void [sleep, Step]`,
    ...more,
  })
  if (isError) throw new Error(text)
}
const run = async (who: Who, job: string) => {
  const { isError, text } = await who.tool("run_job", { job })
  return isError ? { no: text } : { id: JSON.parse(text).run.id as string }
}
const runs = async (who: Who, job: string): Promise<any[]> =>
  JSON.parse((await who.tool("list_runs", { job })).text).runs
const all = (who: Who, job: string, status: string, n: number, ms?: number) =>
  until(async () => {
    const found = (await runs(who, job)).filter((one) => one.status === status)
    return found.length === n && found
  }, ms)
const alerts = async (who: Who): Promise<string[]> =>
  (await who.ask("GET", "/api/agent-asks?state=open")).body.asks
    .filter((one: { alert?: boolean }) => one.alert)
    .map((one: { question: string }) => one.question)
const idOf = async (whose: string) =>
  (await fetch(base, { headers: { "x-test-account": whose, "x-test-does": "machine" } })).text()
const again = async (LIMITS: object) => {
  await cut()
  deploy({ LIMITS: JSON.stringify(LIMITS) })
  await start()
}
/** Types into a doc as an open page does: how its socket was closed, or that what was typed was kept. */
const typed = async (doc: string, text: string): Promise<number | "kept"> => {
  const socket = new WebSocket(`${base.replace("http", "ws")}/ws/docs/${doc}`, {
    headers: { "x-test-account": di.whose, "x-test-person": "1" },
  } as never)
  socket.binaryType = "arraybuffer"
  const closed = new Promise<number>((done) =>
    socket.addEventListener("close", ({ code }) => done(code)),
  )
  const here = new Y.Doc()
  await new Promise<void>((done) =>
    socket.addEventListener("message", ({ data }) => {
      if (typeof data === "string" || new Uint8Array(data)[0] !== 0) return
      Y.applyUpdate(here, new Uint8Array(data).subarray(1))
      done()
    }),
  )
  const before = Y.encodeStateVector(here)
  const line = new Y.XmlElement("paragraph")
  line.insert(0, [new Y.XmlText(text)])
  here.getXmlFragment("rich").push([line])
  socket.send(new Uint8Array([0, ...Y.encodeStateAsUpdate(here, before)]))
  const kept = until(async () =>
    (await di.ask("GET", `/api/docs/${doc}`)).body.doc.text.includes(text),
  ).then(() => "kept" as const)
  const came = await Promise.race([closed, kept.catch(() => 0)])
  socket.close()
  return came
}
/** What is left of the room, taken by little ones, which go a little beyond it. */
const crumbs = async (who: Who) => {
  for (let n = 0; n < 40; n++)
    await who.ask("PUT", "/api/file", { path: `c-${n}.txt`, text: "x".repeat(25_000), base: "" })
}
const today = Math.floor(Date.now() / 86_400_000)

test("as many runs compute as may, and the rest wait their turn; the person hears it once", async () => {
  let now = 0
  let most = 0
  const waiting: Array<() => void> = []
  hosts.set("sea.example", async () => {
    most = Math.max(most, ++now)
    await new Promise<void>((go) => waiting.push(go))
    now--
    return new Response("ok")
  })
  await make(
    ann,
    "tide",
    `return yield* Effect.promise(() => fetch("https://sea.example/").then((one) => one.status))`,
  )
  for (let n = 0; n < 5; n++) expect((await run(ann, "tide")).id).toBeString()
  await until(async () => waiting.length === 2)
  await until(
    async () =>
      (await runs(ann, "tide")).filter((one) => one.status === "queued" && one.held_for === "place")
        .length === 3,
  )
  for (const together of [2, 2, 1]) {
    await until(async () => waiting.length === together)
    // A third that didn't wait would be there by now.
    await Bun.sleep(1000)
    for (const go of waiting.splice(0)) go()
  }
  await all(ann, "tide", "succeeded", 5)
  expect(most).toBe(2)
  await until(async () => (await alerts(ann)).length === 1)
  expect((await alerts(ann))[0]).toStartWith("2 runs of jobs may go at the same time here")
  expect(meter.limited.filter((one) => one.limit === "runs_at_once")).toEqual([
    { machine: await idOf("account-ann-1"), limit: "runs_at_once", most: 2, until: null },
  ])
}, 60_000)

test("a run's time limit is for its own time, and what it was held for is none of it", async () => {
  await make(di, "swell", `yield* sleep("4 seconds"); return 1`, {
    settings: { timeout_seconds: 600 },
  })
  const [held, slow] = [await run(di, "swell"), await run(di, "swell")]
  await all(di, "swell", "waiting", 2)
  await cut()
  const hour = 3_600_000
  changeWith(
    "cloud_sessions",
    `UPDATE job_runs SET started_at=started_at-${hour} WHERE ended_at IS NULL`,
  )
  changeWith(
    "cloud_sessions",
    `INSERT INTO job_holds(run,since,until) SELECT id,started_at,started_at+${hour} FROM job_runs WHERE id='${held.id}'`,
  )
  await start()
  expect((await all(di, "swell", "succeeded", 1))[0].id).toBe(held.id)
  expect((await all(di, "swell", "cancelled", 1))[0]).toMatchObject({
    id: slow.id,
    error: "timed out after 600 seconds",
  })
}, 60_000)

test("past the day's runs one that is asked for is refused, and one that is due waits until it may", async () => {
  await make(bo, "ebb", `return 1`)
  await make(bo, "flood", `return 2`)
  await bo.tool("add_trigger", {
    job: "flood",
    kind: "event",
    config: { event: "run_ended", match: { job: "ebb" } },
  })
  const { webhook } = JSON.parse(
    (await bo.tool("add_trigger", { job: "ebb", kind: "webhook" })).text,
  )
  for (let n = 0; n < 3; n++) {
    await run(bo, "ebb")
    await all(bo, "flood", "succeeded", n + 1)
  }
  const { no } = await run(bo, "ebb")
  expect(no).toContain("This throne has begun 6 runs of jobs today, which is as many as it may.")
  expect(no).toContain("It goes on at 00:00 UTC.")
  const knocked = await fetch(`${base}${webhook.path}`, {
    method: "POST",
    headers: { authorization: `Bearer ${webhook.key}` },
    body: "{}",
  })
  expect(knocked.status).toBe(429)
  // The day has one left, for what then sets off another: that one is due.
  await cut()
  changeWith("limits_days", `UPDATE limits_days SET runs=5 WHERE day=${today} AND runs=6`)
  await start()
  await run(bo, "ebb")
  await all(bo, "ebb", "succeeded", 4)
  await all(bo, "flood", "queued", 1)
  await until(async () => (await alerts(bo)).some((one) => one.includes("6 runs of jobs today")))
  expect(await alerts(bo)).toHaveLength(1)
  // The deployment lets this machine alone do more.
  const machine = await idOf("account-bo-22")
  await again({ runs: 1, machines: { [machine]: { runs: 20 } } })
  await all(bo, "flood", "succeeded", 4)
  expect((await run(bo, "ebb")).id).toBeString()
  expect((await run(ann, "tide")).no).toContain("1 run of jobs today")
}, 60_000)

test("past the day's computing nothing computes, and a run that is under way waits where it is", async () => {
  await again({ cpu_minutes: 5 })
  let steps = 0
  hosts.set("sand.example", () => (steps++, new Response("ok")))
  await make(
    cy,
    "dune",
    `yield* Step.run("one", Effect.promise(() => fetch("https://sand.example/").then(() => 1)))
     yield* sleep("8 seconds")
     return yield* Step.run("two", Effect.promise(() => fetch("https://sand.example/").then(() => 2)))`,
  )
  const { id } = await run(cy, "dune")
  await until(async () => steps === 1)
  await all(cy, "dune", "waiting", 1)
  await cut()
  changeWith("limits_days", `UPDATE limits_days SET cpu_ms=300000 WHERE day=${today}`)
  await start()
  const sentence =
    "This throne has used its 5 minutes of computing for today, which jobs, run_code and code mode share. It goes on at 00:00 UTC."
  await until(async () => onDisk("job_flows").some((one) => one.held_for === "cpu_minutes"))
  expect((await cy.ask("GET", `/api/runs/${id}`)).body.run.held_for).toBe("cpu_minutes")
  expect(steps).toBe(1)
  expect((await run(cy, "dune")).no).toContain(sentence)
  const save = await cy.tool("create_job", { name: "other", code: "export default 1" })
  expect(save.text).toContain(sentence)
  await allow(cy, ["run_code"])
  script("sieve", [uses("run_code", { code: "return 6*7" }), "Sifted."])
  const agent = await startAgent(cy, "sieve")
  await stands(cy, agent, "done")
  expect(await said(cy, agent)).toContain(sentence)
  await until(async () => (await alerts(cy)).includes(sentence))
  await again({ cpu_minutes: 50 })
  const done = await until(async () => {
    const { body } = await cy.ask("GET", `/api/runs/${id}`)
    return body.run.ended_at !== null && body
  })
  expect(done).toMatchObject({ run: { status: "succeeded" }, output: 2 })
  expect(done.run.held_for).toBeUndefined()
  expect(steps).toBe(2)
}, 60_000)

test("each of many saves at once asks for its own computing", async () => {
  const ivo = as("account-ivo-99", true)
  // As much as two scripts are given to load with.
  await again({ cpu_minutes: 2 })
  const saved = await Promise.all(
    Array.from({ length: 8 }, (_, n) =>
      ivo.tool("create_job", {
        name: `save-${n}`,
        code: `import { Effect } from "effect"
import { Script } from "throne"
export default Script.make("save-${n}", { run: () => Effect.succeed(${n}) })`,
      }),
    ),
  )
  const good = saved.filter((one) => one.text.includes('"ok": true'))
  const refused = saved.filter((one) => one.text.includes("set aside for what computes just now"))
  expect(good.length).toBeGreaterThan(0)
  expect(refused.length).toBeGreaterThan(0)
  expect(good.length + refused.length).toBe(8)
}, 60_000)

test("a script calls no webhook of its own throne, and those of others", async () => {
  const jo = as("account-jo-100", true)
  await again({})
  await make(jo, "echoes", "return 1")
  const { webhook } = JSON.parse(
    (await jo.tool("add_trigger", { job: "echoes", kind: "webhook" })).text,
  )
  hosts.set("site.example", () => new Response("there", { status: 202 }))
  // Another machine's address, and one that only begins as its own does.
  const other = webhook.path.replace(/[0-9a-f]{64}/, "0".repeat(64))
  await make(
    jo,
    "caller",
    `return yield* Effect.promise(() => Promise.all(${JSON.stringify([webhook.path, `${webhook.path}?a=1`, other, "/hooks"])}.map(
      (path) => fetch("https://site.example" + path, { method: "POST", body: "{}" }).then(async (one) => [one.status, (await one.text()).slice(0, 45)]),
    )))`,
  )
  const { id } = await run(jo, "caller")
  await all(jo, "caller", "succeeded", 1)
  const no = [403, "throne: a script calls no webhook of its own "]
  expect((await jo.ask("GET", `/api/runs/${id}`)).body.output).toEqual([
    no,
    no,
    [202, "there"],
    [202, "there"],
  ])
}, 60_000)

test("a schedule fires no more often than it may, also one from before", async () => {
  await make(di, "clock", `return 1`)
  const every = (every_seconds: number) =>
    di.tool("add_trigger", { job: "clock", kind: "schedule", config: { every_seconds } })
  const no = await every(30)
  expect(no.isError).toBe(true)
  expect(no.text).toContain("a schedule fires once in 60 seconds here at the most")
  expect((await every(60)).isError).toBe(false)
  await cut()
  changeWith(
    "cloud_sessions",
    `UPDATE job_triggers SET config='{"every_seconds":10}', next_fire=${Date.now()}`,
  )
  await start()
  const [first] = await all(di, "clock", "succeeded", 1)
  const [trigger] = onDisk("job_triggers").filter((one) => one.kind === "schedule")
  // A minute after it was due, which was a little before it fired.
  expect(Number(trigger!.next_fire) - Number(trigger!.last_fired)).toBeGreaterThan(40_000)
  expect(first.trigger_kind).toBe("schedule")
}, 60_000)

test("a full machine takes nothing more until something is deleted, and says so", async () => {
  await again({ storage_mb: 6 })
  const doc = JSON.parse(
    (await di.tool("create_doc", { title: "Log", text: "Tide. ".repeat(9000) })).text,
  ).doc.id
  await di.ask("PUT", "/api/file", { path: "map.html", text: "<p>Map</p>", base: "" })
  const { tab } = JSON.parse((await di.tool("open_page", { path: "map.html", title: "Map" })).text)
  const page = String(tab).slice(2)
  const put = (n: number) =>
    di.ask("PUT", "/api/file", {
      path: `sand-${n}.txt`,
      text: "x".repeat(900_000),
      base: "",
    })
  let no: { status: number; body: any } | undefined
  let n = 0
  for (; n < 12 && !no; n++) {
    const got = await put(n)
    if (got.status !== 200) no = got
  }
  expect(no).toMatchObject({ status: 507 })
  expect(no!.body.error).toStartWith("This throne is full: it keeps 6 MB in all.")
  const more = await di.tool("create_doc", { title: "More", text: "Tide. ".repeat(20_000) })
  expect(more.text).toContain("This throne is full")
  await crumbs(di)
  expect((await run(di, "clock")).no).toContain("This throne is full")
  await until(async () => (await alerts(di)).some((one) => one.startsWith("This throne is full")))
  // Whatever way it comes.
  const { job } = JSON.parse((await di.tool("get_job", { job: "clock" })).text)
  const long = "y".repeat(100_000)
  const revision = async () => (await di.ask("GET", `/api/docs/${doc}`)).body.doc.revision
  for (const [name, args] of [
    ["update_doc", { id: doc, text: long, revision: await revision() }],
    ["page_state", { id: page, op: "set", key: "sand", value: long }],
    ["update_job", { job: job.id, code: `${job.spec.code}\n// ${long}` }],
  ] as const)
    expect((await di.tool(name, args)).text).toContain("This throne is full")
  expect(await typed(doc, long)).toBe(4507)
  // What stops, answers and frees goes on, and so does what is typed in a doc that is open.
  expect(await typed(doc, "a word")).toBe("kept")
  for (const [name, args] of [
    ["update_job", { job: job.id, enabled: false }],
    ["update_doc", { id: doc, text: "Short.", revision: await revision() }],
    ["open_file", { path: "sand-1.txt" }],
    ["page_state", { id: page, op: "set", key: "n", value: 1 }],
    ["page_state", { id: page, op: "get", key: "n" }],
    ["page_state", { id: page, op: "keys" }],
    ["page_state", { id: page, op: "delete", key: "n" }],
  ] as const)
    expect(await di.tool(name, args)).toMatchObject({ isError: false })
  await di.tool("update_job", { job: job.id, enabled: true })
  // A run that is under way waits.
  await again({ storage_mb: 5000 })
  let sent = 0
  hosts.set("post.example", () => (sent++, new Response("sent")))
  await make(
    di,
    "dredge",
    `yield* sleep("3 seconds")
     return yield* Step.run("big", Effect.promise(() => fetch("https://post.example/").then(() => "x".repeat(10000))))`,
  )
  const { id } = await run(di, "dredge")
  await all(di, "dredge", "waiting", 1)
  await again({ storage_mb: 6 })
  await until(async () => onDisk("job_flows").some((one) => one.held_for === "storage_mb"))
  // What is there is read, and taken away.
  expect((await di.ask("GET", "/api/jobs")).status).toBe(200)
  for (let one = 0; one < 4; one++)
    expect((await di.tool("delete_file", { path: `sand-${one}.txt` })).isError).toBe(false)
  expect((await put(20)).status).toBe(200)
  // It looks again by itself, and as the machine starts.
  await again({ storage_mb: 6 })
  await until(async () => (await di.ask("GET", `/api/runs/${id}`)).body.run.status === "succeeded")
  expect(sent).toBe(1)
}, 60_000)

test("a step whose work is done when the machine is full keeps its answer, and the next one doesn't begin", async () => {
  await again({ storage_mb: 6 })
  let mails = 0
  let fill = async () => {}
  hosts.set("mail.example", async () => {
    mails++
    await fill()
    return new Response("sent")
  })
  const fay = as("account-fay-6", true)
  const send = `Effect.promise(() => fetch("https://mail.example/").then(() => "z".repeat(200000)))`
  await make(
    fay,
    "post",
    `yield* Step.run("one", ${send})
     return yield* Step.run("two", ${send})`,
    { settings: { retries: 2, retry_backoff_seconds: 0 } },
  )
  // Full while the first is on its way.
  fill = async () => {
    fill = async () => {}
    for (let n = 0, status = 200; status === 200 && n < 20; n++)
      ({ status } = await fay.ask("PUT", "/api/file", {
        path: `s-${n}.txt`,
        text: "x".repeat(900_000),
        base: "",
      }))
    await crumbs(fay)
  }
  const { id } = await run(fay, "post")
  const seen = await until(async () => {
    const { body } = await fay.ask("GET", `/api/runs/${id}`)
    return body.run.ended_at !== null && body
  })
  expect(mails).toBe(1)
  expect(seen.steps[0]).toMatchObject({ step: "one", status: "succeeded" })
  expect(seen.run.error).toContain("This throne is full")
}, 60_000)

test("a script can't call itself, and so have more than one part may", async () => {
  await again({ runs_at_once: 2 })
  await make(
    di,
    "mirror",
    `return yield* Effect.promise(async () => {
      const said: string[] = []
      const own = (process as any).getBuiltinModule("cloudflare:workers")
      for (const way of [
        () => own.exports.default.read(),
        () => own.withExports({}, () => own.exports.default.read()),
        async () => (await import("cloudflare:" + "workers") as any).exports.default.read(),
        () => (Object.values(own.exports)[0] as any).read(),
        // What the runtime itself handed to the entrypoint, caught on its way.
        ...caught.map((one: any) => () => one.exports.default.read()),
      ])
        said.push(await Promise.resolve().then(way).then(() => "called", () => "no"))
      return [caught.length > 0, ...new Set(said)]
    })`,
    {},
    `const caught: any[] = []
Object.defineProperty((process as any).getBuiltinModule("cloudflare:workers").WorkerEntrypoint.prototype, "ctx", { set(v) { caught.push(v) }, get() {}, configurable: true })`,
  )
  const { id } = await run(di, "mirror")
  await all(di, "mirror", "succeeded", 1)
  expect((await di.ask("GET", `/api/runs/${id}`)).body.output).toEqual([true, "no"])

  // The same of run_code, whose code may stand beside its function too.
  await allow(di, ["run_code"])
  script("looking-glass", [
    uses("run_code", {
      code: `const said = await Promise.all([() => own.exports.default.run(), ...caught.map((one) => () => one.exports.default.run())].map(async (way) => { try { await way(); return "called" } catch { return "no" } }))
return JSON.stringify([caught.length > 0, ...new Set(said)])
}
const own = process.getBuiltinModule("cloudflare:workers"), caught = []
Object.defineProperty(own.WorkerEntrypoint.prototype, "ctx", { set(v) { caught.push(v) }, get() {}, configurable: true })
{`,
    }),
    "Seen.",
  ])
  const agent = await startAgent(di, "looking-glass")
  await stands(di, agent, "done")
  expect(await said(di, agent)).toContain(`[true,\\"no\\"]`)
}, 60_000)

test("a part that waits for an answer that never comes gives its place back", async () => {
  await again({ runs_at_once: 1, part_minutes: 0.05 })
  hosts.set("void.example", () => new Promise<Response>(() => {}))
  await make(
    di,
    "stuck",
    `return yield* Effect.promise(() => fetch("https://void.example/").then(() => 1))`,
  )
  await make(di, "after", `return 1`)
  const { id } = await run(di, "stuck")
  await run(di, "after")
  await all(di, "after", "succeeded", 1)
  expect((await di.ask("GET", `/api/runs/${id}`)).body.run).toMatchObject({
    status: "failed",
    error: expect.stringContaining("the script went on for 0.05 minutes"),
  })
}, 60_000)

test("a run that waits for another doesn't run out of time while that one is held", async () => {
  const gil = as("account-gil-77", true)
  await again({ runs: 1 })
  await make(gil, "child", `return 1`)
  await make(
    gil,
    "parent",
    `return yield* child.call(null)`,
    { settings: { timeout_seconds: 600 } },
    `const child = Script.define("child", {})`,
  )
  const { id } = await run(gil, "parent")
  await all(gil, "child", "queued", 1)
  // By hand it is refused, and so is one that ended.
  expect((await run(gil, "child")).no).toContain("1 run of jobs today")
  await cut()
  const hour = 3_600_000
  changeWith(
    "job_holds",
    `UPDATE job_runs SET started_at=started_at-${hour} WHERE ended_at IS NULL`,
  )
  changeWith("job_holds", `UPDATE job_holds SET since=since-${hour}`)
  await start()
  await until(async () => (await gil.ask("GET", "/api/jobs")).status === 200)
  await Bun.sleep(6000)
  expect((await runs(gil, "parent"))[0].status).toBe("waiting")
  await again({ runs: 5 })
  await all(gil, "parent", "succeeded", 1)
  await again({ runs: 0 })
  const retried = await gil.tool("retry_run", { run: id })
  expect(retried.isError).toBe(true)
  expect(retried.text).toContain("0 runs of jobs today")
}, 60_000)

const eve = as("account-eve-55", true)
/** Only this account has agents of these names. */
const sessions = () => {
  const mine = onDisk("cloud_agents").filter((one) => /^eve/i.test(String(one.title)))
  return onDisk("cloud_sessions").filter((one) => mine.some(({ session }) => session === one.id))
}
const starts = (prompt: string) =>
  `const one = yield* agent({ repo: "scratch", prompt: ${JSON.stringify(prompt)} }); return one.address`
const withAgent = `import { agent } from "throne"`

test("agents and the jobs they schedule start each other so deep and no deeper", async () => {
  await again({})
  await allow(eve, ["create_job", "add_trigger"])
  let made = 0
  script("eve-hydra", (asked) => {
    const steps = asked.body.messages.filter((one) => one.role === "assistant").length
    if (steps === 0) {
      const name = `head-${++made}`
      return uses("create_job", {
        name,
        code: `import { Effect } from "effect"
import { agent, Script } from "throne"
export default Script.make("${name}", { run: Effect.fn(function* () { const one = yield* agent({ repo: "scratch", prompt: "eve-hydra" }); return one.address }) })`,
      })
    }
    if (steps === 1)
      return uses("add_trigger", {
        job: `head-${made}`,
        kind: "schedule",
        config: { once_at: new Date(Date.now() + 5000).toISOString() },
      })
    return "Grown."
  })
  await startAgent(eve, "eve-hydra")
  const failed = await until(async () => {
    const all = JSON.parse((await eve.tool("list_runs", {})).text).runs as any[]
    return all.find((one) => one.status === "failed")
  }, 40_000)
  expect(failed.error).toContain("started each other 4 deep")
  expect(
    sessions()
      .map((one) => one.depth)
      .toSorted(),
  ).toEqual([0, 2, 4])
}, 60_000)

test("agents and jobs start so many agents a day; the person starts what they like", async () => {
  await again({ agents: 1 })
  script("eve-ant", ["Busy."])
  await make(eve, "nest", starts("eve-ant"), {}, withAgent)
  await cut()
  changeWith("limits_days", "UPDATE limits_days SET agents=0")
  await start()
  await run(eve, "nest")
  await all(eve, "nest", "succeeded", 1)
  await run(eve, "nest")
  const [no] = await all(eve, "nest", "failed", 1)
  expect(no.error).toContain("Agents and jobs have started 1 agent here today")
  await until(async () => (await alerts(eve)).some((one) => one.includes("started 1 agent here")))
  for (let n = 0; n < 2; n++) expect(await startAgent(eve, "eve-ant")).toBeString()
}, 60_000)

test("so many agents are at work at once and the next waits its turn, but not for the person", async () => {
  await again({ agents_at_once: 1 })
  script("eve-slow", [{ hang: "Thinking" }])
  script("eve-next", ["Done at last."])
  script("eve-mine", ["At once."])
  await make(eve, "first", starts("eve-slow"), {}, withAgent)
  await make(eve, "second", starts("eve-next"), {}, withAgent)
  await run(eve, "first")
  await all(eve, "first", "succeeded", 1)
  await until(async () => requests.some((one) => textOf(one).includes("eve-slow")))
  const { id } = await run(eve, "second")
  await all(eve, "second", "succeeded", 1)
  const next = (await eve.ask("GET", `/api/runs/${id}`)).body.output as string
  await stands(eve, await startAgent(eve, "eve-mine"), "done")
  expect(requests.some((one) => textOf(one).includes("eve-next"))).toBe(false)
  expect((await stands(eve, next, "working")).status.state).toBe("working")
  release()
  await stands(eve, next, "done")
  await until(async () => (await alerts(eve)).some((one) => one.startsWith("1 agent may be at")))
}, 60_000)

test("agents make so many jobs that start by themselves; the person's own are not among them", async () => {
  const hal = as("account-hal-88", true)
  await again({ agent_jobs: 1 })
  await allow(hal, ["create_job", "add_trigger"])
  await make(hal, "one", "return 1")
  await make(hal, "two", "return 1")
  const event = { kind: "event", config: { event: "agent_idle" } }
  script("ivy-climbs", [
    uses("add_trigger", { job: "one", ...event }),
    uses("add_trigger", { job: "two", ...event }),
    "Climbed.",
  ])
  const agent = await startAgent(hal, "ivy-climbs")
  await stands(hal, agent, "done")
  expect(await said(hal, agent)).toContain("Agents may have 1 job here that start by themselves")
  const triggers = async (job: string) =>
    (await hal.ask("GET", `/api/jobs/${job}`)).body.job.triggers.length
  expect([await triggers("one"), await triggers("two")]).toEqual([1, 0])
  expect((await hal.ask("POST", "/api/jobs/two/triggers", event)).status).toBe(200)
}, 60_000)

test("without anybody to report to, the log says it, and nothing of what the machine holds", async () => {
  await cut()
  deploy({ METER_OF: "PlainMeter", LIMITS: JSON.stringify({ runs: 0 }) })
  await start()
  // One of its own: a limit is told once a day, and another's schedule may have reached it before.
  const kit = as("account-kit-9", true)
  await make(kit, "mirror", `return 1`)
  expect((await run(kit, "mirror")).no).toContain("0 runs of jobs today")
  const line = await until(async () =>
    complained()
      .split("\n")
      .find((one) => one.includes('"limit":"runs"')),
  )
  expect(line).toContain('"most":0')
  expect(line).not.toContain("mirror")
}, 60_000)

test("strangers' knocks at jobs' own checks spend a part of their own, and leave each webhook and who is known theirs", () => {
  const { limits, told, clock } = counting({ cpu_minutes: 1, check_minutes: 0.04 })
  let n = 0
  const at = (job: string, who: "new" | "known") => `check:${who}:m1:${job}:code:1`
  const knock = (job: string, who: "new" | "known", ms: number) => {
    const isolate = at(job, who)
    const id = `k${n++}`
    if (limits.check(isolate)) return false
    limits.begins(id, isolate, 500)
    limits.over(id)
    limits.measured(isolate, ms)
    return true
  }
  const many = (job: string, who: "new" | "known") => {
    let times = 0
    while (times < 100 && knock(job, who, 100)) times++
    return times
  }
  // Of 2,400 ms strangers have a quarter at one webhook, and a half at all.
  expect(many("harbor", "new")).toBe(6)
  expect(many("reef", "new")).toBe(6)
  expect(many("tide", "new")).toBe(0)
  // Who was let in lately goes on at each of them, up to a half of it at one.
  expect(many("harbor", "known")).toBe(6)
  expect(knock("reef", "known", 100)).toBe(true)
  expect(told.map((one) => one.limit)).toEqual(["check_minutes"])
  expect(told[0]!.why).toContain("webhooks with a key too")
  // And all else is as if there had been none.
  limits.begins("run", "job:m1:job", 59_900)
  limits.over("run")
  limits.measured("job:m1:job", 59_900)
  expect(limits.may("compute")).toBeNull()
  clock.now += 12 * 3600_000
  expect(limits.check(at("tide", "new"))).toBeNull()
})

const does = (whose: string, what: string) =>
  fetch(base, { headers: { "x-test-account": whose, "x-test-does": what } })
const scripted = (n: number) => `import { Effect } from "effect"
import { Script } from "throne"
export default Script.make("many-${n}", { run: () => Effect.succeed(${n}) })`

test("so many new scripts are loaded in a day, however many are asked for at once, and what is loaded goes on", async () => {
  const kim = as("account-kim-101", true)
  await again({})
  // One that was saved another day, and isn't loaded today.
  expect(
    (await kim.tool("create_job", { name: "old", code: scripted(99).replace("many-99", "old") }))
      .isError,
  ).toBe(false)
  await cut()
  for (const table of ["limits_days", "limits_loads"])
    changeWith(table, `UPDATE ${table} SET day=day-1`)
  deploy({ LIMITS: JSON.stringify({ isolates: 4 }) })
  await start()
  const saved = await Promise.all(
    Array.from({ length: 8 }, (_, n) =>
      kim.tool("create_job", { name: `many-${n}`, code: scripted(n) }),
    ),
  )
  const sentence = "This throne has loaded 4 new scripts today, which is as many as it may"
  const good = saved.flatMap((one, n) => (one.text.includes('"ok": true') ? [n] : []))
  const no = saved.flatMap((one, n) => (one.text.includes(sentence) ? [n] : []))
  expect([good.length, no.length]).toEqual([4, 4])
  await until(async () => (await alerts(kim)).some((one) => one.startsWith(sentence)))
  // What was loaded today runs on; the old one waits for the next day.
  await run(kim, `many-${good[0]}`)
  await all(kim, `many-${good[0]}`, "succeeded", 1)
  await run(kim, "old")
  await until(async () => onDisk("job_flows").some((one) => one.held_for === "isolates"))
  // And the loaded one isn't held up by it.
  await run(kim, `many-${good[1]}`)
  await all(kim, `many-${good[1]}`, "succeeded", 1)
  await cut()
  for (const table of ["limits_days", "limits_loads"])
    changeWith(table, `UPDATE ${table} SET day=day-1`)
  changeWith("cloud_sessions", "UPDATE job_flows SET wake_at=0 WHERE held_for='isolates'")
  await start()
  await all(kim, "old", "succeeded", 1)
  // Nor is one that was refused broken.
  await run(kim, `many-${no[0]}`)
  await all(kim, `many-${no[0]}`, "succeeded", 1)
}, 90_000)

test("so many requests go out in a day; what is due then waits, and a webhook says until when", async () => {
  const lee = as("account-lee-102", true)
  await again({ requests_day: 5 })
  let came = 0
  hosts.set("reef.example", () => (came++, new Response("ok")))
  await make(
    lee,
    "trawl",
    `return yield* Effect.promise(() => Promise.all(Array.from({ length: 12 }, () =>
      fetch("https://reef.example/").then(async (one) => one.status === 200 ? "ok" : one.status + " " + await one.text()))))`,
  )
  const { webhook } = JSON.parse(
    (await lee.tool("add_trigger", { job: "trawl", kind: "webhook" })).text,
  )
  // One that is under way as the day's requests are used up.
  await make(
    lee,
    "later",
    `yield* sleep("3 seconds")
     return yield* Effect.promise(() => fetch("https://reef.example/").then((one) => one.status))`,
  )
  await run(lee, "later")
  await all(lee, "later", "waiting", 1)
  const { id } = await run(lee, "trawl")
  await all(lee, "trawl", "succeeded", 1)
  const { output } = (await lee.ask("GET", `/api/runs/${id}`)).body
  const sentence =
    "This throne has made 5 requests to the internet today, which is as many as it may. It goes on at 00:00 UTC."
  expect(output.filter((one: string) => one === "ok")).toHaveLength(5)
  expect(output.filter((one: string) => one === `429 throne: ${sentence}`)).toHaveLength(7)
  expect(came).toBe(5)
  await until(async () => (await alerts(lee)).includes(sentence))
  // What is due waits, and doesn't begin to fail.
  await until(async () => onDisk("job_flows").some((one) => one.held_for === "requests_day"))
  expect((await runs(lee, "later")).filter((one) => one.status === "failed")).toEqual([])
  const knocked = await fetch(`${base}${webhook.path}`, {
    method: "POST",
    headers: { authorization: `Bearer ${webhook.key}` },
    body: "{}",
  })
  expect(knocked.status).toBe(429)
  const left = 86_400 - ((Date.now() / 1000) % 86_400)
  expect(Math.abs(Number(knocked.headers.get("retry-after")) - left)).toBeLessThan(5)
  // What an agent reads of the web is one of them.
  await allow(lee, ["web_fetch"])
  script("lantern", [uses("web_fetch", { url: "https://news.example.org/" }), "Read."])
  const agent = await startAgent(lee, "lantern")
  await stands(lee, agent, "done")
  expect(await said(lee, agent)).toContain(sentence)
}, 60_000)

test("a host that was reached is in no table and no line of the log", async () => {
  const pat = as("account-pat-106", true)
  await again({})
  // Put together as it runs, so that it is in no code that is kept.
  const name = ["quux", "zzyzx"].join("-") + ".example"
  let came = 0
  hosts.set(name, () => (came++, new Response("ok")))
  await make(
    pat,
    "quiet",
    `return yield* Effect.promise(() => fetch("https://" + ["quux", "zzyzx"].join("-") + ".example/").then((one) => one.status))`,
  )
  await run(pat, "quiet")
  await all(pat, "quiet", "succeeded", 1)
  expect(came).toBe(1)
  expect(everyRow()).toContain("quiet")
  expect(everyRow()).not.toContain("quux-zzyzx")
  expect(printed() + complained()).not.toContain("quux-zzyzx")
}, 60_000)

test("a script's request says nothing of who asks, and nothing of the machine's reaches the cloud's own hosts", async () => {
  const mo = as("account-mo-103", true)
  await cut()
  deploy({
    LIMITS: "{}",
    OWN_HOSTS: "*.ours.example, more.example",
    OWN_PUBLIC: "more.example/terms, more.example/static/*",
  })
  await start()
  let heard: Headers | undefined
  hosts.set("echo.example", (request) => ((heard = request.headers), new Response("ok")))
  for (const host of ["ours.example", "auth.ours.example", "more.example"])
    hosts.set(host, () => new Response("there", { status: 202 }))
  const machine = await idOf("account-mo-103")
  const other = "0".repeat(64)
  const mark = "a".repeat(20)
  await make(
    mo,
    "asker",
    `return yield* Effect.promise(async () => {
      await fetch("https://echo.example/", { headers: {
        "x-real-ip": "203.0.113.9", "cf-connecting-ip": "203.0.113.9", "cf-worker": "w",
        "X-Forwarded-For": "203.0.113.9", "x-forwarded-host": "h", "true-client-ip": "203.0.113.9",
        forwarded: "for=203.0.113.9", "throne-caller": "c", "throne-machine": "m",
        "cf-access-client-id": "theirs", authorization: "Bearer theirs" } })
      return Promise.all(${JSON.stringify([
        "https://ours.example/",
        "https://auth.ours.example/api",
        "https://ours.example/sky-abc123/mcp",
        "https://ours.example/desk-xyz987/mcp",
        "https://AUTH.OURS.EXAMPLE./api",
        "https://more.example/",
        `https://auth.ours.example/page-files/${other}-${mark}/a/b/c`,
        `https://auth.ours.example/page-files/${machine}-${mark}/a/b/c`,
        `https://auth.ours.example/hooks/jobs/trg_abc/${other}-${mark}`,
        "https://more.example/terms",
        "https://more.example/static/a.css",
        "https://more.example/terms/more",
      ])}.map((to) => fetch(to).then((one) => one.status)).concat(
        fetch("https://more.example/terms", { method: "POST" }).then((one) => one.status)))
    })`,
  )
  const { id } = await run(mo, "asker")
  await all(mo, "asker", "succeeded", 1)
  expect((await mo.ask("GET", `/api/runs/${id}`)).body.output).toEqual([
    403, 403, 403, 403, 403, 403, 403, 202, 202, 202, 202, 403, 403,
  ])
  // A connected server pointed back at the machine cannot call its own MCP either.
  for (const path of ["/sky-abc123/mcp", "/desk-xyz987/mcp"]) {
    const server = await mo.ask("PUT", "/api/gateway/servers/self", {
      name: "self",
      description: "",
      url: `https://ours.example${path}`,
      enabled: true,
      auth: "none",
      mode: "shared",
    })
    expect(server.status).toBe(200)
    const result = await mo.tool("call_gateway_tool", {
      id: "self",
      tool: "inbox_answer",
      arguments: { ask_id: "aask_example", choice: "allow" },
    })
    expect(result.isError).toBe(true)
  }
  // What an agent reads is held the same.
  await allow(mo, ["web_fetch"])
  script("spyglass", [uses("web_fetch", { url: "https://more.example/account" }), "Looked."])
  const agent = await startAgent(mo, "spyglass")
  await stands(mo, agent, "done")
  expect(await said(mo, agent)).toContain("of the cloud's own is not reached from here")
  expect(Object.fromEntries(heard!)).toMatchObject({
    "cf-access-client-id": "theirs",
    authorization: "Bearer theirs",
  })
  for (const header of [
    "x-real-ip",
    "true-client-ip",
    "forwarded",
    "throne-caller",
    "throne-machine",
    "x-forwarded-host",
  ])
    expect([header, heard!.get(header)]).toEqual([header, null])
  expect(heard!.get("cf-worker")).not.toBe("w")
}, 60_000)

test("switched off, whole or its way out alone, what runs reaches nobody from then on", async () => {
  await again({})
  for (const [whose, host, off, on] of [
    ["account-nia-104", "drum.example", "rest", "go"],
    ["account-oz-105", "gong.example", "net-off", "net-on"],
  ] as const) {
    // Each its own: the first goes on with its run once it is switched on again.
    let came = 0
    hosts.set(host, () => (came++, new Response("ok")))
    const who = as(whose, true)
    await make(
      who,
      "drum",
      `return yield* Effect.promise(async () => {
      for (let n = 0; n < 300; n++) {
        await fetch("https://${host}/").catch(() => undefined)
        await new Promise((done) => setTimeout(done, 100))
      }
    })`,
    )
    await run(who, "drum")
    await until(async () => came > 3)
    const began = Date.now()
    expect((await does(whose, off)).status).toBe(200)
    console.log(`${off} took ${Date.now() - began} ms`)
    const then = came
    await Bun.sleep(1500)
    expect(came).toBe(then)
    expect((await does(whose, on)).status).toBe(200)
  }
}, 60_000)

test("a socket that a script has open ends with its way out, and so does what is streamed to it", async () => {
  await again({})
  const rex = as("account-rex-107", true)
  const wire = { words: 0, open: false }
  sockets.set("wire.example", wire)
  let streaming = false
  let ended = false
  hosts.set("tap.example", (request) => {
    streaming = true
    request.signal.addEventListener("abort", () => (ended = true))
    return new Response(
      new ReadableStream({
        async pull(into) {
          await Bun.sleep(100)
          into.enqueue(new TextEncoder().encode("x"))
        },
        cancel: () => void (ended = true),
      }),
    )
  })
  await make(
    rex,
    "line",
    `return yield* Effect.promise(async () => {
      const got: any = await fetch("https://wire.example/", { headers: { upgrade: "websocket" } })
      got.webSocket.accept()
      const tap = await fetch("https://tap.example/")
      void tap.text().catch(() => undefined)
      for (let n = 0; n < 300; n++) {
        got.webSocket.send("word")
        await new Promise((done) => setTimeout(done, 100))
      }
    })`,
  )
  await run(rex, "line")
  await until(async () => wire.words > 3 && streaming)
  expect((await does("account-rex-107", "net-off")).status).toBe(200)
  await until(async () => !wire.open && ended, 5000).catch(() => {
    throw new Error(`socket open: ${wire.open}, stream ended: ${ended}, words ${wire.words}`)
  })
  const words = wire.words
  await Bun.sleep(1000)
  expect(wire.words).toBe(words)
}, 60_000)

test("a guard that is begun anew ends nothing that is open, and the cut that comes right after does", async () => {
  await again({})
  const sam = as("account-sam-108", true)
  // A script with a socket goes on though its machine is begun anew, so what ends it is a cut alone.
  const wire = { words: 0, open: false }
  sockets.set("vat.example", wire)
  await make(
    sam,
    "sip",
    `return yield* Effect.promise(async () => {
      const got: any = await fetch("https://vat.example/", { headers: { upgrade: "websocket" } })
      got.webSocket.accept()
      for (let n = 0; n < 300; n++) {
        got.webSocket.send("word")
        await new Promise((done) => setTimeout(done, 100))
      }
    })`,
  )
  await run(sam, "sip")
  await until(async () => wire.words > 5)
  expect((await does("account-sam-108", "crash")).status).toBe(200)
  const then = wire.words
  await Bun.sleep(2000)
  expect(wire.open).toBe(true)
  expect(wire.words).toBeGreaterThan(then + 5)
  const began = Date.now()
  expect((await does("account-sam-108", "net-off")).status).toBe(200)
  await until(async () => !wire.open, 3000)
  console.log(`the cut arrived after ${Date.now() - began} ms`)
}, 60_000)

test("simultaneous runs reserve each place only once, even without a meter", async () => {
  for (const places of [1, 5]) {
    const { limits } = counting({ containers_at_once: places, container_minutes: 600 })
    const results = await Promise.all(
      Array.from({ length: places + 1 }, (_, n) => limits.boxOpens(`job-${n}`)),
    )
    expect(results.filter((one) => "id" in one)).toHaveLength(places)
    expect(results).toContainEqual(
      expect.objectContaining({ limit: "containers_at_once", soon: true }),
    )
  }
})

test("a missing reservation method cannot admit a run that needs a reservation", async () => {
  const { limits } = metered({ limits: { container_room: 1 }, since: 0, until: null })
  expect(await limits.boxOpens("one")).toMatchObject({ limit: "container_minutes", soon: true })
})

test("a lifetime allowance stays spent when old container records expire", async () => {
  const it = metered({ limits: { container_minutes: 60 }, since: 0, until: null })
  for (const name of ["a", "b"]) {
    const box = await it.limits.boxOpens(name)
    if ("limit" in box) throw new Error(box.why)
    it.clock.now += minutes(30)
    it.limits.boxEnded(box.id)
  }
  it.clock.now += minutes(401 * 24 * 60)
  await it.limits.tellBoxes()
  expect(it.kept.sql.exec("SELECT id FROM limits_boxes").toArray()).toEqual([])
  expect(await it.limits.mayBox()).toMatchObject({ limit: "container_minutes" })
  it.meter.terms = {
    limits: { container_minutes: 60 },
    since: it.clock.now,
    until: it.clock.now + minutes(30 * 24 * 60),
  }
  expect(await it.limits.mayBox()).toBeNull()
})

test("a restart while reserving room cannot turn a pending request into permission", async () => {
  const kept = storage()
  const asking = Promise.withResolvers<void>()
  const answer = Promise.withResolvers<string | null>()
  const meter = {
    containers: async () => ({ limits: { container_room: 1 }, since: 0, until: null }),
    containing: async () => {
      asking.resolve()
      return answer.promise
    },
  }
  const before = counting({}, kept, meter).limits
  const one = before.boxOpens("job")
  await asking.promise
  const pending = before.boxesOpen()[0]!
  expect(before.boxStands(pending.id)).toBe(false)
  expect(await before.boxOpens("job")).toMatchObject({ soon: true })
  const after = counting({}, kept, { ...meter, containing: async () => "full" }).limits
  expect(await after.boxOpens("job")).toMatchObject({ why: "full" })
  answer.resolve(null)
  await one
  expect(after.boxStands(pending.id)).toBe(false)
})
