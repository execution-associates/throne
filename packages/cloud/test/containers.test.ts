// The programs of a cloud machine's jobs, in a container's stand-in (box.ts): `Command` as a script
// has it, what goes in and out, what a run may, what it is counted, and that nothing is left there.
import { expect, test } from "bun:test"
import { as, base, deploy, hosts, onDisk, printed, start, stop, useMachines } from "./running.ts"
import { meter, vars } from "./outside.ts"
import { place, placed, shown } from "./place.ts"

useMachines({ ...vars, ...placed, CONTAINERS: "stand" })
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

/** How many requests each run's container has counted. */
const asked = () =>
  onDisk("_cf_KV")
    .filter((one) => one.key === "asked")
    .map((one) => {
      const bytes = Buffer.from(one.value as Uint8Array)
      let at = bytes.indexOf("requests") + "requests".length + 1
      let n = 0
      for (let by = 1; ; by *= 128) {
        n += (bytes[at]! & 127) * by
        if (bytes[at++]! < 128) return n / 2
      }
    })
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

test("all the folders kept by one program share the file limit", async () => {
  expect(
    await does(
      ann,
      `yield* Command.run(["lots", "/files/a", "501"])
  return yield* all(Command.run(["lots", "/files/b", "500"], { keep: ["/files/a", "/files/b"] }))`,
    ),
  ).toMatchObject({ failed: expect.stringContaining("at most 1000") })
  const first = await ann.tool("read_file", { path: "/files/a/0" })
  expect(JSON.parse(first.text).kind).toBe("missing")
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

test("a retry rejoins its own program and leaves its edited inputs alone", async () => {
  await write(ann, "/files/retry", "original")
  await make(
    ann,
    "retry-cut",
    `const said = yield* Step.run("count", { retries: 1, backoff: "50 millis" },
    Command.run(["count", "9000", "/files/retry"], { log: true, files: ["/files/retry"], keep: ["/files/retry"] }))
  return said.out`,
  )
  const id = await begun(ann, "retry-cut")
  await until(async () =>
    ((await ann.ask("GET", `/api/runs/${id}/log`)).body.log as string).includes("begun 2"),
  )
  await doors(ann, "fall")
  expect((await ended(ann, id)).output).toBe("begun 2\ndone\n")
  expect(await file(ann, "/files/retry")).toBe("edited")
}, 90_000)

test("concurrent starts take at most eight places", async () => {
  const result = await does(
    ann,
    `return yield* Effect.all(Array.from({ length: 10 }, (_, i) =>
    all(Command.run(["count", "4000", "", String(i)]))), { concurrency: 10 })`,
  )
  expect(
    result.filter((one: { failed?: string }) => one.failed?.includes("at most 8")),
  ).toHaveLength(2)
}, 60_000)

test("a lost reply to a replacement starts it only once", async () => {
  await stands({ replacement: 2 })
  try {
    expect(await does(ann, `return (yield* Command.run(["count", "500"])).out`)).toBe(
      "begun 1\ndone\n",
    )
  } finally {
    await stands({ replacement: 0 })
  }
}, 60_000)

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

// ---- what goes wrong as one begins, is asked too much of, or won't go ---------------------------

const doors = (who: Who, what: string, more: Record<string, string> = {}) =>
  who.get("/", { headers: { "x-test-does": what, ...more } })
const stands = async (how: object) =>
  (await ann.get("/", { headers: { "x-test-how": JSON.stringify(how) } })).json() as Promise<any>
const only = (more: object) =>
  (meter.terms = {
    limits: {
      container_minutes: 600,
      containers_at_once: 5,
      container_run_minutes: 10,
      container_size: 1,
      ...more,
    },
    since: 0,
    until: null,
  })
interface Row {
  readonly since: number
  readonly ended: number | null
  readonly seen: number | null
  readonly kept: number
}
const rows = (id: string) =>
  onDisk("limits_boxes").filter((one) => one.run === id) as unknown as Row[]

test("cancelled while it waits for a place, or as its container begins, a run starts no program", async () => {
  const who = as("account-late-1", true)
  only({ containers_at_once: 1 })
  try {
    await make(who, "holds", `return yield* Command.run(["count", "9000"])`)
    await make(who, "waits", `return yield* Command.run(["count", "600000"])`)
    const one = await begun(who, "holds")
    await until(async () => rows(one).length === 1)
    const two = await begun(who, "waits")
    await Bun.sleep(4000)
    await who.tool("cancel_run", { run: two })
    await ended(who, two)
    await ended(who, one)
    await Bun.sleep(8000)
    expect(rows(two)).toEqual([])

    await stands({ beginMs: 5000 })
    const three = await begun(who, "waits")
    await until(async () => rows(three).length === 1)
    await who.tool("cancel_run", { run: three })
    await ended(who, three)
    await until(async () => rows(three).every((one) => one.ended !== null), 20_000)
    await Bun.sleep(5000)
    expect(rows(three).filter((one) => one.ended === null)).toEqual([])
  } finally {
    await stands({ beginMs: 0 })
    meter.terms = null
  }
}, 120_000)

test("a time limit that passes as the container begins starts nothing, and the next try is the only one", async () => {
  await stands({ beginMs: 5000 })
  try {
    expect(
      await does(
        ann,
        `const late = yield* Command.run(["add", "/sent", "600000"]).pipe(Effect.timeout("500 millis"), Effect.catchCause(() => Effect.succeed("late")))
  yield* Effect.promise(() => new Promise((done) => setTimeout(done, 8000)))
  const none = yield* all(Command.run(["cat", "/sent"]))
  const step = yield* Step.run("send", { retries: 2, backoff: "1 second" }, Effect.suspend(() => {
    const first = !(globalThis as any).again
    ;(globalThis as any).again = true
    return Command.run(["add", "/sent", first ? "600000" : "0"]).pipe(Effect.timeout(first ? "1 second" : "60 seconds"), Effect.catchCause(() => Effect.fail(new Error("too late"))))
  }))
  return { late, none, sent: (yield* Command.run(["cat", "/sent"])).out }`,
      ),
    ).toEqual({
      late: "late",
      none: { failed: expect.stringContaining("No such file"), code: 1 },
      // Once by each try of the step: what was cut off had begun by then.
      sent: "xx",
    })
  } finally {
    await stands({ beginMs: 0 })
  }
}, 120_000)

test("the machine falls as the container begins: the job's own files are there all the same", async () => {
  await stands({ beginMs: 6000 })
  try {
    for (const both of [false, true]) {
      const name = `falls-${both}`
      await make(ann, name, `return (yield* Command.run(["cat", "words.txt"])).out`, {
        files: { "words.txt": "my own words" },
      })
      const id = await begun(ann, name)
      await until(async () => rows(id).length === 1)
      if (both) await doors(ann, "fall-box", { "x-test-run": id })
      await doors(ann, "fall")
      const { run, output } = await ended(ann, id)
      expect({ error: run.error, output }).toEqual({ error: null, output: "my own words" })
    }
  } finally {
    await stands({ beginMs: 0 })
  }
}, 120_000)

test("past what it may ask of the web nothing more is counted, the container ends, and the script hears why", async () => {
  const who = as("account-web-11", true)
  hosts.set("tides.example", () => new Response("low"))
  only({ container_requests: 5 })
  /** The number of requests that is written down, as V8 writes one: after its name an I, and seven bits a byte. */
  try {
    await make(
      who,
      "asks",
      `const first = yield* all(Command.run(["ask", "https://tides.example/", "300"]))
  const again = yield* all(Command.run(["ask", "https://tides.example/", "1000000"]))
  return { first, again }`,
    )
    const id = await begun(who, "asks")
    let most = 0
    const look = setInterval(() => {
      for (const one of asked()) most = Math.max(most, one)
    }, 50)
    const { output } = await ended(who, id)
    clearInterval(look)
    expect(output.first).toEqual({
      failed: expect.stringContaining("asked as much of the web"),
      code: 137,
    })
    // A second container of the run has nothing left either.
    expect(output.again).toMatchObject({ code: 137 })
    expect(most).toBeLessThanOrEqual(6)
    expect(most).toBeGreaterThan(0)
  } finally {
    meter.terms = null
  }
}, 120_000)

test("what many ask of the web at once has room of so much in all, and a little for each; all of it comes whole", async () => {
  const who = as("account-web-13", true)
  const size = 300_000
  // Answers that begin, and say no more until the test has looked.
  const comes = Promise.withResolvers<void>()
  hosts.set(
    "slow.example",
    () =>
      new Response(
        new ReadableStream<Uint8Array>({
          async start(to) {
            to.enqueue(new Uint8Array(1).fill(7))
            await comes.promise
            to.enqueue(new Uint8Array(size).fill(7))
            to.close()
          },
        }),
      ),
  )
  only({})
  try {
    await make(
      who,
      "reads",
      `return (yield* Command.run(["many", "https://slow.example/", "32"])).out`,
    )
    const ids = await Promise.all(Array.from({ length: 5 }, () => begun(who, "reads")))
    const held = async () =>
      (await (await ann.get("/", { headers: { "x-test-held": "1" } })).json()) as {
        now: number
        most: number
      }
    // 5 containers of 32 each are under way: the room is used up, and no more than a little past it.
    const all = 160 * 4096
    const { now, most } = await until(async () => {
      const one = await held()
      // Used up: not one large room is left. Which stream has which changes as their bytes come.
      return one.now > one.most - (64 << 10) && one
      // Five containers have to begin first, which takes long on a busy machine.
    }, 45_000)
    expect(now).toBeLessThanOrEqual(most + all)
    comes.resolve()
    for (const id of ids) expect((await ended(who, id)).output).toBe(String(32 * (size + 1)))
    await until(async () => (await held()).now === 0, 10_000)
  } finally {
    comes.resolve()
    meter.terms = null
  }
}, 120_000)

test("few wait for a turn at the web, each is counted before it does, and nothing is waited for without end", async () => {
  const who = as("account-web-14", true)
  const webs = async () =>
    (await (await ann.get("/", { headers: { "x-test-held": "1" } })).json()) as { waiting: number }
  const turns = async (more: object) =>
    (await ann.get("/", { headers: { "x-test-turns": JSON.stringify(more) } })).json()
  const was = await turns({})
  // Answers that begin, and say no more until they are let; and ones that never begin.
  let comes = Promise.withResolvers<void>()
  hosts.set(
    "slow.example",
    () =>
      new Response(
        new ReadableStream<Uint8Array>({
          async start(to) {
            to.enqueue(new Uint8Array(1))
            await comes.promise
            to.close()
          },
        }),
      ),
  )
  hosts.set("never.example", () => comes.promise.then(() => new Response("late")))
  only({})
  try {
    await turns({ waiting: 8, waitingInAll: 12 })
    for (const [name, url] of [
      ["slow", "https://slow.example/"],
      ["never", "https://never.example/"],
    ])
      await make(
        who,
        name!,
        `return JSON.parse((yield* Command.run(["flood-web", "${url}", "100"])).out)`,
      )
    // 32 are under way, 8 wait, and the others are told at once.
    const one = await begun(who, "slow")
    await until(async () => (await webs()).waiting === 8)
    // Of all here no more than 12 wait.
    const two = await begun(who, "slow")
    await until(async () => (await webs()).waiting === 12)
    // All hundred of each are counted already, the twelve that wait too.
    await until(async () => asked().filter((one) => one === 100).length === 2)
    comes.resolve()
    expect((await ended(who, one)).output).toEqual({ "200": 40, "429": 60 })
    expect((await ended(who, two)).output).toEqual({ "200": 36, "429": 64 })
    expect((await webs()).waiting).toBe(0)

    // One that waited too long is told; an answer that doesn't begin, or stops, is broken off.
    comes = Promise.withResolvers()
    await turns({ waitMs: 1000, answerMs: 4000, readMs: 4000 })
    expect((await ended(who, await begun(who, "never"))).output).toEqual({ "429": 68, "502": 32 })
    expect((await ended(who, await begun(who, "slow"))).output).toEqual({ "429": 68, broke: 32 })

    // One that the program gave up waits no more.
    await turns({ waitMs: 60_000, answerMs: 20_000 })
    await make(
      who,
      "leaves",
      `return JSON.parse((yield* Command.run(["flood-web", "https://never.example/", "40", "1500"])).out)`,
    )
    const gone = await begun(who, "leaves")
    await until(async () => (await webs()).waiting === 8)
    await until(async () => (await webs()).waiting === 0, 8000)
    await ended(who, gone)
  } finally {
    comes.resolve()
    await turns(was)
    meter.terms = null
  }
}, 120_000)

// ---- what a day has of the web, whatever goes out by ------------------------------------------------

const today = (column: "requests" | "web_bytes") =>
  onDisk("limits_days").reduce((sum, one) => sum + Number(one[column] ?? 0), 0)

test("what programs ask and carry is of their machine's day, as numbers alone, and no further than it may", async () => {
  const who = as("account-day-15", true)
  hosts.set("tides.example", () => new Response(new Uint8Array(3_000_000).fill(7)))
  hosts.set("sands.example", () => new Response("x"))
  only({ container_day_mb: 5, container_hosts: 2 })
  try {
    const [requests, bytes] = [today("requests"), today("web_bytes")]
    expect(
      await does(
        who,
        `const get = (url: string) => Effect.map(Command.run(["flood-web", url, "1"]), ({ out }) => out)
  return {
    first: yield* get("https://tides.example/"),
    other: yield* get("https://sands.example/"),
    third: (yield* Command.run(["fetch", "https://late.example/"])).out,
    again: yield* get("https://tides.example/"),
    over: yield* get("https://tides.example/"),
    after: (yield* Command.run(["fetch", "https://sands.example/"])).out,
  }`,
      ),
    ).toEqual({
      first: '{"200":1}',
      other: '{"200":1}',
      // A third host is none of this run's.
      third: expect.stringContaining("as many hosts as they may"),
      again: '{"200":1}',
      // What a day may carry is used up: none begins any more.
      over: '{"429":1}',
      after: expect.stringContaining("carried as much of the web today"),
    })
    expect(today("requests") - requests).toBe(3)
    expect(today("web_bytes") - bytes).toBeGreaterThanOrEqual(6_000_000)
    expect(today("web_bytes") - bytes).toBeLessThan(10_000_000)
  } finally {
    meter.terms = null
  }
}, 90_000)

test("where the deployment has no room, no container begins, and the person hears its words", async () => {
  const who = as("account-full-17", true)
  meter.room = "As many free programs run at this moment as there is room for."
  try {
    expect(await does(who, `return yield* all(Command.run(["echo", "low"]))`)).toMatchObject({
      failed: expect.stringContaining("as there is room for"),
    })
    expect(open()).toHaveLength(0)
    meter.room = null
    expect(await does(who, `return (yield* Command.run(["echo", "low"])).out`)).toBe("low\n")
  } finally {
    meter.room = null
  }
}, 90_000)

test("where room can't be asked for, a free one waits and is tried again by itself, and a plan's begins", async () => {
  const free = as("account-free-18", true)
  const paid = as("account-paid-19", true)
  for (const who of [free, paid])
    await make(who, "low", `return (yield* Command.run(["echo", "low"])).out`)
  meter.roomDown = true
  try {
    // A plan's terms say nothing of room.
    only({})
    expect((await ended(paid, await begun(paid, "low"))).output).toBe("low\n")
    // Free ones say that the deployment holds room for them.
    only({ container_room: 1 })
    const asked = meter.rooms
    const id = await begun(free, "low")
    await until(async () => meter.rooms > asked + 2)
    expect((await seen(free, id)).run.ended_at).toBeNull()
    expect(open()).toHaveLength(0)
    meter.roomDown = false
    expect((await ended(free, id)).output).toBe("low\n")
  } finally {
    meter.roomDown = false
    meter.terms = null
  }
}, 120_000)

test("deletion takes down a shared page even while a container refuses to end", async () => {
  const who = as("account-forget-17", true)
  const { text } = await who.tool("open_page", { title: "Reef", html: "<p>Reef</p>" })
  const { page, tab } = JSON.parse(text)
  const target = { pane: page, id: tab.slice(2) }
  const path = "/api/shared/page"
  const { body } = await who.ask("GET", `${path}?${new URLSearchParams(target)}`)
  expect((await who.ask("POST", path, { ...target, sum: body.sum })).status).toBe(200)
  const machine = await (await doors(who, "machine")).text()
  const visible = () => [...shown.keys()].some((key) => key.startsWith(`${machine}/`))
  expect(visible()).toBe(true)
  await make(who, "long", `return yield* Command.run(["count", "600000"])`)
  await begun(who, "long")
  await until(async () => open().length === 1)
  try {
    await stands({ failsToEnd: 1000 })
    place.down = true
    expect((await doors(who, "forget")).status).toBe(500)
    expect(visible()).toBe(true)
    place.down = false
    expect((await doors(who, "forget")).status).toBe(500)
    expect(open()).toHaveLength(1)
    expect(visible()).toBe(false)
    // The machine can finish independently, but the site must still retry a failed shares call.
    await stands({ failsToEnd: 0 })
    place.down = true
    expect((await doors(who, "forget")).status).toBe(500)
    expect(open()).toHaveLength(0)
  } finally {
    place.down = false
    await stands({ failsToEnd: 0 })
    expect((await doors(who, "forget")).status).toBe(200)
  }
}, 90_000)

test("a machine whose container won't end says that it isn't switched off, until it is", async () => {
  const who = as("account-stays-16", true)
  await make(who, "long", `return yield* Command.run(["count", "600000"])`)
  await begun(who, "long")
  await until(async () => open().length === 1)
  try {
    await stands({ failsToEnd: 1000 })
    expect((await doors(who, "rest")).status).not.toBe(200)
    expect(open()).toHaveLength(1)
    await stands({ failsToEnd: 0 })
    expect((await doors(who, "rest")).status).toBe(200)
    expect(open()).toHaveLength(0)
  } finally {
    await stands({ failsToEnd: 0 })
    await doors(who, "go")
  }
}, 90_000)

test("what is broken off is counted, and another port is none of the web's", async () => {
  const who = as("account-web-12", true)
  hosts.set("tides.example", () => new Response(new Uint8Array(3_000_000)))
  only({ container_mb: 10 })
  try {
    expect(
      await does(
        who,
        `const port = (yield* Command.run(["fetch", "http://tides.example:8443/"])).out
  for (let n = 0; n < 3; n++) yield* Command.run(["break", "https://tides.example/"])
  return { port, last: yield* all(Command.run(["ask", "https://tides.example/", "5"])) }`,
      ),
    ).toEqual({
      port: expect.stringContaining("own ports"),
      last: { failed: expect.stringContaining("asked as much of the web"), code: 137 },
    })
  } finally {
    meter.terms = null
  }
}, 60_000)

test("the time and the web of a run are those of all its containers, and it hears that its time was up", async () => {
  const who = as("account-time-1", true)
  only({ container_run_minutes: 0.2 })
  try {
    const long = `yield* all(Command.run(["count", "60000"]))`
    expect(await does(who, `return [${long}, ${long}]`)).toEqual([
      { failed: expect.stringContaining("all the time that they may"), code: 137 },
      { failed: expect.stringContaining("all together"), code: 1 },
    ])
    // Also once it had stopped to wait.
    expect(
      await does(
        who,
        `yield* Step.run("one", Command.run(["count", "9000"]))
  yield* sleep("1 second")
  return ${long}`,
      ),
    ).toMatchObject({ failed: expect.stringMatching(/all together|all the time that they may/) })
  } finally {
    meter.terms = null
  }
}, 120_000)

test("switched off as one just begins, it ends too, and no other begins", async () => {
  const who = as("account-off-22", true)
  only({})
  meter.slow = 3000
  try {
    await make(who, "long", `return yield* Command.run(["count", "600000"])`)
    const { asks } = meter
    const id = await begun(who, "long")
    // Asked first whether the run may begin, and then for its container. The meter has said yes to that,
    // and it wasn't heard yet.
    await until(async () => meter.asks === asks + 2)
    only({ container_minutes: 0 })
    expect((await doors(who, "end-containers")).status).toBe(200)
    const { run } = await ended(who, id)
    expect(run.error).toContain("no programs")
    expect(rows(id).filter((one) => one.ended === null)).toEqual([])
  } finally {
    meter.slow = 0
    meter.terms = null
  }
}, 60_000)

test("one that won't go is ended until it does, and stands on the books until then", async () => {
  const who = as("account-stay-1", true)
  await make(who, "long", `return yield* Command.run(["count", "600000"])`)
  const id = await begun(who, "long")
  await until(async () => rows(id).length === 1)
  await Bun.sleep(2000)
  await stands({ failsToEnd: 8 })
  await who.tool("cancel_run", { run: id })
  await Bun.sleep(5000)
  expect(rows(id)).toMatchObject([{ ended: null }])
  await until(async () => rows(id)[0]!.ended !== null, 100_000)
  expect((await stands({})).failsToEnd).toBe(0)
}, 150_000)

test("one that is gone without a word is off the books in two minutes, since it was last there", async () => {
  const who = as("account-gone-1", true)
  await make(who, "long", `return yield* all(Command.run(["count", "600000"]))`)
  const id = await begun(who, "long")
  await until(async () => (rows(id)[0]?.seen ?? 0) > 0, 90_000)
  await stands({ vanish: true })
  await doors(who, "fall-box", { "x-test-run": id })
  try {
    await until(async () => rows(id)[0]!.ended !== null, 100_000)
    const [one] = rows(id)
    expect(one!.ended!).toBeLessThanOrEqual(Date.now())
    expect(one!.ended! - one!.since).toBeLessThan(180_000)
    expect((await ended(who, id)).output).toMatchObject({ code: 137 })
  } finally {
    await stands({ vanish: false })
  }
}, 240_000)

test("much that is said comes whole, also to whoever asks again; pieces of nothing are counted", async () => {
  const said = (await does(
    ann,
    `const all = yield* Effect.all([1, 2, 3].map(() => Command.run(["say", "1500000"])), { concurrency: 3 })
  return all.map(({ out }) => { const lines = out.split("\\n"); return [out.length, lines.length - 1, lines.every((one, n) => one === "" || one === n + " low tide ⚓")] })`,
  )) as unknown[]
  expect(said).toHaveLength(3)
  for (const one of said) expect(one).toEqual([expect.any(Number), expect.any(Number), true])
  await stands({ hollow: true })
  try {
    expect(await does(ann, `return yield* all(Command.run(["echo", "low"]))`)).toEqual({
      failed: expect.stringContaining("said more to throne"),
      code: 137,
    })
  } finally {
    await stands({ hollow: false })
  }
}, 120_000)

test("a restart leaves user files alone while a waiting run is cancelled", async () => {
  const who = as("account-left-1", true)
  await make(
    who,
    "waits",
    `yield* Step.run("one", Command.run(["echo", "low"]))
  yield* sleep("1 hour")
  return 1`,
  )
  const id = await begun(who, "waits")
  await until(async () => (rows(id)[0]?.ended ?? 0) > 0)
  await write(who, "/files/.throne-keep/half", "of it")
  await doors(who, "fall")
  await who.tool("cancel_run", { run: id })
  await until(async () => rows(id)[0]!.kept === 0)
  expect(await file(who, "/files/.throne-keep/half")).toBe("of it")
}, 60_000)

test("a lost startup reply reuses the running container and its reservation", async () => {
  const who = as("account-startup-1", true)
  await stands({ loseOpenReply: true })
  try {
    await make(who, "reply", `return (yield* Command.run(["echo","low"])).out`)
    const run = await begun(who, "reply")
    expect((await ended(who, run)).output).toBe("low\n")
    expect(rows(run)).toHaveLength(1)
    expect(rows(run)[0]!.ended).not.toBeNull()
  } finally {
    await stands({ loseOpenReply: false })
  }
}, 60000)

test("a rejected charge never refunds bytes used by a previous run", async () => {
  const who = as("account-refund-1", true)
  hosts.set("tides.example", () => new Response(new Uint8Array(30000)))
  const body = `return yield* all(Command.run(["flood-web", "https://tides.example/", "1"]))`
  await does(who, body)
  const charged = today("web_bytes")
  only({ container_mb: 0 })
  try {
    await does(who, body)
    expect(today("web_bytes")).toBeGreaterThanOrEqual(charged)
  } finally {
    meter.terms = null
  }
}, 60000)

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
