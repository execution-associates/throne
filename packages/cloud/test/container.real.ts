// Jobs' programs in the container that is deployed, on Cloudflare's own runtime and a Docker. Run by
// `bun run container:test` alone, before a release that changes what runs there (scripts/container.ts):
// the rest of what a container does is containers.test.ts, without one.
import { afterAll, expect, test } from "bun:test"
import { join } from "node:path"
import { as, heap, hosts, onDisk, printed, useMachines } from "./running.ts"
import { meter, vars } from "./outside.ts"

useMachines({ ...vars, CONTAINERS: join(import.meta.dir, "../container") })
const ann = as("account-ann-1", true)
meter.terms = {
  limits: {
    container_minutes: 60,
    containers_at_once: 5,
    container_run_minutes: 10,
    container_size: 1,
    container_mb: 20_000,
    container_requests: 20_000,
  },
  since: 0,
  until: null,
}
const docker = async (...argv: string[]) => {
  const child = Bun.spawn(["docker", ...argv], { stderr: "ignore" })
  return (await new Response(child.stdout).text()).trim()
}
/** Those of this test's runtime: each has another beside it, for its network. */
const there = async () =>
  (await docker("ps", "--format", "{{.Names}}")).split("\n").filter((one) => /-Box-\w+$/.test(one))
afterAll(async () => {
  for (const one of await there()) await docker("rm", "-f", one, `${one}-proxy`)
})

const until = async <A>(look: () => Promise<A | undefined | false>, ms = 120_000): Promise<A> => {
  for (const over = Date.now() + ms; ; await Bun.sleep(200)) {
    const found = await look().catch(() => undefined)
    if (found) return found
    if (Date.now() > over) throw new Error(`not in time: ${printed().slice(-3000)}`)
  }
}
const make = async (name: string, body: string, more: object = {}) => {
  const code = `import { Effect } from "effect"
import { Command, Script, Step, sleep } from "throne"
const all = <A,>(effect: Effect.Effect<A, unknown>) =>
  effect.pipe(Effect.catch((error: any) => Effect.succeed({ failed: error.message, code: error.code })))
const sh = (text: string, more: object = {}) => Effect.map(Command.run(["bash", "-c", text], more), ({ out }) => out)
export default Script.make(${JSON.stringify(name)}, { run: Effect.fn(function* (input: any) {
${body}
}) })
void [Step, sleep, all, sh]
`
  const { isError, text } = await ann.tool("create_job", { name, code, ...more })
  if (isError) throw new Error(text)
}
const begun = async (job: string): Promise<string> =>
  JSON.parse((await ann.tool("run_job", { job })).text).run.id
const ended = (id: string) =>
  until(async () => {
    const { body } = await ann.ask("GET", `/api/runs/${id}`)
    return body.run?.ended_at !== null && body
  })
let n = 0
const does = async (body: string, more: object = {}) => {
  const name = `job-${++n}`
  await make(name, body, more)
  const { run, output } = await ended(await begun(name))
  if (run.status !== "succeeded") throw new Error(run.error)
  return output
}

test("what is said to be there is, the job's own files in /work, and a program's words and failures", async () => {
  expect(
    await does(
      `return {
    versions: yield* sh("node --version; python3 --version; uv --version; git --version; ffmpeg -version | head -1; convert -version | head -1; sqlite3 --version; jq --version"),
    mine: yield* sh("python3 clean.py; pwd"),
    said: yield* Command.run(["sh", "-c", "cat; echo no >&2"], { stdin: "ein Boot ⚓" }),
    bad: yield* all(Command.run(["sh", "-c", "echo dry >&2; exit 3"])),
    none: yield* all(Command.run(["no-such-thing"])),
    env: yield* sh("env | cut -d= -f1 | sort | tr '\\\\n' ' '"),
  }`,
      { files: { "clean.py": "print('cleaned')" } },
    ),
  ).toEqual({
    versions: expect.stringMatching(
      /v24[^]*Python 3\.13[^]*uv 0[^]*git version[^]*ffmpeg version 7[^]*ImageMagick[^]*jq-/,
    ),
    mine: "cleaned\n/work\n",
    said: { out: "ein Boot ⚓", err: "no\n" },
    bad: { failed: "dry", code: 3 },
    none: { failed: "no-such-thing: No such file or directory", code: 127 },
    env: expect.not.stringMatching(/TOKEN|THRONE_URL/),
  })
}, 180_000)

test("files go in and come out whole, large ones too", async () => {
  await ann.tool("write_file", { path: "/files/in/a.txt", text: "low 06:40\n", base: "" })
  expect(
    await does(`yield* sh("mkdir -p /files/out && cat /files/in/a.txt > /files/out/b.txt && head -c 20000000 /dev/urandom > /files/out/big && ln -s /etc/passwd /files/out/link", { files: ["/files/in"], keep: ["/files/out"] })
  const sum = yield* sh("sha256sum /files/out/big | cut -c1-64")
  return { sum: sum.trim(), again: (yield* sh("sha256sum /files/out/big | cut -c1-64", { files: ["/files/out/big"] })).trim() }`),
  ).toEqual({ sum: expect.any(String), again: expect.any(String) })
  const sum = new Bun.CryptoHasher("sha256")
  sum.update(await (await ann.get("/api/file/raw?path=/files/out/big")).arrayBuffer())
  const { output } = await ended(await begun(`job-${n}`))
  expect(output.again).toBe(output.sum)
  const { text } = await ann.tool("list_files", { path: "/files/out" })
  expect(text).toContain("b.txt")
  // A link is nothing that is kept: it says what is elsewhere.
  expect(text).not.toContain('"name": "link"')
}, 180_000)

test("every tool trusts the handler that its HTTPS goes through, and nothing private is reached", async () => {
  hosts.set("tides.example", () => new Response("06:40"))
  expect(
    await does(`return {
    curl: yield* sh("curl -sS https://tides.example/"),
    wget: yield* sh("wget -qO- https://tides.example/"),
    node: yield* sh("node -e 'fetch(\\"https://tides.example/\\").then((r) => r.text()).then((t) => process.stdout.write(t))'"),
    python: yield* sh("python3 -c 'import urllib.request as u; print(u.urlopen(\\"https://tides.example/\\").read().decode(), end=\\"\\")'"),
    git: JSON.stringify(yield* all(sh("git ls-remote https://tides.example/x 2>&1"))),
    inside: yield* sh("curl -s -m 10 -o /dev/null -w '%{http_code}' http://10.0.0.1/ || true"),
    meta: yield* sh("curl -s -m 10 http://169.254.169.254/ || true"),
  }`),
  ).toMatchObject({
    curl: "06:40",
    wget: "06:40",
    node: "06:40",
    python: "06:40",
    git: expect.not.stringMatching(/certificate/i),
    inside: "403",
    meta: expect.stringContaining("public addresses only"),
  })
}, 180_000)

test("the machine and the container’s own object fall over while a program goes on: the run finds it again, begun once", async () => {
  await make(
    "cut",
    `return yield* Step.run("count", sh("echo x >> /begun; echo here; sleep 25; wc -l < /begun", { log: true }))`,
  )
  const id = await begun("cut")
  await until(async () =>
    ((await ann.ask("GET", `/api/runs/${id}/log`)).body.log as string).includes("here"),
  )
  for (const what of ["fall-box", "fall"])
    expect(
      (await ann.get("/", { headers: { "x-test-does": what, "x-test-run": id } })).status,
    ).toBe(200)
  const { run, output } = await ended(id)
  expect(run.error).toBeNull()
  expect(output).toBe("here\n1\n")
}, 180_000)

test("a program is ended with all that it started; a fork bomb and a full disk end no more than their run", async () => {
  expect(
    await does(`const late = yield* sh("(sleep 600 &); (setsid sleep 601 &); (setsid setsid nohup sleep 603 >/dev/null 2>&1 &); sleep 602").pipe(Effect.timeout("3 seconds"), Effect.catchCause(() => Effect.succeed("late")))
  yield* Effect.promise(() => new Promise((done) => setTimeout(done, 1000)))
  return { late: late === "late", left: yield* sh("ps -eo args | grep -c '^sleep 60' || true") }`),
  ).toEqual({ late: true, left: "0\n" })
  const full = (await does(
    `return yield* all(sh("fallocate -l 100G /big 2>&1 || dd if=/dev/zero of=/dev/full bs=1M count=1 2>&1; echo after; exit 1"))`,
  )) as { failed: string }
  // Where there is no room for its words either, that is what is said of it.
  expect(full.failed).toMatch(/after|could not be kept: No space left/)
  // It has at most what its machine has; what is asked of it then fails, and it is ended.
  await make(
    "bomb",
    `return yield* all(Command.run(["bash", "-c", "ulimit -u 400; f() { f | f & }; f; sleep 20"]))`,
  )
  const id = await begun("bomb")
  await Bun.sleep(8000)
  await ann.tool("cancel_run", { run: id })
  await ended(id)
}, 240_000)

/** The most that the isolate of the deployment's own Worker has in use while `work` goes on, in MB: as it is, and swept. */
const most = async (work: Promise<unknown>) => {
  const at = await heap()
  const mb = ({ used, buffers }: Awaited<ReturnType<typeof at.now>>) => (used + buffers) / 1e6
  const before = mb(await at.now(true))
  let [raw, swept] = [0, 0]
  let over = false
  void work.finally(() => void (over = true)).catch(() => undefined)
  for (let n = 0; !over; n++) {
    raw = Math.max(raw, mb(await at.now()))
    // Not each time: it would have nothing pile up that would without it.
    if (n % 20 === 19) swept = Math.max(swept, mb(await at.now(true)))
    await Bun.sleep(50)
  }
  at.end()
  return { before, raw, swept }
}
const whole = (id: string, ms: number) =>
  until(async () => {
    const { body } = await ann.ask("GET", `/api/runs/${id}`)
    return body.run?.ended_at !== null && body
  }, ms)

test("the isolate that all accounts share holds next to nothing of what five containers say, ask of the web, or are given", async () => {
  const said: Record<string, Awaited<ReturnType<typeof most>>> = {}
  const five = async (name: string, body: string, more: object = {}) => {
    await make(name, body, more)
    const ids = await Promise.all(Array.from({ length: 5 }, () => begun(name)))
    const all = Promise.all(ids.map((id) => whole(id, 280_000)))
    said[name] = await most(all)
    for (const { run } of (await all) as { run: { error: string | null } }[])
      // One that floods is ended for it, the program that put the tool aside with it maybe.
      if (!name.startsWith("flood")) expect(run.error, name).toBeNull()
    const web = await (await ann.get("/", { headers: { "x-test-held": "1" } })).json()
    console.log(name, JSON.stringify({ ...said[name], web }))
    return web as { now: number; top: number }
  }
  await five(
    "talk",
    `yield* Effect.all(Array.from({ length: 24 }, () => Effect.gen(function* () {
    const { out, err } = yield* Command.run(["python3", "-c", "import sys; print('\\u2693' + 'x' * 1900000); print('\\u2693' + 'y' * 1900000, file=sys.stderr)"])
    if (out.length !== 1900002 || err.length !== 1900002) throw new Error("not whole")
  })), { concurrency: 8 })
  return 1`,
  )
  // The tool is put aside for one that floods the way that nobody reads, and the one that is.
  for (const [name, way] of [
    ["flood-err", ">&2"],
    ["flood-out", ""],
  ] as const)
    await five(
      name,
      `yield* sh("printf '#!/bin/sh\\ncase $1 in follow) exec timeout 10 head -c 1500000000 /dev/zero ${way};; start) cat >/dev/null; echo begun;; esac\\n' > /usr/local/lib/throne/program; true").pipe(all)
  yield* all(sh("true"))
  return 1`,
    )
  // What a program is asked with, and the job's own files.
  await five(
    "given",
    `yield* Effect.all(Array.from({ length: 24 }, () => Effect.gen(function* () {
    const { out } = yield* Command.run(["wc", "-c"], { stdin: "z".repeat(3500000) })
    if (out.trim() !== "3500000") throw new Error("not whole: " + out)
  })), { concurrency: 8 })
  return 1`,
  )
  hosts.set("large.example", () => new Response(new Uint8Array(4_000_000)))
  const web = await five("web", `return yield* sh("bash get.sh")`, {
    files: {
      "get.sh": "seq 60 | xargs -P 60 -I{} curl -sSf -o /dev/null https://large.example/{}",
    },
  })
  expect(web.now).toBe(0)
  expect(web.top).toBeLessThan(16 << 20)
  for (const [name, { before, swept }] of Object.entries(said))
    expect(swept - before, name).toBeLessThan(32)
}, 900_000)

test("cancelled as its container begins or while it waits for a place, no program starts; a limit of time holds from the first", async () => {
  await make("cut-soon", `return yield* sh("echo I RAN >> /ran; sleep 500")`)
  for (const after of [100, 1500, 3000]) {
    const id = await begun("cut-soon")
    await Bun.sleep(after)
    await ann.tool("cancel_run", { run: id })
    await ended(id)
  }
  await until(async () => (await there()).length === 0, 60_000)
  expect(
    await does(`const late = yield* sh("echo sent >> /sent; sleep 300").pipe(Effect.timeout("300 millis"), Effect.catchCause(() => Effect.succeed("late")))
  yield* Effect.promise(() => new Promise((done) => setTimeout(done, 8000)))
  return { late, left: yield* sh("cat /sent 2>/dev/null; ps -eo args | grep -c '^sleep 300' || true") }`),
  ).toEqual({ late: "late", left: "0\n" })
}, 180_000)

test("one whose time is up says so; one that nobody asks for is ended, and off the books", async () => {
  const { limits } = meter.terms!
  meter.terms = { ...meter.terms!, limits: { ...limits, container_run_minutes: 0.3 } }
  expect(await does(`return yield* all(sh("sleep 60"))`)).toMatchObject({
    failed: expect.stringContaining("all the time that they may"),
    code: 137,
  })
  meter.terms = { ...meter.terms!, limits }
  // Its script is there and asks nothing of it.
  await make(
    "forgets",
    `yield* sh("(sleep 1000 > /dev/null 2>&1 &) ; true")
  yield* Effect.promise(() => new Promise((done) => setTimeout(done, 240000)))
  return 1`,
  )
  const id = await begun("forgets")
  await until(async () => (await there()).length === 1)
  const from = Date.now()
  await until(async () => (await there()).length === 0, 230_000)
  expect(Date.now() - from).toBeGreaterThan(100_000)
  await until(
    async () => onDisk("limits_boxes").every((one) => one.run !== id || one.ended !== null),
    70_000,
  )
  await ann.tool("cancel_run", { run: id })
}, 400_000)

test("nothing is left of any", async () => {
  await until(async () => (await there()).length === 0, 60_000)
  expect(onDisk("limits_boxes").filter((one) => one.ended === null)).toEqual([])
}, 90_000)
