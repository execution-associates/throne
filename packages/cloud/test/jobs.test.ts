// Jobs on the cloud machine: made, run, waiting, on a schedule, cut off, from a webhook, and what a
// script may not reach. All of it over HTTP and MCP, on Cloudflare's own runtime.
import { expect, test } from "bun:test"
import { createHmac } from "node:crypto"
import {
  as,
  base,
  complained,
  cut,
  locked,
  onDisk,
  printed,
  start,
  useMachines,
} from "./running.ts"

useMachines()
const ann = as("account-ann-1", true)
const bo = as("account-bo-22", true)
type Who = ReturnType<typeof as>

const script = (
  name: string,
  body: string,
  more = "",
) => `import { Effect, Option, Schema } from "effect"
import { Script, Step, sleep, waitFor, self, secret, Command, tellBot } from "throne"
${more}
export default Script.make(${JSON.stringify(name)}, { run: Effect.fn(function* (input: any) {
${body}
}) })
void [Option, Schema, Step, sleep, waitFor, self, secret, Command, tellBot]
`
/** Makes a job over MCP, as an agent does; answers what create_job says of it. */
const make = async (who: Who, name: string, code: string, more: object = {}) => {
  const { isError, text } = await who.tool("create_job", { name, code, ...more })
  if (isError) throw new Error(text)
  const { job } = JSON.parse(text)
  expect(job.build).toMatchObject({ ok: true })
  return job
}
const run = async (who: Who, job: string, input?: unknown): Promise<string> => {
  const { text } = await who.tool("run_job", { job, ...(input === undefined ? {} : { input }) })
  return JSON.parse(text).run.id
}
const seen = async (who: Who, id: string) => (await who.ask("GET", `/api/runs/${id}`)).body
const until = async <A>(look: () => Promise<A | undefined | false>, ms = 45_000): Promise<A> => {
  for (const over = Date.now() + ms; ; await Bun.sleep(60)) {
    const found = await look().catch(() => undefined)
    if (found) return found
    if (Date.now() > over) throw new Error(`not in time: ${printed().slice(-2000)}`)
  }
}
const ended = (who: Who, id: string, ms?: number) =>
  until(async () => {
    const found = await seen(who, id)
    return found.run?.ended_at !== null && found
  }, ms)
const log = async (who: Who, id: string): Promise<string> =>
  (await who.ask("GET", `/api/runs/${id}/log`)).body.log
const times = (text: string, word: string) => text.split(word).length - 1

test("a job made over MCP runs, and its steps, answer and log are read back", async () => {
  const code = `import { Effect, Schema } from "effect"
import { Script, Step } from "throne"
import { twice } from "./lib/twice.ts"
console.log("loaded")
export default Script.make("plain", {
  input: Schema.Struct({ n: Schema.Number }),
  output: Schema.Struct({ n: Schema.Number }),
  run: Effect.fn(function* ({ n }) {
    console.log("said by console")
    yield* Effect.log("said by Effect")
    return { n: yield* Step.run("double", { description: "Doubles it" }, Effect.sync(() => twice(n))) }
  }),
})
`
  const files = { "lib/twice.ts": "export const twice = (n: number): number => n * 2\n" }
  const job = await make(ann, "plain", code, { files })
  expect(job.build.contract.input.schema.properties).toHaveProperty("n")
  expect(job.shape).toEqual([{ kind: "step", name: "double", description: "Doubles it" }])

  const id = await run(ann, "plain", { n: 21 })
  const done = await ended(ann, id)
  expect(done).toMatchObject({ run: { status: "succeeded", n: 1 }, output: { n: 42 } })
  expect(done.steps).toMatchObject([{ step: "double", status: "succeeded", output: 42 }])
  const said = JSON.parse((await ann.tool("read_run_log", { run: id })).text).log
  for (const one of ["said by console", "said by Effect"]) expect(times(said, one)).toBe(1)

  const wrong = await ended(ann, await run(ann, "plain", { n: "x" }))
  expect(wrong.run).toMatchObject({ status: "failed" })
  expect(wrong.run.error).toContain("n")
  // Run again by hand it is another run, of the same input.
  const again = await ann.ask("POST", `/api/runs/${id}/retry`)
  expect((await ended(ann, again.body.run.id)).output).toEqual({ n: 42 })
  const listed = (await ann.ask("GET", "/api/runs?job=plain")).body.runs
  expect(listed).toHaveLength(3)
  // Its history goes with it.
  expect((await ann.ask("DELETE", "/api/jobs/plain")).status).toBe(200)
  expect((await ann.ask("GET", `/api/runs/${id}`)).status).toBe(404)
}, 60_000)

test("what cannot be in the cloud is refused in plain words, as it is saved or as it is used", async () => {
  const says = async (code: string, more: object = {}) => {
    const { text } = await ann.tool("create_job", { name: "no", code, ...more })
    const answer = (() => {
      try {
        return JSON.parse(text)
      } catch {
        return undefined
      }
    })()
    if (answer) {
      expect(answer.job.build.ok).toBe(false)
      await ann.ask("DELETE", "/api/jobs/no")
    }
    return answer ? answer.job.build.error : text
  }
  const with_ = (line: string) => script("no", "return 1", line)
  expect(await says(with_(`import { readFileSync } from "node:fs"\nvoid readFileSync`))).toMatch(
    /main\.ts: node:fs needs a machine: a job in the cloud has no disk/,
  )
  expect(await says(with_(`import { spawn } from "child_process"\nvoid spawn`))).toContain(
    "Command.run",
  )
  expect(await says(with_(`import { Database } from "bun:sqlite"\nvoid Database`))).toContain(
    "does not run on Bun",
  )
  expect(await says(with_(`import x from "left-pad"\nvoid x`))).toContain("left-pad")
  expect(await says("export default const = 4")).toMatch(/main\.ts/)
  expect(await says("export default { run: () => 1 }")).toContain("export default Script")
  expect(await says(`import { a } from "./gone.ts"\nexport default a`)).toContain(
    "there is no file ./gone.ts",
  )
  expect(
    await says(`import { Service } from "throne"\nexport default Service.make("no", {})`, {
      service: { port: "auto" },
    }),
  ).toContain("services do not run in the cloud")
  expect(await says("export default 1", { pipeline: true })).toContain("its wiring:")
  expect((await ann.ask("GET", "/api/jobs/no")).status).toBe(404)

  await make(
    ann,
    "uses",
    script(
      "uses",
      `  const which = input.which
  if (which === "shell") yield* Command.run(["ls"])
  if (which === "file") yield* Step.run("read", Effect.promise(async () => (await (Bun as any).file("/etc/passwd").text()) as string))
  if (which === "bot") yield* tellBot("jess", "hello")
  if (which === "secret") return yield* secret("NOPE")`,
      "declare const Bun: unknown",
    ),
  )
  for (const [which, why] of [
    ["shell", "this throne has no containers for programs"],
    ["file", "a job in the cloud has no disk"],
    ["bot", "there is no bot named jess"],
    ["secret", "the secret NOPE is not among this job's settings"],
  ])
    expect((await ended(ann, await run(ann, "uses", { which }))).run.error).toContain(why)
}, 60_000)

test("a run that asks waits for its answer, and does what it did before only once", async () => {
  await make(
    ann,
    "asker",
    script(
      "asker",
      `  const n = yield* Step.run("count", Effect.sync(() => { console.log("counted"); return Math.random() }))
  const said = yield* waitFor("paint", { schema: Schema.String, timeout: "1 hour" })
  return { n, said: Option.getOrNull(said) }`,
    ),
  )
  const id = await run(ann, "asker")
  const waiting = await until(async () => {
    const now = await seen(ann, id)
    return now.run.status === "waiting" && now
  })
  expect(waiting.run.waiting_step).toBe("waitFor paint")
  expect(waiting.steps).toMatchObject([
    { step: "count", status: "succeeded" },
    { step: "waitFor paint", kind: "wait", status: "waiting" },
  ])
  expect((await ann.ask("GET", "/api/runs?live=true")).body.runs).toHaveLength(1)
  const { text } = await ann.tool("send_run_event", { run: id, topic: "paint", value: "blue" })
  expect(JSON.parse(text)).toEqual({ sent: "paint" })
  const done = await ended(ann, id)
  expect(done.output).toEqual({ n: waiting.steps[0].output, said: "blue" })
  expect(times(await log(ann, id), "counted")).toBe(1)
}, 60_000)

test("a parallel timer does not hide a request for an answer", async () => {
  await make(
    ann,
    "parallel waits",
    script(
      "parallel waits",
      `  yield* Effect.all([
    sleep("1 hour"),
    waitFor("paint", { schema: Schema.String, timeout: "1 hour" }),
  ], { concurrency: 2 })`,
    ),
  )
  const id = await run(ann, "parallel waits")
  try {
    const waiting = await until(async () => {
      const now = await seen(ann, id)
      return now.run.status === "waiting" && now
    })
    expect(waiting.steps.map((step: { kind: string }) => step.kind)).toEqual(["sleep", "wait"])
    expect(waiting.run.waiting_step).toBe("waitFor paint")
  } finally {
    await ann.ask("POST", `/api/runs/${id}/cancel`)
  }
}, 60_000)

test("an answer in the Inbox starts the job that waits for one", async () => {
  await make(ann, "on answer", script("on answer", "  return input.ask.answer.choice"))
  const event = { event: "ask_changed", match: { kind: "answered" } }
  await ann.tool("add_trigger", { job: "on answer", kind: "event", config: event })
  const { text } = await ann.tool("ask_user", {
    question: "Paint the buoy?",
    options: [
      { id: "red", label: "Red" },
      { id: "blue", label: "Blue" },
    ],
  })
  await ann.ask("POST", `/api/agent-asks/${JSON.parse(text).ask_id}/answer`, { choice: "blue" })
  const first = await until(
    async () => (await ann.ask("GET", "/api/runs?job=on%20answer")).body.runs[0],
  )
  expect(first.trigger_kind).toBe("event")
  expect((await ended(ann, first.id)).output).toBe("blue")
}, 60_000)

test("a schedule fires by itself, once for each of its times", async () => {
  await make(ann, "clockwork", script("clockwork", "  return input.due"))
  const at = new Date(Date.now() + 2000).toISOString()
  const { body } = await ann.ask("POST", "/api/jobs/clockwork/triggers", {
    kind: "schedule",
    config: { once_at: at },
  })
  expect(body.trigger.next_fire).toBe(Date.parse(at))
  // Nobody asks it anything meanwhile: only its alarm can wake it.
  await Bun.sleep(3500)
  const { runs } = (await ann.ask("GET", "/api/runs?job=clockwork")).body
  expect(runs).toHaveLength(1)
  expect(runs[0].trigger_kind).toBe("schedule")
  expect(runs[0].started_at - Date.parse(at)).toBeLessThan(1000)
  expect((await ended(ann, runs[0].id)).output).toBe(at)
}, 60_000)

test("a failed run is run again by itself, and one that takes too long is stopped", async () => {
  await make(
    ann,
    "shaky",
    script(
      "shaky",
      `  return yield* Step.run("never", Effect.gen(function* () {
    yield* Effect.sleep(400)
    throw new Error("it always fails")
  }))`,
    ),
    { settings: { retries: 1, retry_backoff_seconds: 1 } },
  )
  // What comes for it meanwhile changes nothing.
  await ann.tool("send_run_event", { run: await run(ann, "shaky"), topic: "any", value: 1 })
  const tries = await until(async () => {
    const { runs } = (await ann.ask("GET", "/api/runs?job=shaky")).body
    return runs.length === 2 && runs[0].ended_at !== null && runs
  })
  expect(tries).toMatchObject([
    { status: "failed", trigger_kind: "retry", attempt: 2, retry_at: null },
    { status: "failed", trigger_kind: "manual", attempt: 1, retry_at: null },
  ])
  expect(tries[0].error).toContain("it always fails")

  await make(ann, "slow", script("slow", `  yield* sleep("1 hour")`), {
    settings: { timeout_seconds: 2 },
  })
  const slow = await run(ann, "slow")
  await Bun.sleep(3500)
  expect((await seen(ann, slow)).run).toMatchObject({
    status: "cancelled",
    error: "timed out after 2 seconds",
  })

  // Its isolate stays for the job's next run, which sees whether the cancelled one goes on.
  await make(
    ann,
    "long",
    script(
      "long",
      `  const here = globalThis as unknown as { beats?: number }
  if (input === "look") {
    const before = here.beats
    yield* Step.run("wait", Effect.sleep(700))
    return [before, here.beats]
  }
  yield* Step.run("work", Effect.gen(function* () {
    for (;;) {
      here.beats = (here.beats ?? 0) + 1
      yield* Effect.sleep(50)
    }
  }))`,
    ),
  )
  const long = await run(ann, "long")
  await until(async () => (await seen(ann, long)).run.status === "running")
  await Bun.sleep(500)
  await ann.ask("POST", `/api/runs/${long}/cancel`)
  expect((await seen(ann, long)).run.status).toBe("cancelled")
  const [before, after] = (await ended(ann, await run(ann, "long", "look"))).output
  expect(before).toBeGreaterThan(3)
  expect(after).toBe(before)
}, 60_000)

test("a run calls another job and has its answer", async () => {
  await make(ann, "double", script("double", "  return input.n * 2"))
  await make(
    ann,
    "caller",
    script(
      "caller",
      `  const all = yield* Step.forEach([1, 2, 3], (n) => job.call({ n }))
  return all`,
      `const job = Script.define("double", {})`,
    ),
  )
  const done = await ended(ann, await run(ann, "caller"))
  expect(done.run.error).toBeNull()
  expect(done.output).toEqual([2, 4, 6])
  expect(done.children).toHaveLength(3)
}, 60_000)

test("runs of one job side by side keep apart, in one isolate", async () => {
  await make(
    ann,
    "beside",
    script(
      "beside",
      `  const { n } = input
  ;(globalThis as any).loaded ??= Math.random()
  const got: number[] = []
  for (const at of [0, 1, 2]) got.push(yield* Step.run("add", Effect.gen(function* () {
    yield* Effect.sleep(20 + ((n * 7 + at) % 5) * 15)
    console.log("run " + n + " at " + at)
    return n * 10 + at
  })))
  return { got, isolate: (globalThis as any).loaded, me: (yield* self).n }`,
    ),
  )
  const ids = await Promise.all([1, 2, 3, 4, 5, 6].map((n) => run(ann, "beside", { n })))
  const all = await Promise.all(ids.map((id) => ended(ann, id)))
  for (const [at, one] of all.entries()) {
    const n = at + 1
    expect(one.output.got).toEqual([n * 10, n * 10 + 1, n * 10 + 2])
    const said = await log(ann, ids[at]!)
    expect(said.match(/run \d/g)).toEqual([`run ${n}`, `run ${n}`, `run ${n}`])
  }
  // Cloudflare counts each new isolate: one revision has one.
  expect(new Set(all.map((one) => one.output.isolate)).size).toBe(1)
  expect(new Set(all.map((one) => one.output.me)).size).toBe(6)
}, 60_000)

test("cut off in the middle of a run, it goes on by itself and does no finished step twice", async () => {
  await make(
    ann,
    "survivor",
    script(
      "survivor",
      `  const out: number[] = []
  for (const n of [1, 2, 3, 4, 5, 6]) out.push(yield* Step.run("step", Effect.gen(function* () {
    yield* Effect.sleep(250)
    return Math.random()
  })))
  yield* sleep("1 second")
  out.push(yield* Step.run("last", Effect.sync(() => Math.random())))
  return out`,
    ),
  )
  const id = await run(ann, "survivor")
  const before = await until(async () => {
    const { steps } = await seen(ann, id)
    const done = steps.filter((one: any) => one.status === "succeeded")
    return done.length >= 2 && done
  })
  await cut()
  await start()
  // Nothing is asked of it: its alarm alone sets it going, which only its disk tells.
  await until(
    async () =>
      onDisk("job_run_steps").filter((one) => one.run_id === id && one.status === "succeeded")
        .length > before.length,
    90_000,
  )
  const done = await ended(ann, id)
  expect(done.run).toMatchObject({ status: "succeeded", error: null })
  expect(done.output).toHaveLength(7)
  // What was done before the cut is what it was, and was tried once.
  expect(done.output.slice(0, before.length)).toEqual(before.map((one: any) => one.output))
  const tried = done.steps.filter((one: any) => before.some((had: any) => had.step === one.step))
  expect(tried.map((one: any) => one.attempt)).toEqual(before.map(() => 1))
  expect(done.steps.filter((one: any) => one.status === "succeeded")).toHaveLength(8)

  // Cut off again while it only waits.
  const asleep = await run(ann, "survivor")
  await until(async () => (await seen(ann, asleep)).run.status === "waiting")
  await cut()
  await start()
  expect((await ended(ann, asleep)).output).toHaveLength(7)
}, 120_000)

test("a machine whose database is locked as it wakes looks again in a moment, not in a minute", async () => {
  await make(
    ann,
    "waker",
    script(
      "waker",
      `  for (const n of [1, 2, 3, 4, 5, 6]) yield* Step.run("step", Effect.sleep(250))
  return 1`,
    ),
  )
  const id = await run(ann, "waker")
  await until(async () => (await seen(ann, id)).steps.length >= 2)
  await cut()
  const unlock = locked("job_runs")
  try {
    await start()
    await until(async () => complained().includes("the machine did not look"))
  } finally {
    unlock()
  }
  const since = Date.now()
  // Twenty seconds of them are those that a run under way is left alone for.
  await until(
    async () => onDisk("job_runs").some((one) => one.id === id && one.status === "succeeded"),
    90_000,
  )
  expect(Date.now() - since).toBeLessThan(45_000)
}, 150_000)

const post = (path: string, headers: Record<string, string>, body = `{"n":1}`) =>
  fetch(`${base}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body,
  })

test("a webhook finds its machine by its address and opens with its own key alone", async () => {
  await make(ann, "hooked", script("hooked", "  return input"))
  const add = async (auth?: string) =>
    JSON.parse((await ann.tool("add_trigger", { job: "hooked", kind: "webhook", auth })).text)
  const { webhook, trigger } = await add()
  expect(webhook.path).toMatch(/^\/hooks\/jobs\/trg_[A-Za-z0-9]+\/[0-9a-f]{64}-[0-9a-f]{20}$/)
  // It says nothing of whose it is.
  expect(webhook.path).not.toContain("ann")
  expect((await ann.ask("GET", "/api/jobs/hooked")).body.job.triggers[0].path).toBe(webhook.path)

  const key = { authorization: `Bearer ${webhook.key}` }
  const taken = await post(webhook.path, key)
  expect(taken.status).toBe(202)
  const { run_id } = (await taken.json()) as { run_id: string }
  const done = await ended(ann, run_id)
  expect(done).toMatchObject({ run: { trigger_kind: "webhook" }, output: { n: 1 } })

  expect((await post(webhook.path, {})).status).toBe(401)
  expect((await post(webhook.path, { authorization: "Bearer jwh_wrong" })).status).toBe(401)
  expect((await fetch(`${base}${webhook.path}`, { headers: key })).status).toBe(405)
  // Without its machine, on another's, on one that nobody has, or for more than itself.
  const [, , , id, machine] = webhook.path.split("/")
  await make(bo, "hooked", script("hooked", "  return input"))
  const bos = JSON.parse(
    (await bo.tool("add_trigger", { job: "hooked", kind: "webhook" })).text,
  ).webhook.path.split("/")[4]
  expect(bos).not.toBe(machine)
  for (const path of [
    `/hooks/jobs/${id}`,
    `/hooks/jobs/${id}/${bos}`,
    `/hooks/jobs/${id}/${"ab".repeat(32)}`,
    `/hooks/jobs/${id}/account-ann-1`,
    `/hooks/jobs/trg_none/${machine}`,
    `${webhook.path}/api/jobs`,
    `/hooks/jobs/..%2F..%2Fapi%2Fjobs/${machine}`,
  ])
    expect({ path, status: (await post(path, key)).status }).toEqual({ path, status: 404 })

  // One that is signed, whose secret the machine keeps sealed.
  const signed = await add("github")
  const body = `{"n":2}`
  const mac = createHmac("sha256", signed.webhook.key).update(body).digest("hex")
  const sent = { "x-hub-signature-256": `sha256=${mac}`, "x-github-delivery": "d1" }
  expect((await post(signed.webhook.path, sent, body)).status).toBe(202)
  expect((await post(signed.webhook.path, sent, body)).status).toBe(409)
  expect((await post(signed.webhook.path, sent, `{"n":3}`)).status).toBe(401)
  const tested = await ann.tool("test_webhook", { trigger: trigger.id })
  expect(JSON.parse(tested.text).status).toBe(202)

  const next = JSON.parse((await ann.tool("rotate_webhook", { trigger: trigger.id })).text)
  expect((await post(webhook.path, key)).status).toBe(401)
  expect(next.webhook.path).toBe(webhook.path)
  expect((await post(webhook.path, { authorization: `Bearer ${next.webhook.key}` })).status).toBe(
    202,
  )
}, 60_000)

test("one account neither sees nor starts another's jobs", async () => {
  await make(
    ann,
    "private",
    script("private", `  yield* waitFor("go", { schema: Schema.String, timeout: "1 hour" })`),
  )
  const id = await run(ann, "private")
  await until(async () => (await seen(ann, id)).run.status === "waiting")
  expect((await bo.tool("list_jobs")).text).not.toContain("private")
  expect((await bo.ask("GET", "/api/jobs/private")).status).toBe(404)
  for (const [method, path, body] of [
    ["GET", `/api/runs/${id}`, undefined],
    ["POST", "/api/jobs/private/runs", {}],
    ["POST", `/api/runs/${id}/cancel`, {}],
    ["POST", `/api/runs/${id}/retry`, {}],
    ["POST", `/api/runs/${id}/events`, { topic: "go", value: "x" }],
    ["PATCH", "/api/jobs/private", { enabled: false }],
  ] as const)
    expect({ path, status: (await bo.ask(method, path, body)).status }).toEqual({
      path,
      status: 404,
    })
  expect((await bo.ask("GET", `/api/runs/${id}/log`)).body.log).toBe("")
  expect((await seen(ann, id)).run.status).toBe("waiting")
  await ann.ask("POST", `/api/runs/${id}/cancel`)
}, 60_000)

test("a script that looks for the machine, its keys, its storage or another run finds nothing", async () => {
  await make(
    ann,
    "other",
    script("other", `  yield* waitFor("go", { schema: Schema.String, timeout: "1 hour" })`),
  )
  const other = await run(ann, "other")
  await make(
    ann,
    "nosy",
    script(
      "nosy",
      `  const got = yield* Step.run("look", Effect.promise(async () => {
    const got: Record<string, unknown> = {}
    const tried = async (name: string, work: () => unknown) => {
      try { got[name] = (await work()) ?? null } catch (error) { got[name] = "refused: " + (error instanceof Error ? error.message : error) }
    }
    const load = (name: string) => import(name)
    await tried("env", async () => Object.keys((await load("cloudflare:" + "workers")).env))
    await tried("process env", () => Object.keys(process.env))
    await tried("exports", async () => {
      const { exports } = await load("cloudflare:" + "workers")
      return exports.default
    })
    await tried("caches", () => typeof caches)
    await tried("socket", async () => { const one = (await load("cloudflare:" + "sockets")).connect("1.1.1.1:80"); await one.opened; return "open" })
    await tried("disk", async () => (await load("node:" + "fs")).readdirSync("/bundle").filter((one: string) => !["main.js", "job", "kit"].includes(one)))
    await tried("globals", () => Object.getOwnPropertyNames(globalThis).filter((one) => /guard|machine|storage|loader|host|sdk|token|seal/i.test(one) && one !== "CacheStorage" && one !== "FileSystemStorageHandle"))
    for (const url of ["http://127.0.0.1:1/", "http://localhost/api/jobs", "http://[::1]/", "http://169.254.169.254/latest", "http://10.0.0.1/", "https://machine.throne.internal/account-bo-22/api/jobs", "https://throne.internal/api/job-sdk/history", "http://throne/"])
      await tried(url, async () => (await fetch(url, { method: "POST" })).status)
    return got
  }))
  // The one thing it has to ask throne with, turned on another run.
  const run = yield* Run
  const asked = yield* Effect.promise(() => (run as any).step("in", () => 1))
  return { got, asked, keys: Object.keys(run) }`,
      `import { Run } from "throne"`,
    ),
  )
  const done = await ended(ann, await run(ann, "nosy"))
  expect(done.run.error).toBeNull()
  const { got, keys } = done.output
  expect(got).toMatchObject({
    env: [],
    "process env": [],
    // What it would call itself by (jobs/alone.ts).
    exports: expect.stringContaining("refused: 'get' on proxy"),
    caches: "undefined",
    disk: [],
    globals: [],
  })
  expect(got.socket).toStartWith("refused")
  for (const [name, answer] of Object.entries(got))
    if (name.startsWith("http")) expect({ name, answer }).toEqual({ name, answer: 403 })
  // What it is given is its own run: nothing there takes another's id.
  expect(keys).not.toContain("ask")
  expect(keys).not.toContain("token")
  expect((await seen(ann, other)).run.status).toBe("waiting")
  // And what a script's calls are answered at on a machine is no route here.
  expect((await ann.ask("POST", "/api/job-sdk/history", { run: other })).status).toBe(404)
}, 60_000)
