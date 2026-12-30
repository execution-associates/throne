// Service jobs with real processes, over the tools an agent has: what starts
// them, sees them fail, puts a bad update back, and leaves nothing behind.
import { afterAll, beforeAll, expect, test } from "bun:test"
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { type Harness, harness } from "../../chat/server/test/helpers.ts"
import { jobActions } from "../src/jobs/api.ts"
import { JobRunner } from "../src/jobs/runner.ts"
import { Services, type ServiceTimes } from "../src/jobs/services.ts"
import { JobStore, type RunSummary } from "../src/jobs/store.ts"
import { migrateThrone } from "../src/schema.ts"

let h: Harness
let store: JobStore
let runner: JobRunner
let services: Services
let sdk: ReturnType<typeof Bun.serve>
let clock: ReturnType<typeof setInterval>
let held = true
const told: RunSummary[] = []
const pushed: Array<{ to: string; id: string; text: string }> = []
const secretValue = "s3cr3t-value-77c"
const times: Partial<ServiceTimes> = {
  probeMs: 200,
  probeTimeoutMs: 400,
  startMs: 20_000,
  steadyMs: 2000,
  firstBackoffMs: 50,
  mostBackoffMs: 400,
  stopMs: 1000,
}
const make = () =>
  new Services({
    store,
    runner,
    root: join(h.dir, "services"),
    held: () => held,
    failing: async (run) => void told.push(run),
    times,
  })

beforeAll(async () => {
  h = await harness()
  await migrateThrone(h.store.db)
  store = new JobStore(h.store.db)
  sdk = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (request) =>
      runner.serveSdk(request, new URL(request.url).pathname.slice("/api/job-sdk/".length)),
  })
  runner = new JobRunner({
    store,
    root: join(h.dir, "jobs"),
    localUrl: async () => `http://127.0.0.1:${sdk.port}`,
    secrets: {
      values: async (names) => ({
        values: Object.fromEntries(
          names.filter((name) => name === "KEY").map((name) => [name, secretValue]),
        ),
        missing: Object.fromEntries(
          names.filter((name) => name !== "KEY").map((name) => [name, "no such secret"]),
        ),
      }),
    },
    push: async (to, item) => void pushed.push({ to, id: item.id!, text: item.text }),
    sendToBot: async (bot) => ({ bot, sent: true }),
    createAgent: async () => ({ address: "t1" }),
    agentIdle: () => true,
  })
  services = make()
  clock = setInterval(() => void services.tick(), 25)
})
afterAll(async () => {
  clearInterval(clock)
  await services.close()
  void sdk.stop(true)
  await h.close()
})

const act = async <T = any>(name: string, args: Record<string, unknown>): Promise<T> => {
  const actions = jobActions({
    store,
    runner,
    services,
    bind: async (given) =>
      Object.fromEntries(Object.entries(given).map(([as, ref]) => [as, String(ref)])),
  })
  return (await (actions.find((one) => one.name === name)!.run as (args: unknown) => unknown)(
    args,
  )) as T
}
const until = async (what: string, look: () => unknown, ms = 60_000) => {
  for (const end = Date.now() + ms; Date.now() < end; await Bun.sleep(25)) {
    if (await look()) return
  }
  throw new Error(`never: ${what}`)
}
const view = async (job: string) => (await act("get_job", { job })).job.service
const gone = (pid: number) => {
  try {
    process.kill(pid, 0)
    return false
  } catch {
    return true
  }
}

/** What a service is, said short: what it does as it starts, then going on. */
const program = (name: string, does: string, head = "") => `import { Effect } from "effect"
import { Service } from "throne"
${head}
export default Service.make(${JSON.stringify(name)}, { run: Effect.andThen(Effect.sync(() => {
${does}
}), Effect.never) })
`

const web = `import { Database } from "bun:sqlite"
import { Effect } from "effect"
import { Service } from "throne"
import { ready, word } from "./word.ts"
let db: Database
let ill = false
export default Service.make("notes", {
  run: Effect.andThen(Effect.sync(() => {
    ready()
    db = new Database(process.env.STATE_DIR + "/notes.db")
    db.exec("create table if not exists notes (text)")
  }), Effect.never),
  async fetch(request) {
    const { pathname } = new URL(request.url)
    if (pathname === "/healthz") return ill || !db ? new Response("ill", { status: 500 }) : new Response("ok")
    if (pathname === "/crash") { setTimeout(() => { throw new Error("it broke " + process.env.KEY) }); return new Response("bye") }
    if (pathname === "/hang") { ill = true; return new Response("hung") }
    if (pathname === "/pid") return new Response(String(process.pid))
    if (request.method === "POST") db.run("insert into notes values (?)", [await request.text()])
    return Response.json({ word, notes: db.query("select text from notes").all() })
  },
})
`
const words = `export const word: string = "one"
export const ready = (): void => {}
`

test("a service is served, keeps its data, and comes back from a crash and a hang", async () => {
  const make = () =>
    act("create_job", {
      name: "notes",
      files: { "main.ts": web, "word.ts": words },
      service: { port: "auto" },
      settings: { secrets: ["KEY"] },
    })
  let made = await make()
  // Another of the suite's processes can take the port it was given before it does. It then
  // starts again on another, rightly, but its restarts are counted here: begin afresh.
  for (let i = 0; i < 3 && /port \d+ in use/.test(made.job.service.last_exit ?? ""); i++) {
    await act("update_job", { job: "notes", enabled: false })
    await until("it to stop", async () => (await view("notes")).state === "stopped")
    await act("delete_job", { job: "notes" })
    made = await make()
  }
  expect(made.unhealthy).toBeUndefined()
  expect(made.job.service).toMatchObject({ state: "healthy", restarts: 0, last_exit: null })
  const { port } = made.job.service
  const ask = async (path: string, body?: string) =>
    (
      await fetch(
        `http://127.0.0.1:${port}${path}`,
        body === undefined ? {} : { method: "POST", body },
      )
    ).text()
  await ask("/", "first")

  await ask("/crash")
  await until("a second start", async () => (await view("notes")).restarts === 1)
  await until("health again", async () => (await view("notes")).state === "healthy")
  const crashed = await view("notes")
  expect(crashed.port).toBe(port)
  // The secret it threw is nowhere throne keeps.
  expect(crashed.last_exit).toContain("it broke ••••")
  const runs = await store.runs({ job: "notes" })
  expect(runs.map((run) => run.status)).toEqual(["running", "failed"])
  expect(await store.readLog(runs[1]!.id, "run")).not.toContain(secretValue)
  expect(await ask("/")).toBe('{"word":"one","notes":[{"text":"first"}]}')

  await ask("/hang")
  await until("a third start", async () => (await view("notes")).restarts === 2)
  await until("health again", async () => (await view("notes")).state === "healthy")
  expect((await view("notes")).last_exit).toContain("/healthz answered 500")

  // An update that comes up, and one that builds but does not: the one before is back.
  const better = { file: "word.ts", old: '"one"', new: '"two"' }
  const updated = await act("update_job", { job: "notes", edits: [better] })
  expect(updated.job).toMatchObject({ revision: 2, service: { state: "healthy", port } })
  expect(await ask("/")).toContain('"word":"two"')
  // The next start has begun, and said nothing yet, by the time the failed one's log is read.
  const settled = services.settled.bind(services)
  services.settled = async (...args) => {
    const how = await settled(...args)
    if (how && !how.ok) {
      const job = await store.must("notes")
      await store.beginRun({
        id: "run_next",
        job,
        revision: job.revision,
        trigger_kind: "service",
        input: null,
      })
    }
    return how
  }
  const bad = await act("update_job", {
    job: "notes",
    edits: [{ file: "word.ts", old: "{}", new: '{ throw new Error("no word today") }' }],
  })
  services.settled = settled
  expect(bad.rolled_back).toMatchObject({ revision: 3, to: 2 })
  expect(bad.rolled_back.log).toContain("no word today")
  // Put back as a new revision: the live one is the newest there is.
  expect(bad.job).toMatchObject({ revision: 4, service: { state: "healthy" } })
  expect(await ask("/")).toContain('"word":"two"')

  // Told apart from a job that runs and ends.
  await expect(act("run_job", { job: "notes" })).rejects.toThrow()
  await expect(
    act("add_trigger", { job: "notes", kind: "schedule", config: { every_seconds: 5 } }),
  ).rejects.toThrow("nothing fires it")
  await expect(act("cancel_run", { run: (await view("notes")).run })).rejects.toThrow("turn it off")
  await expect(act("create_job", { name: "other", code: web, service: { port } })).rejects.toThrow(
    "is notes's",
  )

  const pid = Number(await ask("/pid"))
  await expect(act("delete_job", { job: "notes" })).rejects.toThrow("turn it off first")
  await act("update_job", { job: "notes", enabled: false })
  await until("it to stop", async () => (await view("notes")).state === "stopped")
  // A look at how it is and its end come at once: neither writes back what the other has just changed.
  const { id } = await store.must("notes")
  const put = (patch: object, of?: number) =>
    (services as unknown as { put(job: string, patch: object, of?: number): Promise<void> }).put(
      id,
      patch,
      of,
    )
  for (const n of Array.from({ length: 20 }, (_, n) => n)) {
    await put({ last_exit: null, restarts: n })
    await Promise.all([
      put({ state: "healthy" }),
      put({ last_exit: `end ${n}` }),
      put({ restarts: 99 }),
    ])
    expect(await view("notes")).toMatchObject({
      state: "healthy",
      last_exit: `end ${n}`,
      restarts: 99,
    })
    await put({ state: "stopped" })
  }
  // And what a look found is not said of a process that has ended since, or of the next one.
  await put({ state: "starting", pgid: 41 })
  await put({ state: "healthy" }, 41)
  expect((await view("notes")).state).toBe("healthy")
  await put({ state: "backing_off", pgid: null })
  await put({ state: "healthy" }, 41)
  expect((await view("notes")).state).toBe("backing_off")
  await put({ state: "starting", pgid: 42 })
  await put({ state: "unhealthy" }, 41)
  expect((await view("notes")).state).toBe("starting")
  await put({ state: "stopped", pgid: null })
  // Killed with its group: a busy system takes a moment to clear it away.
  await until("its process to be gone", async () => gone(pid))
  expect((await store.runs({ job: "notes" }))[0]).toMatchObject({ status: "cancelled" })
  const on = await act("update_job", { job: "notes", enabled: true })
  expect(on.job.service.state).toBe("healthy")
  expect(await ask("/")).toContain("first")
  await act("update_job", { job: "notes", enabled: false })
  await until("it to stop", async () => (await view("notes")).state === "stopped")
  const data = services.dataDir((await store.must("notes")).id)
  expect(existsSync(join(data, "notes.db"))).toBe(true)
  await act("delete_job", { job: "notes" })
  expect(existsSync(data)).toBe(false)
}, 180_000)

test("a job's loop runs on as a service, its steps and pushes with it, and takes its children along", async () => {
  const out = join(h.dir, "loop.txt")
  const made = await act("create_job", {
    name: "loop",
    code: `import { Effect, Redacted } from "effect"
import { push, Run, secret, self, Service, sleep, Step } from "throne"
export default Service.make("loop", {
  run: Effect.gen(function* () {
    const { out } = (yield* Run).input as { out: string }
    const key = Redacted.value(yield* secret("KEY"))
    const { job } = yield* self
    const child = Bun.spawn(["sleep", "600"])
    for (let n = 0; ; n++) {
      const kept = yield* Step.run("same name", Effect.succeed(n))
      if (kept < 3) yield* push("OUT", { text: "tick " + kept })
      yield* Effect.promise(() => Bun.write(out, [kept, child.pid, process.pid, key.length, job].join(" ")))
      yield* sleep("20 millis")
    }
  }),
})
`,
    service: {},
    settings: { secrets: ["KEY"], input: { out }, hooks: { OUT: "src_1" } },
  })
  expect(made.job.service).toMatchObject({ state: "healthy", port: null })
  // It is healthy before its first write, and one can be read half done: the last whole one counts.
  let whole: string[] = []
  const read = () => {
    const got = existsSync(out) ? readFileSync(out, "utf8").split(" ") : []
    if (got.length === 5) whole = got
    return whole
  }
  await until("steps past the first", () => Number(read()[0]) > 5)
  expect(read().slice(3)).toEqual([String(secretValue.length), "loop"])
  expect(pushed.map((one) => one.text)).toEqual(["tick 0", "tick 1", "tick 2"])
  expect(new Set(pushed.map((one) => one.id)).size).toBe(3)
  // Nothing of its steps is kept: it would grow for as long as it runs.
  expect(await store.steps(made.job.service.run)).toEqual([])

  const [, child, pid] = read().map(Number)
  await act("restart_service", { job: "loop" })
  expect(gone(child!) && gone(pid!)).toBe(true)

  // Killed from outside, its child goes too, and it starts again.
  await until("a new process", () => Number(read()[2]) !== pid)
  const [, orphan, second] = read().map(Number)
  process.kill(second!, "SIGKILL")
  await until("another", () => Number(read()[2]) !== second)
  expect(gone(orphan!)).toBe(true)

  // The throne that runs them loses its lease: it stops them, and one that takes it starts them once.
  const last = Number(read()[2])
  held = false
  await until("it to stop", () => gone(last))
  held = true
  await until("it to start", () => Number(read()[2]) !== last)
  const live = (await store.live()).filter((run) => run.job === "loop")
  expect(live).toHaveLength(1)

  // A throne that died left a run going: the next one ends it and starts its own.
  await services.close()
  await store.db.run(
    "UPDATE job_runs SET ended_at = NULL, status = 'running' WHERE id = ?",
    live[0]!.id,
  )
  services = make()
  await until("the next throne's start", async () => {
    const now = (await store.live()).filter((run) => run.job === "loop")
    return now.length === 1 && now[0]!.id !== live[0]!.id
  })
  await act("update_job", { job: "loop", enabled: false })
  await until("it to stop", async () => (await view("loop")).state === "stopped")
}, 180_000)

test("a service that rests for longer than a timer can wait does its work once", async () => {
  const out = join(mkdtempSync(join(tmpdir(), "throne-rests-")), "times")
  const made = await act("create_job", {
    name: "rests",
    code: `import { appendFileSync } from "node:fs"
import { Effect } from "effect"
import { Service, sleep } from "throne"
export default Service.make("rests", {
  run: Effect.forever(Effect.andThen(
    Effect.sync(() => appendFileSync(${JSON.stringify(out)}, "x")),
    sleep("30 days"),
  )),
})
`,
    service: {},
  })
  expect(made.job.service).toMatchObject({ state: "healthy" })
  await until("its work", () => existsSync(out))
  await Bun.sleep(300)
  expect(readFileSync(out, "utf8")).toBe("x")
  await act("update_job", { job: "rests", enabled: false })
}, 60_000)

test("one that keeps failing waits longer, is told of once, and recovers when mended", async () => {
  const flag = join(h.dir, "mended")
  told.length = 0
  const made = await act("create_job", {
    name: "flaky",
    // Its health is asked for: staying up a while would pass for health on a
    // machine so busy that the script is still loading by then.
    code: `import { Effect } from "effect"
import { Service } from "throne"
import { existsSync } from "node:fs"
const mended = () => existsSync(${JSON.stringify(flag)})
export default Service.make("flaky", {
  run: Effect.andThen(Effect.sync(() => {
    if (!mended()) throw new Error("not yet")
  }), Effect.never),
  fetch: () => new Response("", { status: mended() ? 200 : 503 }),
})
`,
    service: { port: "auto" },
  })
  expect(made.unhealthy.error).toContain("not yet")
  await until("failing", async () => (await view("flaky")).state === "failing")
  await until("more starts", async () => (await view("flaky")).restarts >= 7)
  expect(told.filter((run) => run.job === "flaky")).toHaveLength(1)
  writeFileSync(flag, "")
  await until("health", async () => (await view("flaky")).state === "healthy")
  await act("update_job", { job: "flaky", enabled: false })

  const lost = await act("create_job", {
    name: "keyless",
    code: program("keyless", ""),
    service: {},
    settings: { secrets: ["NOPE"] },
  })
  expect(lost.unhealthy.error).toContain("secret NOPE: no such secret")
  await act("update_job", { job: "keyless", enabled: false })
}, 180_000)

test("a lease lost during a start, a child that leaves its group, and a start that throws", async () => {
  const mark = join(h.dir, "started")
  await act("create_job", {
    name: "slow",
    code: program(
      "slow",
      `appendFileSync(${JSON.stringify(mark)}, process.pid + "\\n")
// It keeps this one's output open, in a session of its own.
Bun.spawn(["setsid", "sleep", "15"], { stdout: "inherit", stderr: "inherit" }).unref()`,
      'import { appendFileSync } from "node:fs"',
    ),
    service: {},
  })
  const pids = () =>
    existsSync(mark) ? readFileSync(mark, "utf8").trim().split("\n").map(Number) : []
  const live = () => pids().filter((pid) => !gone(pid))
  // Stopped in good time, whatever still holds its output.
  const asked = Date.now()
  await act("restart_service", { job: "slow" })
  expect(Date.now() - asked).toBeLessThan(8000)
  // A service counts as started before its script has said so.
  await until("the restarted one to say so", () => live().length > 0)
  expect(live()).toHaveLength(1)

  // The lease goes while a start is held up, and comes back: one runs, not two.
  const serve = runner.serve.bind(runner)
  const gate = Promise.withResolvers<void>()
  const waiting = Promise.withResolvers<void>()
  runner.serve = async (...args) => {
    waiting.resolve()
    await gate.promise
    return serve(...args)
  }
  process.kill(live()[0]!, "SIGKILL")
  await waiting.promise
  held = false
  await Bun.sleep(200)
  gate.resolve()
  runner.serve = serve
  await Bun.sleep(1000)
  await until("none to run", () => live().length === 0)
  held = true
  await until("one to run", () => live().length === 1)
  await Bun.sleep(500)
  expect(live()).toHaveLength(1)

  // A start that throws waits as a failure does, and leaves no run going.
  runner.serve = async () => {
    throw new Error("the database is away")
  }
  const before = (await store.runs({ job: "slow" })).length
  process.kill(live()[0]!, "SIGKILL")
  await until("the failure", async () => (await view("slow")).last_exit === "the database is away")
  await Bun.sleep(1500)
  expect((await store.runs({ job: "slow" })).length - before).toBeLessThan(9)
  runner.serve = serve
  await until("health", async () => (await view("slow")).state === "healthy")
  expect((await store.live()).filter((run) => run.job === "slow")).toHaveLength(1)
  await act("update_job", { job: "slow", enabled: false })
  await until("it to stop", async () => (await view("slow")).state === "stopped")
  expect((await store.live()).filter((run) => run.job === "slow")).toHaveLength(0)
}, 180_000)

test("one that listens beyond this machine is stopped, and restart: never is kept to", async () => {
  if (process.platform === "linux") {
    const made = await act("create_job", {
      name: "wide",
      code: program(
        "wide",
        `Bun.serve({ hostname: "0.0.0.0", port: Number(process.env.PORT), fetch: () => new Response("ok") })`,
      ),
      service: { port: "auto" },
    })
    expect(made.unhealthy.error).toContain("beyond this machine")
    await act("update_job", { job: "wide", enabled: false })
  }
  await act("create_job", {
    name: "once",
    code: `import { Effect } from "effect"
import { Service } from "throne"
export default Service.make("once", { run: Effect.sleep(700) })`,
    service: { restart: "never" },
  })
  await until("its end", async () => (await view("once")).state === "stopped")
  await until(
    "its run's end",
    async () => (await store.runs({ job: "once" }))[0]?.ended_at !== null,
  )
  // And it isn't begun again.
  await Bun.sleep(300)
  expect(await store.runs({ job: "once" })).toMatchObject([{ status: "succeeded" }])

  for (const [service, settings, why] of [
    [{ env: { KEY: "op://a/b/c" } }, {}, "settings.secrets"],
    [{ env: { PORT: "1" } }, {}, "throne's"],
    [{ health: { http: "/x" } }, {}, "needs a port"],
    [{ port: 80 }, {}, "1024"],
    [{}, { timeout_seconds: 5 }, "takes no timeout_seconds"],
  ] as const)
    await expect(act("create_job", { name: "bad", code: "1", service, settings })).rejects.toThrow(
      why,
    )
}, 180_000)
