// The programs of a cloud machine's jobs, in a container's stand-in (box.ts): `Command` as a script
// has it, what goes in and out, what a run may, what it is counted, and that nothing is left there.
import { expect, test } from "bun:test"
import { as, base, deploy, hosts, onDisk, printed, start, stop, useMachines } from "./running.ts"
import { meter, vars } from "./outside.ts"

useMachines({ ...vars, CONTAINERS: "stand" })
const ann = as("account-ann-1", true)
const bo = as("account-bo-22", true)
type Who = ReturnType<typeof as>

const script = (name: string, body: string) => `import { Effect } from "effect"
import { Command, Script, Step, sleep, secret } from "throne"
const all = <A,>(effect: Effect.Effect<A, unknown>) =>
  effect.pipe(Effect.catch((error: any) => Effect.succeed({ failed: error.message, code: error.code })))
export default Script.make(${JSON.stringify(name)}, { run: Effect.fn(function* (input: any) {
${body}
}) })
void [Step, sleep, secret, all]
`
const make = async (who: Who, name: string, body: string, more: object = {}) => {
  const { isError, text } = await who.tool("create_job", {
    name,
    code: script(name, body),
    ...more,
  })
  if (isError) throw new Error(text)
  return JSON.parse(text).job
}
const until = async <A>(look: () => Promise<A | undefined | false>, ms = 45_000): Promise<A> => {
  for (const over = Date.now() + ms; ; await Bun.sleep(60)) {
    const found = await look().catch(() => undefined)
    if (found) return found
    if (Date.now() > over) throw new Error(`not in time: ${printed().slice(-2000)}`)
  }
}
const begun = async (who: Who, job: string, input?: unknown): Promise<string> =>
  JSON.parse((await who.tool("run_job", { job, ...(input === undefined ? {} : { input }) })).text)
    .run.id
const seen = async (who: Who, id: string) => (await who.ask("GET", `/api/runs/${id}`)).body
const ended = (who: Who, id: string) =>
  until(async () => {
    const found = await seen(who, id)
    return found.run?.ended_at !== null && found
  })
/** Makes a job, runs it once, and answers what it answered. */
let n = 0
const does = async (who: Who, body: string, more: object = {}) => {
  const name = `job-${++n}`
  await make(who, name, body, more)
  const { run, output } = await ended(who, await begun(who, name))
  if (run.status !== "succeeded") throw new Error(run.error)
  return output
}
const write = async (who: Who, path: string, text: string) => {
  const { isError, text: said } = await who.tool("write_file", { path, text, base: "" })
  if (isError) throw new Error(said)
}
const file = async (who: Who, path: string) =>
  JSON.parse((await who.tool("read_file", { path })).text).text
/** The containers that a guard has on its books and nobody said the end of. */
const open = () => onDisk("limits_boxes").filter((one) => one.ended === null)

test("Command.run is what it is on a machine: words, input, folder, variables, and its failures", async () => {
  expect(
    await does(
      ann,
      `const said = yield* Command.run(["echo", "low", "tide ⚓"])
  const read = yield* Command.run(["cat"], { stdin: "from outside" })
  const own = yield* Command.run(["env", "TIDE"], { env: { TIDE: "low" } })
  const how = yield* Command.run(["how"], { cwd: "sub" })
  const bad = yield* all(Command.run(["fail", "3", "no water"]))
  const none = yield* all(Command.run(["nothing-there"]))
  return { said, read: read.out, own: own.out, how: JSON.parse(how.out), bad, none }`,
    ),
  ).toEqual({
    said: { out: "low tide ⚓\n", err: "" },
    read: "from outside",
    own: '"low"',
    how: expect.objectContaining({
      enableInternet: false,
      instance: { vcpu: 0.5, memoryMib: 4096, diskMb: 8000 },
      cwd: "/work/sub",
    }),
    bad: { failed: "no water", code: 3 },
    none: { failed: expect.stringContaining("nothing-there"), code: 127 },
  })
  await until(async () => open().length === 0)
}, 60_000)

test("the job's own files are there, and the machine's that are named; what is to be kept is, and nothing else", async () => {
  await write(ann, "/files/tides/a.txt", "low 06:40")
  await write(ann, "/files/tides/deep/b.txt", "high 12:55")
  const body = `const mine = yield* Command.run(["cat", "words.txt"])
  const a = yield* Command.run(["cat", "/files/tides/deep/b.txt"], { files: ["/files/tides"] })
  yield* Command.run(["write", "/files/out/sum.txt", "19:35"], { keep: ["/files/out"] })
  yield* Command.run(["big", "/files/big.bin", "3500000"], { keep: ["/files/big.bin"] })
  yield* Command.run(["write", "/files/lost.txt", "gone"])
  return {
    mine: mine.out, a: a.out,
    none: yield* all(Command.run(["echo"], { files: ["/files/none.txt"] })),
    left: yield* all(Command.run(["echo"], { keep: ["/files/none.txt"] })),
    away: yield* all(Command.run(["echo"], { files: ["/etc/passwd"] })),
    up: yield* all(Command.run(["echo"], { keep: ["/files/../etc/x"] })),
    huge: yield* all(Command.run(["big", "/files/huge", "70000000"], { keep: ["/files/huge"] })),
  }`
  expect(await does(ann, body, { files: { "words.txt": "my own words" } })).toEqual({
    mine: "my own words",
    a: "high 12:55",
    none: { failed: "there is no /files/none.txt", code: 1 },
    left: { failed: "it left no /files/none.txt", code: 1 },
    away: { failed: expect.stringContaining("is in /files"), code: 1 },
    up: { failed: expect.stringContaining("is in /files"), code: 1 },
    huge: { failed: expect.stringContaining("at most 64 MB"), code: 1 },
  })
  expect(await file(ann, "/files/out/sum.txt")).toBe("19:35")
  const big = await ann.get("/api/file/raw?path=/files/big.bin")
  expect((await big.arrayBuffer()).byteLength).toBe(3_500_000)
  const { text } = await ann.tool("list_files", { path: "/files" })
  expect(text).not.toMatch(/lost|huge|throne-keep/)
}, 60_000)

test("a file that is missing is said before a container is begun", async () => {
  const before = onDisk("limits_boxes").length
  expect(
    await does(ann, `return yield* all(Command.run(["echo"], { files: ["/files/none"] }))`),
  ).toMatchObject({ failed: "there is no /files/none" })
  expect(onDisk("limits_boxes")).toHaveLength(before)
}, 60_000)

test("a secret is among its variables, and in no log, whatever a program prints", async () => {
  await ann.ask("PUT", "/api/secrets", { name: "TIDE_KEY", value: "moonlight-9000", note: "" })
  await make(
    ann,
    "secretive",
    `yield* Command.run(["echo", "the key:", input.word], { log: true })
  const mine = yield* Command.run(["env", "TIDE_KEY"], { log: true })
  const all = JSON.parse((yield* Command.run(["env"])).out)
  return { has: mine.out === '"moonlight-9000"', token: Object.keys(all).filter((one) => /TOKEN|THRONE_URL/.test(one)) }`,
    { settings: { secrets: ["TIDE_KEY"] } },
  )
  const id = await begun(ann, "secretive", { word: "moonlight-9000" })
  const { output } = await ended(ann, id)
  expect(output).toEqual({ has: true, token: [] })
  const log = (await ann.ask("GET", `/api/runs/${id}/log`)).body.log
  expect(log).toContain("the key:")
  expect(log).not.toContain("moonlight")
}, 60_000)

test("cut off while a program goes on, the run finds it again and starts it no second time", async () => {
  await make(
    ann,
    "cut",
    `const said = yield* Step.run("count", Command.run(["count", "9000"], { log: true }))
  return said.out`,
  )
  const id = await begun(ann, "cut")
  await until(async () =>
    ((await ann.ask("GET", `/api/runs/${id}/log`)).body.log as string).includes("begun 1"),
  )
  // The machine alone goes, as at a deploy of Throne's or when it is moved: its containers stay.
  await ann.get("/", { headers: { "x-test-does": "fall" } })
  const { output } = await ended(ann, id)
  expect(output).toBe("begun 1\ndone\n")
}, 90_000)

test("it ends with its run, as the run waits, and when it is cancelled; what waited has a new one", async () => {
  expect(
    await does(
      ann,
      `yield* Step.run("write", Command.run(["write", "here.txt", "1"]))
  yield* sleep("1 second")
  return yield* all(Command.run(["cat", "here.txt"]))`,
    ),
  ).toMatchObject({ failed: expect.stringContaining("No such file") })
  await make(ann, "long", `return yield* Command.run(["count", "600000"])`)
  const id = await begun(ann, "long")
  await until(async () => open().length === 1)
  await ann.tool("cancel_run", { run: id })
  await until(async () => open().length === 0)
}, 60_000)

test("one that says too much, or whose container falls over, fails its Command and nothing more", async () => {
  expect(
    await does(
      ann,
      `const flood = yield* all(Command.run(["flood"]))
  const crash = yield* all(Command.run(["crash"]))
  const after = yield* all(Command.run(["echo", "again"]))
  return { flood, crash, after }`,
    ),
  ).toEqual({
    flood: { failed: expect.stringContaining("more than 2 MB"), code: 137 },
    crash: { failed: expect.stringContaining("container"), code: 137 },
    after: { out: "again\n", err: "" },
  })
}, 60_000)

test("it reaches public names, and neither this throne nor anything private; and only so much", async () => {
  hosts.set("tides.example", async (request) =>
    new URL(request.url).pathname === "/on"
      ? new Response(null, { status: 302, headers: { location: "http://10.0.0.1/" } })
      : new Response(`${request.method} ${await request.text()} ${request.headers.get("cookie")}`),
  )
  expect(
    await does(
      ann,
      `const get = (...to: string[]) => Effect.map(Command.run(["fetch", ...to]), ({ out }) => out)
  return {
    get: yield* get("https://tides.example/low"),
    post: yield* get("http://tides.example/low", "42"),
    inside: yield* get("http://10.0.0.1/"),
    meta: yield* get("http://169.254.169.254/latest"),
    local: yield* get("http://box.internal/"),
    named: yield* get("http://inside.example/"),
    both: yield* get("https://both.example/"),
    nowhere: yield* get("https://nowhere.example/"),
    six: yield* get("http://[fd00::11]:8080/"),
    link: yield* get("http://[fe80::1]/"),
    written: yield* get("http://[::ffff:10.0.0.1]/"),
    on: yield* get("https://tides.example/on"),
    own: yield* get("${new URL(base).origin}/"),
  }`,
    ),
  ).toEqual({
    get: "200 GET  null",
    post: "200 POST 42 null",
    inside: expect.stringMatching(/^403 throne: /),
    meta: expect.stringMatching(/^403 throne: /),
    local: expect.stringMatching(/^403 throne: /),
    named: expect.stringMatching(/^403 throne: /),
    both: expect.stringMatching(/^403 throne: /),
    nowhere: expect.stringMatching(/^403 throne: /),
    six: expect.stringMatching(/^403 throne: /),
    link: expect.stringMatching(/^403 throne: /),
    written: expect.stringMatching(/^403 throne: /),
    // The program follows where it is sent, and so asks here again.
    on: "403 throne: the cloud reaches public addresses only, not 10.0.0.1\n",
    own: expect.stringMatching(/^403 throne: /),
  })
}, 60_000)

test("one at a time where that is what it may: the next waits, and goes on as the first ends", async () => {
  await make(ann, "first", `return (yield* Command.run(["count", "4000"])).out`)
  await make(ann, "second", `return (yield* Command.run(["echo", "mine"])).out`)
  const one = await begun(ann, "first")
  await until(async () => open().length === 1)
  const two = await begun(ann, "second")
  await Bun.sleep(1500)
  expect(open()).toHaveLength(1)
  expect((await seen(ann, two)).run.ended_at).toBeNull()
  // Another account's is another's.
  expect(await does(bo, `return (yield* Command.run(["echo", "bo"])).out`)).toBe("bo\n")
  expect((await ended(ann, one)).run.status).toBe("succeeded")
  expect((await ended(ann, two)).output).toBe("mine\n")
}, 60_000)

test("what it may comes from the meter, which hears how long each was there; at the end a job hears why", async () => {
  const cy = as("account-cy-33", true)
  meter.terms = {
    limits: {
      container_minutes: 2,
      containers_at_once: 3,
      container_size: 2,
      container_run_minutes: 10,
    },
    since: Date.now() - 1000,
    until: Date.now() + 86_400_000,
  }
  try {
    meter.contained.length = 0
    const how = JSON.parse(await does(cy, `return (yield* Command.run(["how"])).out`))
    expect(how.instance).toEqual({ vcpu: 1, memoryMib: 6144, diskMb: 12_000 })
    const told = await until(async () => meter.contained[0])
    expect(told).toMatchObject({ size: 2 })
    expect(told.seconds).toBeGreaterThan(0)
    expect(told.seconds).toBeLessThan(30)
    // Nothing is left of it.
    meter.terms = {
      ...meter.terms,
      limits: { ...meter.terms.limits, container_minutes: 1 },
      until: null,
    }
    expect(await does(cy, `return yield* all(Command.run(["echo"]))`)).toMatchObject({
      failed: expect.stringMatching(
        /^Jobs have run programs here for 1 minute, which is as long as they may/,
      ),
    })
    // With a day on which it goes on, a run that is due waits for that.
    meter.terms = { ...meter.terms, until: Date.now() + 86_400_000 }
    await make(cy, "later", `return yield* Command.run(["echo"])`)
    const id = await begun(cy, "later")
    await Bun.sleep(1500)
    expect((await seen(cy, id)).run).toMatchObject({ status: "queued", ended_at: null })
    const { body } = await cy.ask("GET", "/api/agent-asks")
    expect(JSON.stringify(body)).toContain("Jobs have run programs here")
  } finally {
    meter.terms = null
  }
}, 90_000)

test("what looks at who calls a webhook runs no program, for a stranger's request comes that far", async () => {
  const before = onDisk("limits_boxes").length
  const { isError, text } = await ann.tool("create_job", {
    name: "called",
    code: script("called", "return 1"),
    files: {
      "webhook.ts": `import { Command } from "throne"
import { check, accept } from "throne/webhook"
export default check(() => { void Command.run(["echo"]); return accept() })
`,
    },
  })
  expect({ isError, text }).toMatchObject({
    isError: true,
    text: expect.stringContaining("throne/webhook"),
  })
  expect(onDisk("limits_boxes")).toHaveLength(before)
}, 60_000)

test("a machine that is switched off, or deleted, leaves none", async () => {
  const does = (who: Who, what: string) => who.get("/", { headers: { "x-test-does": what } })
  for (const what of ["rest", "forget"]) {
    const who = as(`account-${what}-9`, true)
    await make(who, "long", `return yield* Command.run(["count", "600000"])`)
    await begun(who, "long")
    await until(async () => open().length === 1)
    expect((await does(who, what)).status).toBe(200)
    expect(open()).toHaveLength(0)
  }
}, 90_000)

test("without containers a job is told that it runs no programs, and what it is told of itself says so", async () => {
  await stop()
  deploy({ CONTAINERS: "" })
  await start()
  expect(await does(bo, `return yield* all(Command.run(["echo"]))`)).toMatchObject({
    failed: expect.stringContaining("no containers"),
  })
  const { result } = await bo.rpc("tools/list", {})
  const said = result.tools.find((one: any) => one.name === "create_job").description
  expect(said).toContain("runs no programs")
}, 60_000)
