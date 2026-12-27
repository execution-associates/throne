import assert from "node:assert/strict"
import { appendFile, readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"
import type { System } from "./system.ts"

interface Got {
  run: { id: string; status: string; error: string | null; ended_at: number | null }
  output: unknown
  steps: Array<{ step: string; status: string; attempt: number }>
}
interface Saved {
  job: { revision: number; service?: { state: string } }
  rejected?: { error: string }
  rolled_back?: { to: number }
  unhealthy?: { error: string; not_put_back?: string }
}

/**
 * What a script leaves behind when it stops waiting for it: work that is out
 * of time or has lost a race is stopped, and what is waited for is told the
 * same after a crash.
 */
export async function run(s: System) {
  const did = join(s.home, "did")
  await writeFile(did, "")
  const lines = async () => (await readFile(did, "utf8")).split("\n").filter(Boolean)
  const make = (name: string, body: string, more = "") =>
    s.tool<Saved>("create_job", {
      name,
      code: `import { Effect, Option, Schema } from "effect"
import { appendFileSync } from "node:fs"
import { Script, sleep, Step, waitFor } from "throne"
const note = (word: string) => Effect.sync(() => { appendFileSync(${JSON.stringify(did)}, word + "\\n") })
${more}
export default Script.make("${name}", { run: Effect.fn(function* () {
${body}
}) })`,
    })
  const start = async (name: string) =>
    (await s.tool<{ run: { id: string } }>("run_job", { job: name })).run.id
  const ended = (id: string, ms = 30_000) =>
    s.until(
      async () => {
        const got = await s.tool<Got>("get_run", { run: id })
        return got.run.ended_at === null ? undefined : got
      },
      `run ${id}`,
      ms,
    )

  // Out of time, a try is stopped before the next: it does not go on beside it.
  await make(
    "late",
    `let tries = 0
     yield* Step.run("send", { timeout: "300 millis", retries: 1, backoff: "10 millis" }, Effect.gen(function* () {
       const n = ++tries
       if (n === 1) yield* Effect.sleep("700 millis")
       yield* note("sent " + n)
     }))
     yield* Step.run("after", Effect.sleep("900 millis"))
     return null`,
  )
  assert.equal((await ended(await start("late"))).run.status, "succeeded")
  assert.deepEqual(await lines(), ["sent 2"])

  // A race: the step it lost is stopped, and a wait it lost holds nothing up.
  await make(
    "race",
    `const first = yield* Effect.race(
       Step.run("slow", Effect.andThen(Effect.sleep("800 millis"), note("slow went on"))),
       Step.run("quick", Effect.as(Effect.sleep("50 millis"), "quick")),
     )
     const second = yield* Effect.race(Step.run("work", Effect.as(Effect.sleep("50 millis"), "work")), Effect.as(sleep("1 hour"), "slept"))
     yield* Effect.sleep("200 millis")
     const third = yield* Step.run("rest", Effect.as(Effect.sleep("900 millis"), "rest"))
     return { first, second, third }`,
  )
  const raced = await ended(await start("race"))
  assert.deepEqual(raced.output, { first: "quick", second: "work", third: "rest" })
  assert.ok(!(await lines()).includes("slow went on"))

  // A wait inside a step could never end: it is said, not waited for.
  await make("inside", `yield* Step.run("wrong", sleep("1 hour"))\nreturn null`)
  const inside = await ended(await start("inside"))
  assert.equal(inside.run.status, "failed")
  assert.match(inside.run.error!, /sleep is inside a step: put it between steps/)

  // A long failure is the same one after a wait, and an event whose value is null is no time-out.
  await make(
    "same",
    `const how = yield* Step.run("reach", { error: Refused }, Effect.fail(new Refused({ body: "x".repeat(40_000) }))).pipe(
       Effect.catchTag("Refused", (error) => Effect.succeed(error.body.length)))
     const word = yield* waitFor("go", { schema: Schema.Null, timeout: "1 minute" })
     const none = yield* waitFor("never", { schema: Schema.Null, timeout: "200 millis" })
     yield* sleep("300 millis")
     return { how, word: Option.isSome(word), none: Option.isNone(none) }`,
    `class Refused extends Schema.TaggedError<Refused>()("Refused", { body: Schema.String }) {}`,
  )
  const same = await start("same")
  await s.until(
    async () =>
      (await s.tool<Got>("get_run", { run: same })).steps.some((one) => one.status === "waiting"),
    "it to wait",
    20_000,
  )
  await s.restart("crash")
  await s.tool("send_run_event", { run: same, topic: "go", value: null })
  const told = await ended(same).catch(async (error: unknown) => {
    const got = await s.tool<Got>("get_run", { run: same })
    // Where it was, so that a run that hangs says more than its name.
    console.error(JSON.stringify(got).replace(/x{50,}/g, "x"))
    throw error
  })
  assert.deepEqual([told.run.error, told.output], [null, { how: 40_000, word: true, none: true }])
}

const shared = (type: string) => `import { Schema } from "effect"
import { Pipeline, Script, Service } from "throne"
export const Item = Schema.Struct({ id: Schema.String, text: Schema.${type} })
export const spring = Service.define("spring", { emits: Item })
export const tick = Script.define("tick")
export const tock = Script.define("tock")
export const keep = Script.define("keep", { input: Item, output: Schema.Null })
export const one = Pipeline.define("one", { input: Schema.String, output: Schema.String })
export const two = Pipeline.define("two", { input: Schema.String, output: Schema.String })
`

/**
 * Saves that go wrong once they are live: a service that does not come up is
 * put back as it was built, with what was saved beside it, and nothing that is
 * on its way meets a script it was not made for.
 */
export async function saves(s: System) {
  const feed = join(s.home, "feed")
  const kept = join(s.home, "kept")
  await writeFile(feed, "")
  await writeFile(kept, "")
  const spring = (type: string, body = "") => ({
    "parts.ts": shared(type),
    "main.ts": `import { Effect } from "effect"
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { spring } from "./parts.ts"
export default spring.handler((emit) => Effect.gen(function* () {
  ${body}
  const at = process.env.STATE_DIR + "/at"
  while (true) {
    const lines = readFileSync(${JSON.stringify(feed)}, "utf8").split("\\n").filter(Boolean)
    for (let n = existsSync(at) ? Number(readFileSync(at, "utf8")) : 0; n < lines.length; n++) {
      yield* emit({ id: "i" + n, text: ${type === "String" ? "lines[n]!" : "lines[n]!.length"} })
      writeFileSync(at, String(n + 1))
    }
    yield* Effect.sleep(50)
  }
}))`,
  })
  const keep = (type: string) => ({
    "parts.ts": shared(type),
    "main.ts": `import { Effect } from "effect"
import { appendFileSync } from "node:fs"
import { Step } from "throne"
import { keep } from "./parts.ts"
export default keep.handler((item) => Step.run("keep", Effect.sync(() => { appendFileSync(${JSON.stringify(kept)}, item.text + "\\n"); return null })))`,
  })
  const river = (type: string) => ({
    "parts.ts": shared(type),
    "main.ts": `import { Pipeline } from "throne"
import { keep, spring, tick, tock } from "./parts.ts"
export default Pipeline.make("river", [
  Pipeline.from(spring).to(keep),
  Pipeline.every("1 hour", tick),
  Pipeline.cron("0 4 * * *", "UTC", tock),
])`,
  })
  const has = async () => (await readFile(kept, "utf8")).split("\n").filter(Boolean)
  const revision = async (job: string) =>
    (await s.tool<{ job: { revision: number } }>("get_job", { job })).job.revision

  await s.tool("create_job", { name: "keep", files: keep("String") })
  for (const name of ["tick", "tock"])
    await s.tool("create_job", {
      name,
      code: `import { Effect } from "effect"\nimport { Script } from "throne"\nexport default Script.make("${name}", { run: () => Effect.succeed(null) })`,
    })
  await s.tool("create_job", { name: "spring", files: spring("String"), service: {} })
  await s.tool("create_job", { name: "river", files: river("String"), pipeline: true })
  await appendFile(feed, "heron\n")
  await s.until(async () => (await has()).includes("heron"), "the first item", 30_000)

  // A service whose new code does not stay up has its old code back, as it was built.
  const broken = await s.tool<Saved>("update_job", {
    job: "spring",
    files: spring("String", `yield* Effect.fail("no source")`),
  })
  assert.equal(broken.rolled_back?.to, 1)
  await appendFile(feed, "osprey\n")
  await s.until(async () => (await has()).includes("osprey"), "an item after it", 30_000)

  // Saved with others, it takes them back with it: their contracts belong together.
  const all = await s.tool<{ rolled_back?: { because: string[] }; not_put_back?: string }>(
    "save_jobs",
    {
      jobs: [
        { job: "spring", files: spring("Finite", `yield* Effect.fail("no source")`) },
        { job: "keep", files: keep("Finite") },
        { job: "river", files: river("Finite") },
      ],
    },
  )
  assert.deepEqual(all.rolled_back, { because: ["spring"] }, JSON.stringify(all))
  await appendFile(feed, "plover\n")
  await s.until(async () => (await has()).includes("plover"), "an item after that", 30_000)

  // Items made for the input a script has are let through before it takes another.
  await s.tool("hold_pipeline", { pipeline: "river" })
  await appendFile(feed, "curlew\n")
  await s.until(
    async () =>
      (
        await s.tool<{ lines: Array<{ waiting: number }> }>("get_pipeline", { pipeline: "river" })
      ).lines.some((line) => line.waiting === 1),
    "one held",
    30_000,
  )
  const before = await revision("keep")
  const next = {
    jobs: [
      { job: "spring", files: spring("Finite") },
      { job: "keep", files: keep("Finite") },
      { job: "river", files: river("Finite") },
    ],
  }
  const waiting = await s.tool<{ rejected?: { error: string } }>("save_jobs", next)
  assert.match(waiting.rejected!.error, /keep: 1 item is on the way to it/)
  assert.equal(await revision("keep"), before)
  await s.tool("release_pipeline", { pipeline: "river" })
  await s.until(async () => (await has()).includes("curlew"), "the held one", 30_000)
  const went = await s.tool<{ saved?: unknown[]; rejected?: unknown }>("save_jobs", next)
  assert.equal(went.saved?.length, 3, JSON.stringify(went))
  await appendFile(feed, "gannet\n")
  await s.until(async () => (await has()).at(-1) === "6", "the new shape", 30_000)

  // Two pipelines saved together cannot be inside each other.
  const wire = (name: string, inner?: string) => ({
    "parts.ts": shared("Finite"),
    "main.ts": inner
      ? `import { one, two } from "./parts.ts"\nexport default ${name}.wire(({ input, answer }) => [input.to(${inner}).to(answer)])`
      : `import { ${name} } from "./parts.ts"\nexport default ${name}.wire(({ input, answer }) => [input.to(answer)])`,
  })
  for (const name of ["one", "two"])
    await s.tool("create_job", { name, files: wire(name), pipeline: true })
  await assert.rejects(
    s.tool("save_jobs", {
      jobs: [
        { job: "one", files: wire("one", "two") },
        { job: "two", files: wire("two", "one") },
      ],
    }),
    /has (one|two) in it already/,
  )

  // Back to an earlier revision, by its own folder.
  const undone = await s.tool<Saved>("restore_job_revision", { job: "one", revision: 1 })
  assert.equal(undone.rejected, undefined)
}
