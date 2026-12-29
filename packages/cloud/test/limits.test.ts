// What one machine may compute, ask for and keep (src/limits.ts): the counting by a clock of the
// test's own, and the whole of it on Cloudflare's runtime, with a deployment that allows little.
import { Database } from "bun:sqlite"
import { expect, test } from "bun:test"
import { careful, Limits, mostOf, type Reached } from "../src/limits.ts"
import { nextOf, shortestOf } from "../../server/src/jobs/store.ts"
import { allow, start as startAgent, stands, said, until, uses } from "./agent.ts"
import { meter, script, vars } from "./outside.ts"
import {
  as,
  base,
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
  const limits = new Limits(
    kept,
    { LIMITS: JSON.stringify(most), METER },
    "m1",
    async (one) => void told.push(one),
    () => clock.now,
  )
  return { limits, told, clock, kept }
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

test("what computes counts whole until it is over, then as long as it took, then as it is measured", () => {
  const { limits, clock } = counting({ cpu_minutes: 1 })
  const left = () => limits.may("compute") === null
  // Cut off, and never heard of again: all it may have used.
  limits.begins("a", "i", 60_000)
  expect(left()).toBe(false)
  clock.now += 50_000
  limits.over("a")
  expect(left()).toBe(true)
  limits.begins("b", "i", 10_000)
  expect(left()).toBe(false)
  clock.now += 90_000
  limits.over("b")
  expect(left()).toBe(false)
  // It waited for most of that time. Which of the two it was makes no difference.
  limits.measured("i", 900)
  limits.measured("another", 100)
  expect(left()).toBe(true)
  limits.measured("i", 0)
  limits.measured("i", 100)
  // What it called of itself beside is added.
  limits.measured("i", 58_800)
  expect(left()).toBe(true)
  limits.measured("i", 200)
  expect(left()).toBe(false)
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

const make = async (who: Who, name: string, body: string, more: object = {}) => {
  const { isError, text } = await who.tool("create_job", {
    name,
    code: `import { Effect } from "effect"
import { Script, sleep, Step } from "throne"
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
  expect((await runs(ann, "tide")).filter((one) => one.status === "queued")).toHaveLength(3)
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
  changeWith("cloud_sessions", `UPDATE job_flows SET held_ms=${hour} WHERE run='${held.id}'`)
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
     yield* sleep("3 seconds")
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
  await until(async () => onDisk("job_flows").some((one) => one.held_for === "more"))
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
  expect(steps).toBe(2)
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
  expect((await di.tool("create_doc", { title: "More" })).text).toContain("This throne is full")
  expect((await run(di, "clock")).no).toContain("This throne is full")
  await until(async () => (await alerts(di)).some((one) => one.startsWith("This throne is full")))
  // A run that is under way keeps no more either.
  await cut()
  await again({ storage_mb: 5000 })
  await make(
    di,
    "dredge",
    `yield* sleep("3 seconds")
     return yield* Step.run("big", Effect.sync(() => "x".repeat(10000)))`,
  )
  const { id } = await run(di, "dredge")
  await all(di, "dredge", "waiting", 1)
  await again({ storage_mb: 6 })
  await until(async () => onDisk("job_flows").some((one) => one.held_for === "more"))
  // What is there is read, and taken away.
  expect((await di.ask("GET", "/api/jobs")).status).toBe(200)
  for (let one = 0; one < 3; one++)
    expect((await di.tool("delete_file", { path: `sand-${one}.txt` })).isError).toBe(false)
  expect((await put(20)).status).toBe(200)
  // It looks again by itself, and as the machine starts.
  await again({ storage_mb: 6 })
  await until(async () => (await di.ask("GET", `/api/runs/${id}`)).body.run.status === "succeeded")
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
      ])
        said.push(await Promise.resolve().then(way).then(() => "called", () => "no"))
      return said
    })`,
  )
  const { id } = await run(di, "mirror")
  await all(di, "mirror", "succeeded", 1)
  expect((await di.ask("GET", `/api/runs/${id}`)).body.output).toEqual(["no", "no", "no", "no"])
}, 60_000)

test("without anybody to report to, the log says it, and nothing of what the machine holds", async () => {
  await cut()
  deploy({ METER_OF: "PlainMeter", LIMITS: JSON.stringify({ runs: 0 }) })
  await start()
  expect((await run(di, "mirror")).no).toContain("0 runs of jobs today")
  const line = await until(async () =>
    complained()
      .split("\n")
      .find((one) => one.includes('"limit":"runs"')),
  )
  expect(line).toContain('"most":0')
  expect(line).not.toContain("mirror")
}, 60_000)
