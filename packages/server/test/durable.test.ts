// Jobs' scripts as runs on DBOS (durable.ts): their steps, waits, retries and branches.
import { expect, test } from "bun:test"
import { readFileSync, rmSync } from "node:fs"
import {
  h,
  jobs,
  runner,
  botSends,
  secretValue,
  useDurable,
  eventually,
  ended,
  make,
  times,
} from "./durable-fixture.ts"

useDurable()

test("a script's steps run, side by side when awaited together, a secret cut out of what throne keeps", async () => {
  await make(
    "deploy",
    `    const key = yield* secret("DEPLOY_KEY")
    const built = yield* Step.run("build", Effect.succeed({ artifact: input.branch + ".tgz", key: Redacted.value(key) }))
    yield* now(() => console.log("key is", Redacted.value(key)))
    const [a, b] = yield* Effect.all([
      Step.run("lint", Effect.delay(Effect.succeed("lint ok"), 300)),
      Step.run("unit", Effect.delay(Effect.succeed("unit ok"), 300)),
    ], wide)
    yield* tellBot("jess", "built " + built.artifact)
    return { a, b }`,
    { secrets: ["DEPLOY_KEY"] },
  )
  const run = await runner.startRun("deploy", { trigger_kind: "manual", input: { branch: "main" } })
  const done = await ended(run.id)
  expect(done.error).toBeNull()
  expect(done.status).toBe("succeeded")
  expect(await jobs.runOutput(run.id)).toEqual({ a: "lint ok", b: "unit ok" })
  const steps = await jobs.steps(run.id)
  expect(steps.map((one) => `${one.step}:${one.status}`).sort()).toEqual([
    "bot jess:succeeded",
    "build:succeeded",
    "lint:succeeded",
    "unit:succeeded",
  ])
  // The two awaited together overlapped.
  const lint = steps.find((one) => one.step === "lint")!
  const unit = steps.find((one) => one.step === "unit")!
  expect(lint.started_at < unit.ended_at! && unit.started_at < lint.ended_at!).toBe(true)
  // The secret went into the script, and out of everything kept.
  expect(steps.find((one) => one.step === "build")!.output).toEqual({
    artifact: "main.tgz",
    key: "••••",
  })
  const log = await jobs.readLog(run.id, "run")
  expect(log).toContain("key is ••••")
  expect(log).not.toContain(secretValue)
  expect(botSends).toEqual([
    { bot: "jess", text: "built main.tgz", clientId: `job-${run.id}-bot jess` },
  ])
  // The run's end is kept just after its row says it ended.
  await eventually(async () =>
    (await jobs.pendingEvents()).some(
      (one) => one.event === "run_ended" && one.fields.run === run.id,
    ),
  )
}, 60_000)

test("a sleep stops the script, and the replay after it skips the steps already done", async () => {
  const marker = `${h.dir}/slept`
  await make(
    "nap",
    `    yield* Step.run("before", now(() => add(${JSON.stringify(marker)}, "x")))
    yield* sleep("1 second")
    yield* Step.run("after", now(() => add(${JSON.stringify(marker)}, "y")))`,
  )
  const run = await runner.startRun("nap", { trigger_kind: "manual" })
  await eventually(async () => (await jobs.run(run.id))?.status === "waiting")
  const done = await ended(run.id)
  expect(done.status).toBe("succeeded")
  // Two parts ran the script; each step's side effect happened once.
  expect(times(marker)).toBe(2)
  expect(readFileSync(marker, "utf8")).toBe("x\ny\n")
  const sleep = (await jobs.steps(run.id)).find((one) => one.kind === "sleep")!
  expect(sleep).toMatchObject({ step: "sleep 1s", status: "succeeded" })
}, 60_000)

test("a run waiting for an event goes on when it is sent", async () => {
  await make(
    "approve",
    `    const answer = yield* waitFor("go", { schema: Schema.Struct({ ok: Schema.String }), timeout: input.timeout })
    if (answer._tag === "None") return "nobody"
    return yield* Step.run("after", Effect.succeed("got " + JSON.stringify(answer.value)))`,
  )
  const start = async (timeout: string) => {
    const run = await runner.startRun("approve", { trigger_kind: "manual", input: { timeout } })
    await eventually(async () => (await jobs.run(run.id))?.status === "waiting")
    return run
  }
  const run = await start("1 minute")
  await runner.send(run.id, "go", { ok: "yes" })
  const done = await ended(run.id)
  expect(done.status).toBe("succeeded")
  expect(await jobs.runOutput(run.id)).toBe('got {"ok":"yes"}')
  // What is sent is held to its schema, and nobody sending is an answer too.
  const wrong = await start("1 minute")
  await runner.send(wrong.id, "go", { ok: 1 })
  expect((await ended(wrong.id)).error).toMatch(/Expected string.*ok/s)
  const alone = await start("1 second")
  expect((await ended(alone.id)).error).toBeNull()
  expect(await jobs.runOutput(alone.id)).toBe("nobody")
}, 60_000)

test("a failed step is tried again, and a retry from it keeps the steps before", async () => {
  const marker = `${h.dir}/first-ran`
  const flag = `${h.dir}/second-ok`
  await make(
    "flaky",
    `    yield* Step.run("first", now(() => add(${JSON.stringify(marker)}, "x")))
    yield* Step.run("second", { retries: 1, backoff: "100 millis" }, now(() => {
      if (!existsSync(${JSON.stringify(flag)})) throw new Error("not yet")
      return "ok"
    }))`,
  )
  const run = await runner.startRun("flaky", { trigger_kind: "manual" })
  const failed = await ended(run.id)
  expect(failed.status).toBe("failed")
  expect(failed.error).toContain("not yet")
  const tries = (await jobs.steps(run.id)).filter((one) => one.step === "second")
  expect(tries.map((one) => `${one.attempt}:${one.status}`)).toEqual(["1:failed", "2:failed"])

  await Bun.write(flag, "")
  const again = await runner.retry(run.id, "second")
  expect(again.forked_from).toBe(run.id)
  expect((await ended(again.id)).status).toBe("succeeded")
  // "first" kept its answer from the failed run and did not run again.
  expect(times(marker)).toBe(1)
}, 60_000)

test("branches side by side share step names, and each finds its own answers on a replay", async () => {
  const marker = `${h.dir}/branches`
  // Each branch's steps have the same names; which finishes first changes from
  // step to step. A sleep in each stops the script, so its replay answers all
  // that came before at once.
  await make(
    "branches",
    `    const wait = { a: [250, 10, 120], b: [10, 200, 20], c: [120, 60, 10] }
    const branch = Effect.fn(function* (id: "a" | "b" | "c") {
      const got: string[] = []
      for (let i = 0; i < 3; i++) {
        const loaded = yield* Step.run("load", Effect.gen(function* () {
          add(${JSON.stringify(marker)}, id + i)
          yield* Effect.sleep(wait[id][i]!)
          return id + i
        }))
        got.push(yield* Step.run("save", Effect.succeed(loaded + "!")))
        if (i === 1) yield* sleep("1 second")
      }
      return got.join(" ")
    })
    return yield* Effect.all((["a", "b", "c"] as const).map(branch), wide)`,
  )
  const run = await runner.startRun("branches", { trigger_kind: "manual" })
  const done = await ended(run.id)
  expect(done.error).toBeNull()
  const want = ["a", "b", "c"].map((id) => `${id}0! ${id}1! ${id}2!`)
  expect(await jobs.runOutput(run.id)).toEqual(want)
  expect(times(marker)).toBe(9)
  const steps = await jobs.steps(run.id)
  // The order they finished in is not the order they are written in.
  expect(steps.find((one) => one.step === "save")!.output).toBe("b0!")

  // Again from any step: what came before it is kept, and each branch still finds its own.
  await Promise.all(
    steps
      .filter((one) => one.kind === "step")
      .map(async ({ step: from }) => {
        const again = await runner.retry(run.id, from)
        expect((await ended(again.id)).error).toBeNull()
        expect({ from, output: await jobs.runOutput(again.id) }).toEqual({ from, output: want })
      }),
  )
  // No replay waited for a step it never asked for.
  expect(await jobs.readLog(run.id, "run")).not.toContain("did not ask in time")
}, 120_000)

test("forEach runs however many items a step found, so many at a time, each finding its own on a replay", async () => {
  const marker = `${h.dir}/mapped`
  await make(
    "fan-out",
    `    const found = yield* Step.run("list", now(() => Array.from({ length: input.count }, (_, i) => i)))
    let going = 0
    let most = 0
    const out = yield* Step.forEach(found, Effect.fn(function* (item, index) {
      most = Math.max(most, ++going)
      const got = yield* Step.run("fetch", Effect.gen(function* () {
        add(${JSON.stringify(marker)}, item)
        yield* Effect.sleep((item * 7) % 5)
        return item
      }))
      const saved = yield* Step.run("save", Effect.succeed(got * 2))
      going--
      if (index === 0) yield* sleep("1 second")
      return saved
    }), { concurrency: 25 })
    if (out.some((one, i) => one !== i * 2)) return yield* Effect.die(new Error("an item got another's answer"))
    yield* sleep("1 second")
    return { count: out.length, most }`,
  )
  const start = async (count: number) => {
    const run = await runner.startRun("fan-out", { trigger_kind: "manual", input: { count } })
    const done = await ended(run.id)
    return { error: done.error, output: await jobs.runOutput(run.id), id: run.id }
  }
  const many = await start(400)
  expect(many.error).toBeNull()
  expect(many.output).toEqual({ count: 400, most: 25 })
  expect(times(marker)).toBe(400)
  expect((await jobs.readLog(many.id, "run")) ?? "").not.toContain("did not ask in time")
  expect((await start(0)).output).toEqual({ count: 0, most: 0 })
}, 60_000)

test("forEach begins no more items once one fails, with that failure, and calls a job for each too", async () => {
  const marker = `${h.dir}/map-failed`
  await make(
    "fails-third",
    `    class Missing extends Schema.TaggedError<Missing>()("Missing", { n: Schema.Finite }) {}
    const each = Step.forEach([0, 1, 2, 3, 4, 5], (i) => Step.run("one", { error: Missing }, Effect.gen(function* () {
      add(${JSON.stringify(marker)}, i)
      if (i === 2) return yield* new Missing({ n: i })
    })), { concurrency: 1 })
    if (input === "caught") return yield* each.pipe(Effect.as(-1), Effect.catchTag("Missing", (e) => Effect.succeed(e.n)))
    yield* each`,
  )
  const caught = await runner.startRun("fails-third", { trigger_kind: "manual", input: "caught" })
  expect((await ended(caught.id)).error).toBeNull()
  expect(await jobs.runOutput(caught.id)).toBe(2)
  rmSync(marker)
  const failed = await runner.startRun("fails-third", { trigger_kind: "manual" })
  expect((await ended(failed.id)).error).toMatch(/^Missing/)
  expect(times(marker)).toBe(3)
  await make("treble", `    return yield* Step.run("thrice", Effect.succeed(input * 3))`)
  await make(
    "trebles",
    `    return yield* Step.forEach([1, 2, 3], job("treble").call, { concurrency: 2 })`,
  )
  const run = await runner.startRun("trebles", { trigger_kind: "manual" })
  expect((await ended(run.id)).error).toBeNull()
  expect(await jobs.runOutput(run.id)).toEqual([3, 6, 9])
}, 60_000)

test("a branch's own work between steps, quicker on a replay, does not mix it up with another", async () => {
  // The first pass works long in the first item and not in the last; every later pass the other way.
  const passes = `${h.dir}/passes`
  await make(
    "own-work",
    `    add(${JSON.stringify(passes)}, "x")
    const again = readFileSync(${JSON.stringify(passes)}, "utf8").length > 2
    const work = (i: number) => Effect.sleep((again ? i : 3 - i) * 25)
    const both = Effect.fn(function* (i: number) {
      const loaded = yield* Step.run("load", Effect.succeed(i))
      yield* work(i)
      const saved = yield* Step.run("save", Effect.succeed(loaded * 10))
      yield* work(i)
      return [saved, yield* job("tenfold").call(saved)]
    })
    const all = yield* Effect.all([0, 1, 2, 3].map(both), wide)
    const mapped = yield* Step.forEach([0, 1, 2, 3], (i) => Effect.andThen(work(i), both(i)), { concurrency: 3 })
    const inside = yield* Step.run("inside", Step.forEach([0, 1, 2], (i) =>
      Effect.andThen(work(i), Step.run("load", Effect.succeed(i)))))
    // Branches of a branch are after what it did, not after the script's start.
    const seen = existsSync(${JSON.stringify(`${passes}-forked`)})
    add(${JSON.stringify(`${passes}-forked`)}, "x")
    const forked = yield* Effect.all([0, 1, 2].map(Effect.fn(function* (i) {
      const loaded = yield* Step.run("load", Effect.succeed(i))
      yield* Effect.sleep((seen ? i : 3 - i) * 25)
      return yield* Effect.all([1, 2].map((n) => Step.run("load", Effect.succeed(loaded * 10 + n))), wide)
    })), wide)
    yield* sleep("1 second")
    return { all, mapped, inside, forked, after: yield* Step.run("load", Effect.succeed("after")) }`,
  )
  await make("tenfold", `    return yield* Step.run("times", Effect.succeed(input * 10))`)
  const first = await runner.startRun("own-work", { trigger_kind: "manual" })
  expect((await ended(first.id)).error).toBeNull()
  const each = [0, 1, 2, 3].map((i) => [i * 10, i * 100])
  const want = {
    all: each,
    mapped: each,
    inside: [0, 1, 2],
    forked: [0, 1, 2].map((i) => [i * 10 + 1, i * 10 + 2]),
    after: "after",
  }
  expect(await jobs.runOutput(first.id)).toEqual(want)
  const steps = await jobs.steps(first.id)
  expect(steps.filter((one) => one.step.startsWith("save")).length).toBe(8)

  // Picked up near its end, finished child runs are not started again.
  const last = steps.filter((one) => one.step.startsWith("load")).at(-1)!
  const runs = async () => (await jobs.runs({ job: "tenfold", limit: 100 })).length
  const before = await runs()
  const again = await runner.retry(first.id, last.step)
  expect((await ended(again.id)).error).toBeNull()
  expect(await jobs.runOutput(again.id)).toEqual(want)
  expect(await runs()).toBe(before)
  expect(await jobs.readLog(again.id, "run")).not.toContain("did not ask in time")
}, 60_000)

test("a branch another one wakes goes on from its own place, on a replay that wakes it otherwise too", async () => {
  const passes = `${h.dir}/woken`
  const marker = `${h.dir}/woken-saves`
  await make(
    "woken",
    `    const again = existsSync(${JSON.stringify(passes)})
    add(${JSON.stringify(passes)}, "x")
    const save = (name: string) => Step.run("save", now(() => { add(${JSON.stringify(marker)}, name); return name }))
    const ready = yield* Deferred.make<void>()
    // The first waits for the second, and is resumed by it; on the replay it finds it done.
    const out = yield* Effect.all([
      Effect.gen(function* () {
        yield* Step.run("load", Effect.succeed(1))
        if (again) yield* Effect.sleep(150)
        yield* Deferred.await(ready)
        return [yield* save("a"), yield* save("a2")]
      }),
      Effect.gen(function* () {
        yield* Step.run("load", Effect.succeed(2))
        yield* Effect.sleep(50)
        yield* Deferred.succeed(ready, undefined)
        return [yield* save("b"), yield* save("b2")]
      }),
    ], wide)
    yield* sleep("1 second")
    return out`,
  )
  const run = await runner.startRun("woken", { trigger_kind: "manual" })
  expect((await ended(run.id)).error).toBeNull()
  expect(await jobs.runOutput(run.id)).toEqual([
    ["a", "a2"],
    ["b", "b2"],
  ])
  // Each branch is its own from the first call on: neither's is after the other's.
  const loads = await h.store.db.all(
    "SELECT call_from FROM job_run_steps WHERE run_id = ? AND step LIKE 'load%'",
    run.id,
  )
  expect(loads).toEqual([{ call_from: "" }, { call_from: "" }])
  expect(times(marker)).toBe(4)
  expect((await jobs.readLog(run.id, "run")) ?? "").not.toContain("did not ask in time")
}, 60_000)
