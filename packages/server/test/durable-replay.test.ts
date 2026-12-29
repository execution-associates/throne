// What a job's replay and retry find again, and how a run is started, stopped and scheduled.
import { expect, test } from "bun:test"
import { sdkFolder, sdkPackage } from "../src/jobs/former-name.ts"
import { readFileSync, rmSync } from "node:fs"
import { join } from "node:path"
import { JobClock } from "../src/jobs/clock.ts"
import {
  h,
  lines,
  jobs,
  runner,
  useDurable,
  eventually,
  ended,
  make,
  script,
  times,
} from "./durable-fixture.ts"

useDurable()

test("a run begun before throne kept its calls' order and places goes on after", async () => {
  const marker = `${h.dir}/upgraded`
  await make(
    "upgraded",
    `    const mark = (name: string) => Step.run(name, now(() => { add(${JSON.stringify(marker)}, name); return name }))
    const before = [yield* mark("one"), yield* mark("one"), ...(yield* Effect.all([mark("a"), mark("b")], wide))]
    yield* sleep("2 seconds")
    const between = yield* mark("one")
    yield* sleep("1 second")
    return [...before, between, yield* mark("one")]`,
  )
  const run = await runner.startRun("upgraded", { trigger_kind: "manual" })
  await eventually(async () => (await jobs.run(run.id))?.status === "waiting")
  await h.store.db.run(
    "UPDATE job_run_steps SET call_id = NULL, began_seq = NULL, ended_seq = NULL WHERE run_id = ?",
    run.id,
  )
  expect((await ended(run.id)).error).toBeNull()
  expect(await jobs.runOutput(run.id)).toEqual(["one", "one", "a", "b", "one", "one"])
  expect(times(marker)).toBe(6)
  expect((await jobs.readLog(run.id, "run")) ?? "").not.toContain("did not ask in time")
}, 180_000)

test("a retry gives a branch that had no answer yet its own, not its neighbour's", async () => {
  // Branch 0 fails while branch 1 is still at its first page, which has branch 0's steps' name.
  const flag = `${h.dir}/pages-ok`
  await make(
    "pages",
    `    const ok = existsSync(${JSON.stringify(flag)})
    return yield* Effect.all([0, 1].map(Effect.fn(function* (i) {
      const one = yield* Step.run("page", Effect.delay(Effect.succeed("b" + i + "p1"), i === 1 && !ok ? 5000 : 0))
      const two = yield* Step.run("page", Effect.succeed("b" + i + "p2"))
      return yield* Step.run("save " + i, now(() => { if (!ok) throw new Error("not yet"); return one + two }))
    })), wide)`,
  )
  const run = await runner.startRun("pages", { trigger_kind: "manual" })
  expect((await ended(run.id)).error).toBe("not yet")
  await Bun.write(flag, "")
  const again = await runner.retry(run.id, "save 0")
  expect((await ended(again.id)).error).toBeNull()
  expect(await jobs.runOutput(again.id)).toEqual(["b0p1b0p2", "b1p1b1p2"])
}, 180_000)

test("a retried run whose steps answer otherwise runs each of its steps once", async () => {
  const marker = `${h.dir}/fresh`
  await make(
    "stale-then-fresh",
    `    const fresh = yield* Step.run("check", now(() => existsSync(${JSON.stringify(marker)})))
    if (!fresh) yield* Step.run("refresh", Effect.succeed(0))
    const page = (n: number) => Step.run("page", now(() => { add(${JSON.stringify(marker)}, n); return n }))
    const one = yield* page(1)
    if (fresh) yield* sleep("1 second")
    const two = yield* page(2)
    yield* Step.run("save", now(() => { if (!fresh) throw new Error("stale") }))
    return [one, two]`,
  )
  const run = await runner.startRun("stale-then-fresh", { trigger_kind: "manual" })
  expect((await ended(run.id)).error).toBe("stale")
  expect(times(marker)).toBe(2)
  const again = await runner.retry(run.id)
  expect((await ended(again.id)).error).toBeNull()
  expect(await jobs.runOutput(again.id)).toEqual([1, 2])
  expect(times(marker)).toBe(4)
  expect((await jobs.readLog(again.id, "run")) ?? "").not.toContain("did not ask in time")
}, 180_000)

test("a retry keeps caught failures that read the same as the one that ended the run", async () => {
  const marker = `${h.dir}/same-words`
  const flag = `${h.dir}/same-words-ok`
  await make(
    "same-words",
    `    class Http extends Schema.TaggedError<Http>()("Http", { status: Schema.Finite }) {}
    for (let tries = 1; ; tries++) {
      const got = yield* Step.run("fetch", { error: Http }, Effect.gen(function* () {
        add(${JSON.stringify(marker)}, "x")
        if (!existsSync(${JSON.stringify(flag)})) return yield* new Http({ status: 500 })
        return tries
      })).pipe(Effect.catchTag("Http", (error) => tries === 3 ? Effect.fail(error) : Effect.succeed(null)))
      if (got !== null) return got
    }`,
  )
  const run = await runner.startRun("same-words", { trigger_kind: "manual" })
  expect((await ended(run.id)).error).toMatch(/^Http/)
  await Bun.write(flag, "")
  const again = await runner.retry(run.id, "fetch#3")
  expect((await ended(again.id)).error).toBeNull()
  expect(await jobs.runOutput(again.id)).toBe(3)
  expect(times(marker)).toBe(4)
}, 180_000)

test("a retry from a step keeps a failure the script went on from, not the one that ended the run", async () => {
  const marker = `${h.dir}/kept-failures`
  const flag = `${h.dir}/fixed`
  await make(
    "went-on",
    `    class Away extends Schema.TaggedError<Away>()("Away", { host: Schema.String, since: Schema.DateFromString }) {}
    const caught = yield* Step.run("caught", { error: Away }, Effect.gen(function* () {
      add(${JSON.stringify(marker)}, "x")
      return yield* new Away({ host: "crm", since: new Date(0) })
    })).pipe(Effect.catchTag("Away", (e) => Effect.succeed([e.host, e.since.getTime(), e instanceof Away])))
    yield* Step.run("next", Effect.succeed(1))
    yield* Step.run("ends it", now(() => { if (!existsSync(${JSON.stringify(flag)})) throw new Error("ended it") }))
    return caught`,
  )
  const run = await runner.startRun("went-on", { trigger_kind: "manual" })
  expect((await ended(run.id)).error).toBe("ended it")
  await Bun.write(flag, "")
  const again = await runner.retry(run.id, "ends it")
  expect((await ended(again.id)).error).toBeNull()
  // The very failure it was, with all it says.
  expect(await jobs.runOutput(again.id)).toEqual(["crm", 0, true])
  expect(times(marker)).toBe(1)
}, 180_000)

test("a branch goes on with its steps while another sleeps", async () => {
  await make(
    "one-sleeps",
    `    yield* Effect.all([
      sleep("3 seconds"),
      Effect.gen(function* () { for (let i = 0; i < 4; i++) yield* Step.run("tick", Effect.succeed(i)) }),
    ], wide)`,
  )
  const run = await runner.startRun("one-sleeps", { trigger_kind: "manual" })
  expect((await ended(run.id)).status).toBe("succeeded")
  const steps = await jobs.steps(run.id)
  const slept = steps.find((one) => one.kind === "sleep")!
  const ticks = steps.filter((one) => one.kind === "step")
  expect(ticks.map((one) => one.output)).toEqual([0, 1, 2, 3])
  expect(Math.max(...ticks.map((one) => one.ended_at!))).toBeLessThan(slept.wake_at!)
}, 180_000)

test("a name said twice, inside a step, or after a caught failure still finds its own answer", async () => {
  await make(
    "names",
    `    const long = "x".repeat(250)
    const give = (name: string, n: number) => Step.run(name, Effect.succeed(n))
    const got = [
      yield* give("save", 1),
      yield* give("save#2", 2),
      yield* give("save", 3),
      yield* give(long, 4),
      yield* give(long, 5),
      yield* Step.run("outer", give("inner", 6)),
      yield* give("inner", 7),
      yield* job("no such job").call(null).pipe(Effect.catchTag("CallError", (error) => Effect.succeed(error.status + ": " + error.message))),
      yield* Step.run("save", now(() => { throw new Error("eight") })).pipe(Effect.catchDefect((error) => Effect.succeed(String(error).includes("eight")))),
      yield* give("save", 9),
    ]
    yield* sleep("1 second")
    return [...got, yield* give("save", 10)]`,
  )
  const run = await runner.startRun("names", { trigger_kind: "manual" })
  expect((await ended(run.id)).error).toBeNull()
  const output = (await jobs.runOutput(run.id)) as unknown[]
  expect(output[7]).toMatch(/^refused: .*no such job/)
  expect(output.toSpliced(7, 1)).toEqual([1, 2, 3, 4, 5, 6, 7, true, 9, 10])
  expect(await jobs.readLog(run.id, "run")).not.toContain("did not ask in time")
}, 180_000)

test("a replay that takes another path says so, and runs nothing again", async () => {
  const marker = `${h.dir}/other-path`
  // One call left out on the replays, one made only on them, and branches after both.
  await make(
    "wanders",
    `    const mark = (name: string) => Step.run(name, now(() => { add(${JSON.stringify(marker)}, name); return name }))
    const first = !existsSync(${JSON.stringify(marker)})
    if (first) yield* mark("only first")
    const kept = [yield* mark("kept")]
    if (!first) yield* mark("only later")
    kept.push(yield* mark("then"), yield* mark("kept"))
    kept.push(...(yield* Effect.all(["a", "b"].map(Effect.fn(function* (i) { return (yield* mark("load")) + (yield* mark(i)) })), wide)))
    yield* sleep("1 second")
    return kept`,
  )
  const run = await runner.startRun("wanders", { trigger_kind: "manual" })
  expect((await ended(run.id)).status).toBe("succeeded")
  expect(await jobs.runOutput(run.id)).toEqual(["kept", "then", "kept", "loada", "loadb"])
  expect(readFileSync(marker, "utf8").trim().split("\n").toSorted()).toEqual([
    "a",
    "b",
    "kept",
    "kept",
    "load",
    "load",
    "only first",
    "only later",
    "then",
  ])
  expect(await jobs.readLog(run.id, "run")).toContain("did not ask in time for only first:")
}, 180_000)

test("a branch cut off before a step does not take another branch's answer for it", async () => {
  // As a restart leaves them: every other branch has saved, and one has not.
  await make(
    "one-behind",
    `    const each = Effect.fn(function* (i: number) {
      const loaded = yield* Step.run("load", Effect.succeed(i))
      yield* Effect.sleep((3 - i) * 20)
      return yield* Step.run("save", Effect.succeed(loaded * 10))
    })
    const all = yield* Effect.all([0, 1, 2, 3].map(each), wide)
    yield* sleep("1500 millis")
    return all`,
  )
  for (const behind of [0, 10, 30]) {
    const run = await runner.startRun("one-behind", { trigger_kind: "manual" })
    await eventually(async () => (await jobs.run(run.id))?.status === "waiting")
    await h.store.db.run(
      "DELETE FROM job_run_steps WHERE run_id = ? AND step LIKE 'save%' AND output = ?::jsonb",
      run.id,
      String(behind),
    )
    expect((await ended(run.id)).error).toBeNull()
    expect(await jobs.runOutput(run.id)).toEqual([0, 10, 20, 30])
  }
}, 180_000)

test("a job built by an older throne runs on this one's library", async () => {
  const job = await make("older", `    return yield* Step.run("one", Effect.succeed(1))`)
  expect((await runner.build(job.id, job.revision)).ok).toBe(true)
  const folder = join(h.dir, "jobs", job.id, `r${job.revision}`)
  const files = [sdkFolder, `node_modules/${sdkPackage}`].flatMap((at) =>
    ["index.ts", "core.ts", "runtime.ts"].map((name) => join(folder, at, name)),
  )
  const current = files.map((file) => readFileSync(file, "utf8"))
  for (const file of files) {
    rmSync(file)
    await Bun.write(file, "export const __main = () => process.exit(9)\n")
  }
  const run = await runner.startRun("older", { trigger_kind: "manual" })
  expect((await ended(run.id)).error).toBeNull()
  expect(await jobs.runOutput(run.id)).toBe(1)
  expect(files.map((file) => readFileSync(file, "utf8")).join("") === current.join("")).toBe(true)
}, 180_000)

test("what a script uses is noted from the moment it loads", async () => {
  // The fetch a file takes as it loads is the one that is watched.
  await jobs.create({
    name: "early",
    owner_kind: "person",
    owner: "you",
    spec: {
      code: script(
        `    return yield* Step.run("same", Effect.succeed([taken === fetch, plain.test(String(taken))]))`,
      ).replace("const wide", `const taken = fetch\nconst plain = /native code/\nconst wide`),
    },
  })
  const run = await runner.startRun("early", { trigger_kind: "manual" })
  expect((await ended(run.id)).error).toBeNull()
  expect(await jobs.runOutput(run.id)).toEqual([true, false])
}, 180_000)

test("a run starts another job and waits for its answer", async () => {
  await make("double", `    return yield* Step.run("twice", Effect.succeed(input.n * 2))`)
  await make(
    "parent",
    `    const answer = yield* job("double").call({ n: 21 })
    const { run } = yield* job("double").start({ n: 1 })
    return yield* Step.run("tell", Effect.succeed([answer, run]))`,
  )
  const parent = await runner.startRun("parent", { trigger_kind: "manual" })
  const done = await ended(parent.id)
  expect(done.status).toBe("succeeded")
  const [answer, started] = (await jobs.runOutput(parent.id)) as [number, string]
  expect(answer).toBe(42)
  const children = await jobs.children(parent.id)
  expect(children.map((one) => `${one.job}:${one.status}`)).toEqual(["double:succeeded"])
  // The other was only started: it is a run of its own.
  expect((await ended(started)).status).toBe("succeeded")
  expect(await jobs.runOutput(started)).toBe(2)
}, 180_000)

test("a missing secret fails the run by name before the script runs", async () => {
  const marker = `${h.dir}/needs-secret`
  await make("needs-secret", `    add(${JSON.stringify(marker)}, "ran")`, {
    secrets: ["NOPE"],
  })
  const run = await runner.startRun("needs-secret", { trigger_kind: "manual" })
  const done = await ended(run.id)
  expect(done.status).toBe("failed")
  expect(done.error).toContain("secret NOPE")
  expect(times(marker)).toBe(0)
}, 180_000)

test("a script that does not parse fails its build, and says where", async () => {
  const job = await jobs.create({
    name: "broken",
    owner_kind: "person",
    owner: "you",
    spec: { code: "export default Script.make({ run( {" },
  })
  const build = await runner.build(job.id, job.revision)
  expect(build.ok).toBe(false)
  expect(build.error).toContain("main.ts")
  const run = await runner.startRun("broken", { trigger_kind: "manual" })
  expect((await ended(run.id)).status).toBe("failed")
}, 180_000)

test("cancel stops a run's script where it is", async () => {
  const marker = `${h.dir}/never`
  await make(
    "long",
    `    yield* Step.run("wait", Effect.sleep("30 seconds"))
    add(${JSON.stringify(marker)}, "x")`,
  )
  const run = await runner.startRun("long", { trigger_kind: "manual" })
  await eventually(async () => (await jobs.steps(run.id)).some((one) => one.step === "wait"))
  const cancelled = await runner.cancel(run.id)
  expect(cancelled.status).toBe("cancelled")
  await Bun.sleep(500)
  expect(times(marker)).toBe(0)
}, 180_000)

test("a schedule fires once however many clocks look", async () => {
  await make(
    "tick",
    `    return yield* Step.run("say", Effect.succeed("tick " + JSON.stringify(input)))`,
    {
      one_at_a_time: true,
    },
  )
  const { trigger } = await jobs.addTrigger("tick", "schedule", { every_seconds: 3600 })
  const due = Date.now() - 1000
  await h.store.db.run("UPDATE job_triggers SET next_fire = ? WHERE id = ?", due, trigger.id)
  const clocks = [
    new JobClock(jobs, runner, (line) => lines.push(line)),
    new JobClock(jobs, runner),
  ]
  await Promise.all(clocks.map((clock) => clock.tick()))
  const fired = await jobs.runs({ job: "tick" })
  expect(fired.length).toBe(1)
  expect(fired[0]!.id).toBe(`run_${trigger.id}_${due}`)
  expect((await ended(fired[0]!.id)).status).toBe("succeeded")
  expect((await jobs.trigger(trigger.id))!.next_fire).toBeGreaterThan(Date.now())
}, 180_000)

test("a run past its job's timeout is stopped as timed out", async () => {
  await make("slow", `    yield* Step.run("forever", Effect.sleep("1 minute"))`, {
    timeout_seconds: 1,
  })
  const run = await runner.startRun("slow", { trigger_kind: "manual" })
  await eventually(async () => (await jobs.steps(run.id)).some((one) => one.step === "forever"))
  await Bun.sleep(1200)
  await runner.expire()
  const done = await jobs.run(run.id)
  expect(done?.status).toBe("cancelled")
  expect(done?.error).toBe("timed out after 1 seconds")
}, 180_000)

test("a cancelled child wakes the run that waits on it", async () => {
  await make("hang", `    yield* Step.run("forever", Effect.sleep("1 minute"))`)
  await make(
    "waits-on-hang",
    `    const status = yield* job("hang").call({}).pipe(Effect.catchTag("CallError", (error) => Effect.succeed(error.status)))
    return yield* Step.run("tell", Effect.succeed(status))`,
  )
  const parent = await runner.startRun("waits-on-hang", { trigger_kind: "manual" })
  await eventually(async () => (await jobs.children(parent.id)).length === 1)
  const [child] = await jobs.children(parent.id)
  await eventually(async () => (await jobs.steps(child!.id)).some((one) => one.step === "forever"))
  await runner.cancel(child!.id)
  const done = await ended(parent.id)
  expect(done.status).toBe("succeeded")
  expect(await jobs.runOutput(parent.id)).toBe("cancelled")
}, 180_000)

test("one at a time holds when starts come at once", async () => {
  await make("single", `    yield* Step.run("hold", Effect.sleep("1 minute"))`, {
    one_at_a_time: true,
  })
  const tries = await Promise.allSettled(
    [1, 2, 3].map(() => runner.startRun("single", { trigger_kind: "webhook" })),
  )
  const started = tries.filter((one) => one.status === "fulfilled")
  expect(started.length).toBe(1)
  for (const one of tries) {
    if (one.status === "rejected") expect(String(one.reason)).toContain("one at a time")
  }
  const run = (started[0] as PromiseFulfilledResult<{ id: string }>).value
  await runner.cancel(run.id)
}, 180_000)

test("a run_ended trigger never fires on its own job's runs", async () => {
  const clock = new JobClock(jobs, runner, (line) => lines.push(line))
  // Earlier tests' run ends, taken before the trigger is there to see them.
  await clock.tick()
  await make("after-any", `    return yield* Step.run("note", Effect.succeed(input.job))`)
  await jobs.addTrigger("after-any", "event", { event: "run_ended" })
  await make("plain", `    return yield* Step.run("x", Effect.succeed(1))`)
  const first = await runner.startRun("plain", { trigger_kind: "manual" })
  await ended(first.id)
  // Looked for again and again, as the clock does: a run's end is kept just
  // after its row says it ended. An earlier test's last one can arrive late
  // for the same reason, so the runs are told apart by what they were told of.
  const told = async () =>
    Promise.all(
      (await jobs.runs({ job: "after-any" })).map(async (one) => {
        await ended(one.id)
        return { id: one.id, job: await jobs.runOutput(one.id) }
      }),
    )
  await eventually(async () => {
    await clock.tick()
    return (await told()).some((one) => one.job === "plain")
  })
  const echo = (await told()).find((one) => one.job === "plain")!
  // Its own end is an event too, and it is passed over.
  await eventually(async () =>
    (await jobs.pendingEvents()).some((one) => one.fields.run === echo.id),
  )
  await clock.tick()
  await clock.tick()
  expect((await told()).map((one) => one.job)).not.toContain("after-any")
}, 180_000)
