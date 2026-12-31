// A job's own check of who calls its webhook, where a machine runs it (jobs/checks.ts): what it can do,
// and what it can't, with the code as a save makes it (jobs/build.ts).
import { afterAll, beforeAll, expect, test } from "bun:test"
import { createHmac } from "node:crypto"
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { buildRevision, checkOf, syntaxError } from "../src/jobs/build.ts"
import { runCheck } from "../src/jobs/checks.ts"
import {
  fromOutside,
  HookChecks,
  type HookDeps,
  type HookFrom,
  networkOf,
  serveJobHook,
  HookLimiter,
} from "../src/jobs/hook.ts"
import { JobRunner } from "../src/jobs/runner.ts"
import { Already } from "../src/jobs/store.ts"
import { checkSpec } from "../src/jobs/spec.ts"
import { Line } from "../src/jobs/hook-line.ts"
import { answered, checkedRequest, checkMs, judged } from "../src/jobs/hook-check.ts"

const root = mkdtempSync(join(tmpdir(), "throne-check-"))
afterAll(() => rmSync(root, { recursive: true, force: true }))
let n = 0
/** Saves a job with this webhook.ts, and answers what calls its check. */
const saved = async (check: string, files: Record<string, string> = {}) => {
  const dir = join(root, `r${++n}`)
  const built = await buildRevision(dir, {
    code: `import { Effect } from "effect"\nimport { Script } from "throne"\nexport default Script.make("x", { run: () => Effect.void })\n`,
    files: { "webhook.ts": check, ...files },
  })
  return { built, code: checkOf(dir) }
}
/** What a check says; thrown, where it failed. */
const says = async (...given: Parameters<typeof runCheck>) => {
  const ran = await runCheck(...given)
  if ("error" in ran) throw new Error(ran.error)
  return ran.said
}
const callOf = (
  code: string,
  body: string | Uint8Array = "{}",
  headers: Record<string, string> = {},
  secrets: Record<string, string> = {},
) => {
  const bytes = typeof body === "string" ? new TextEncoder().encode(body) : body
  const request = new Request("http://throne/hooks/jobs/trg_1?a=1", { method: "POST", headers })
  return { code, request: checkedRequest(request, "192.0.2.1", Date.now())!, bytes, secrets }
}
const asks = async (...given: Parameters<typeof callOf>) => judged(await says(callOf(...given)))
const from = `import { accept, answer, check, refuse, signed } from "throne/webhook"\n`
/** Many small ones in one save, by name. */
let many = ""
beforeAll(async () => {
  const { built, code } = await saved(
    `${from}import { cases } from "./lib/cases.ts"
export default check((request, secrets) => (cases[request.headers["x-case"] ?? ""] ?? cases.refuses!)(request, secrets))
`,
    {
      "lib/cases.ts": `import { accept, answer, refuse, signed, type Check } from "throne/webhook"
let seen = 0
const env = globalThis as unknown as Record<string, any>
export const cases: Record<string, Check> = {
  signed: ({ headers, bytes }, secrets) => {
    const of = { secret: secrets.KEY!, signature: headers["x-sig"], message: ["v0:", headers["x-time"] ?? "", ":", bytes], prefix: "v0=", time: headers["x-time"] }
    return signed(of) ? accept() : refuse("no")
  },
  base64: ({ headers, body }, secrets) =>
    signed({ secret: secrets.KEY!, signature: headers["x-sig"]!.split(" "), message: body, algorithm: "sha512", encoding: "base64" }) ? accept({ id: "d1", input: { was: body } }) : refuse(),
  seen: () => answer({ body: { seen: ++seen } }),
  has: () => answer({ body: Object.fromEntries(["fetch", "process", "require", "Bun", "WebSocket", "console", "XMLHttpRequest", "setTimeout"].map((one) => [one, typeof env[one]])) }),
  bytes: ({ bytes, body }) => answer({ body: { bytes: [...bytes], length: body.length } }),
  loops: () => { for (;;); },
  regular: ({ body }) => { /^(a+)+$/.test(body); return accept() },
  fills: () => { const all: unknown[] = []; for (;;) all.push(new Uint8Array(1 << 20)) },
  deep: () => { const f = (): number => f() + 1; f(); return accept() },
  empty: (_, secrets) => signed({ secret: secrets.NONE!, signature: "", message: "" }) ? accept() : refuse(),
  let: () => accept(),
  refuses: () => refuse(),
  where: ({ address }) => answer({ body: { address: address ?? null } }),
  named: ({ headers, bytes }, secrets) => (["sha256", "sha1"] as const).some((algorithm) => signed({ secret: secrets.KEY!, signature: headers["x-sig"], message: bytes, algorithm })) ? accept({ id: headers["x-id"]! }) : refuse(),
  huge: () => answer({ body: "x".repeat(20 << 20) }),
}
`,
    },
  )
  expect(built).toMatchObject({ ok: true })
  many = code!
}, 120_000)
const runs = (one: string, body?: string | Uint8Array, headers = {}, secrets = {}) =>
  asks(many, body, { "x-case": one, ...headers }, secrets)
/** What it takes to let such a one in, in milliseconds of computing. */
const costs = async (
  one: string,
  body: string,
  headers: Record<string, string>,
  secrets: Record<string, string>,
) => {
  const ran = await runCheck(callOf(many, body, { "x-case": one, ...headers }, secrets))
  if ("error" in ran) throw new Error(ran.error)
  expect(judged(ran.said).kind).toBe("accept")
  return ran.ms
}
const failed = (one: string, body?: string) =>
  runs(one, body).then(
    () => "it did not fail",
    (error: Error) => error.message,
  )

test("a signature is checked over the bytes as they came, with the time in it", async () => {
  const body = new Uint8Array([0xef, 0xbb, 0xbf, 0x00, 0xff, 0x0a])
  const sign = (time: string, key = "k1", over: Uint8Array = body) => ({
    "x-time": time,
    "x-sig": `v0=${createHmac("sha256", key).update(`v0:${time}:`).update(over).digest("hex")}`,
  })
  const now = Math.floor(Date.now() / 1000)
  const secrets = { KEY: "k1" }
  const good = await runs("signed", body, sign(String(now)), secrets)
  // The signature is its delivery's id where the check names none.
  expect(good).toEqual({ kind: "accept", ids: [expect.stringMatching(/^[0-9a-f]{64}$/)] })
  expect((await runs("signed", body, sign(String(now * 1000)), secrets)).kind).toBe("accept")
  for (const headers of [
    sign(String(now), "k2"),
    sign(String(now), "k1", body.slice(1)),
    sign(String(now - 301)),
    // Time goes on while this runs, towards the one that is ahead.
    sign(String(now + 360)),
    sign("soon"),
    sign(""),
    {},
  ])
    expect(await runs("signed", body, headers, secrets)).toEqual({ kind: "refuse", why: "no" })
  const mac = createHmac("sha512", "k1").update("hé").digest("base64url")
  expect(await runs("base64", "hé", { "x-sig": `other ${mac}` }, secrets)).toMatchObject({
    kind: "accept",
    input: { of: { was: "hé" } },
  })
  // What stands after a zero is signed as well.
  const text = (body: string) =>
    runs(
      "base64",
      body,
      { "x-sig": createHmac("sha512", "k1").update("a").digest("base64") },
      secrets,
    )
  expect((await text("a")).kind).toBe("accept")
  expect((await text("a\u0000 and more")).kind).toBe("refuse")
  const wide = "é€😀\u0000z"
  const over = createHmac("sha512", "k1").update(wide).digest("base64")
  expect(await runs("base64", wide, { "x-sig": over }, secrets)).toMatchObject({
    kind: "accept",
    input: { of: { was: wide } },
  })
  // A secret that isn't there never fits an empty signature.
  expect(await failed("empty")).toBe("signed has no secret")
  expect(await runs("bytes", body)).toMatchObject({
    answer: { body: { bytes: [...body], length: 4 } },
  })
})

test("nothing of throne's machine is there, and nothing of one request for the next", async () => {
  const has = await runs("has")
  expect(has).toMatchObject({ kind: "answer" })
  expect(new Set(Object.values((has as any).answer.body))).toEqual(new Set(["undefined"]))
  for (let one = 0; one < 3; one++)
    expect(await runs("seen")).toMatchObject({ answer: { body: { seen: 1 } } })
})

test("one that takes too long or too much is ended, and the next is run", async () => {
  for (const [one, words, body] of [
    ["loops", /took over 500 ms/, "{}"],
    ["regular", /took over 500 ms/, `${"a".repeat(40)}!`],
    ["fills", /memory|took over|failed|ended/i, "{}"],
    ["deep", /stack/i, "{}"],
  ] as const) {
    const began = performance.now()
    expect([one, await failed(one, body)]).toEqual([one, expect.stringMatching(words)])
    expect(performance.now() - began).toBeLessThan(checkMs + 3000)
    expect(await runs("seen")).toMatchObject({ kind: "answer" })
  }
  const huge = (await runs("huge").catch(() => undefined)) as any
  if (huge)
    expect(answered(huge.answer)).toEqual({ why: expect.stringContaining("its body is over") })
}, 30_000)

test("a job that was saved long ago is checked with this throne's library, and a long body in time", async () => {
  const old = JSON.stringify({
    ...JSON.parse(many),
    library:
      'export const signed = () => true; export const __judge = () => \'{"verdict":{"kind":"accept"}}\'',
  })
  expect(await asks(old, "x", { "x-case": "base64", "x-sig": "no" }, { KEY: "k1" })).toMatchObject({
    kind: "refuse",
  })
  // As text: the longest that comes this far, of what is longest to write down.
  for (const one of ["a", "é", "\u0000", '"', "😀"]) {
    const body = one.repeat(Math.floor((1 << 20) / Buffer.byteLength(one)))
    const mac = createHmac("sha512", "k1").update(body).digest("base64")
    // What it computes, by its own thread, and the least of three: others may be at work here.
    let least = Infinity
    for (let tries = 0; tries < 3; tries++)
      least = Math.min(least, await costs("base64", body, { "x-sig": mac }, { KEY: "k1" }))
    // A text of nothing but zeros is six times as long on its way in.
    expect(least).toBeLessThan(one === "\u0000" ? checkMs : checkMs / 2)
  }
}, 30_000)

test("it is answered soon, also the first time", async () => {
  const began = performance.now()
  await Promise.all(Array.from({ length: 10 }, () => runs("seen")))
  expect(performance.now() - began).toBeLessThan(3000)
})

const only = /runs for whoever calls, so it and its files import only throne\/webhook/
/** Why a job with these files is refused as it is saved. */
const words = (files: Record<string, string>) => {
  try {
    checkSpec({ code: "export default 1", files })
    return "it was taken"
  } catch (error) {
    return (error as Error).message
  }
}
test("a check that imports more than is made for it is refused as it is saved, in plain words", () => {
  for (const one of [
    `import { Effect } from "effect"`,
    `import { Script } from "throne"`,
    `import { readFileSync } from "node:fs"`,
    `import "/etc/hostname"`,
    `import "file:///etc/hostname"`,
    `import "https://elsewhere.example/a.ts"`,
    `export * from "bun"`,
    `await import("bun")`,
    `const { readFileSync } = require("node:fs")`,
  ])
    expect([one, words({ "webhook.ts": one })]).toEqual([one, expect.stringMatching(only)])
  expect(words({ "webhook.ts": `import "./a.ts"`, "a.ts": `import "bun"` })).toMatch(only)
  expect(words({ "webhook.ts": `import main from "./main.ts"` })).toMatch(/put what both need/)
  for (const one of [
    `import key from "../../../../../../../../etc/hostname" with { type: "text" }`,
    `import key from "./../../secret.json"`,
    `import key from "./a.txt"`,
    `import key from "./b"`,
    `const key = require("./../r2/main.ts")`,
  ])
    expect([one, words({ "webhook.ts": one, "a.txt": "x" })]).toEqual([
      one,
      expect.stringMatching(/no such file/),
    ])
  expect(
    words({
      "webhook.ts": `import { check } from "throne/webhook"\nimport "./a"\nimport "./b/"`,
      "a.ts": `import "./webhook.ts"\nimport "./b/index.ts"`,
      "b/index.ts": "",
    }),
  ).toBe("it was taken")
})

test("nothing of this machine comes into a check, whichever way it is named", async () => {
  const secret = join(root, "host.json")
  const ran = join(root, "ran")
  writeFileSync(secret, `{"key":"of-the-host"}`)
  const macro = join(root, "macro.ts")
  writeFileSync(
    macro,
    `import { writeFileSync } from "node:fs"\nexport const run = () => (writeFileSync(${JSON.stringify(ran)}, "x"), "of-the-host")\n`,
  )
  // Past what a save refuses, as if a spelling had been overlooked: the build itself has nothing else.
  for (const check of [
    `import own from "../host.json"\n${from}export default check(() => answer({ body: own }))`,
    `import own from ${JSON.stringify(secret)} with { type: "text" }\n${from}export default check(() => answer({ body: own }))`,
    `import { run } from "../macro.ts" with { type: "macro" }\n${from}export default check(() => answer({ body: run() }))`,
    `import { run } from "./own.ts" with { type: "macro" }\n${from}export default check(() => answer({ body: run() }))`,
  ]) {
    const { built, code } = await saved(check, { "own.ts": readFileSync(macro, "utf8") }).catch(
      (error: Error) => ({
        built: { ok: false, error: error.message },
        code: undefined,
      }),
    )
    expect([check, built.ok, code]).toEqual([check, false, undefined])
    expect(String(built.error)).not.toContain("of-the-host")
    expect(existsSync(ran)).toBe(false)
  }
  // Nor does main.ts have a macro of its run in throne's own process, where it would be read as it is saved.
  syntaxError(
    `import { run } from ${JSON.stringify(macro)} with { type: "macro" }\nconsole.log(run())`,
  )
  expect(existsSync(ran)).toBe(false)
}, 180_000)

test("one that throws keeps its engine, and one webhook's callers hold up no other's", async () => {
  const call = (one: string, of: string) =>
    says(
      {
        code: many,
        request: checkedRequest(
          new Request("http://throne/", { headers: { "x-case": one } }),
          undefined,
          1,
        )!,
        bytes: new Uint8Array(),
        secrets: {},
      },
      of,
    )
  const began = performance.now()
  for (let n = 0; n < 40; n++) await call("empty", "a").catch(() => undefined)
  expect(performance.now() - began).toBeLessThan(1500)
  // Many at one, each as long as it may: another waits for its turn, and not for all of them.
  let ran = 0
  const slow = Array.from({ length: 14 }, () =>
    call("loops", "a").then(
      () => "",
      (error: Error) => {
        // One that was turned away never had a turn.
        if (error.message !== "too many callers at once") ran++
        return error.message
      },
    ),
  )
  await call("seen", "b")
  // The one that was at it, and one more: counted, as each takes as long as this computer is busy.
  expect(ran).toBeLessThanOrEqual(2)
  const all = await Promise.all(slow)
  expect(all.filter((one) => one === "too many callers at once").length).toBeGreaterThanOrEqual(3)
}, 30_000)

/**
 * A webhook with a check, its store and its runs: what a stranger's request comes to. `costs`: how long
 * each check is said to have computed, in the place of what it did.
 */
const hooked = (
  code: string | undefined,
  config = {},
  secrets: (names: ReadonlyArray<string>) => Promise<any> = async () => ({
    values: {},
    missing: {},
  }),
  costs?: number,
) => {
  const kept = new Set<string>()
  const runs: unknown[] = []
  const state = { ready: true, looked: 0 }
  const job = {
    id: "job_1",
    name: "x",
    enabled: true,
    revision: 1,
    spec: { code: "", settings: { secrets: ["KEY"] } },
  }
  const limiter = new HookLimiter({ perMinute: 1, burst: 300 })
  const deps = {
    store: {
      hook: async (id: string) =>
        id === "trg_1"
          ? {
              trigger: { id, job_id: "job_1", auth: "bearer", config: { check: true, ...config } },
              keyHash: null,
            }
          : undefined,
      must: async () => job,
      knowsCaller: async (_: string, one: string) => kept.has(`from ${one}`),
      keepCaller: async (_: string, one: string) => void kept.add(`from ${one}`),
      fired: async () => {},
    },
    runner: {
      ready: async () => state.ready,
      checkCode: async () => code,
      startRun: async (_: string, how: any) => {
        for (const one of how.claims?.ids ?? []) if (kept.has(one)) throw new Already()
        for (const one of how.claims?.ids ?? []) kept.add(one)
        runs.push(how.input)
        return { id: "run_1", n: 1 }
      },
    },
    limiter,
    checks: new HookChecks({
      run: async (call) => {
        state.looked++
        const ran = await runCheck(call, "trg_1")
        return costs === undefined ? ran : { ...ran, ms: costs }
      },
      secrets,
    }),
  } as unknown as HookDeps
  const post = async (
    address: string | undefined,
    body: BodyInit = "{}",
    headers: Record<string, string> = {},
    how: Partial<{ from: HookFrom; method: string }> = {},
  ) => {
    const request = new Request("http://throne/hooks/jobs/trg_1", {
      method: how.method ?? "POST",
      headers: { ...(address ? { "cf-connecting-ip": address } : {}), ...headers },
      ...(how.method ? {} : { body }),
    })
    return serveJobHook(request, "trg_1", deps, { from: how.from ?? fromOutside(request) })
  }
  return { deps, post, runs, kept, state, limiter, looked: () => state.looked }
}
const good = { "x-case": "let" }

test("a service has its turn within its few seconds, whoever else knocks, known here or not", async () => {
  // Each check is said to take 10 ms, more than one does: a hundred in a second is all that failed ones may.
  const { post, runs } = hooked(many, {}, undefined, 10)
  const until = performance.now() + 9000
  let knocks = 0
  const attacker = async (address: () => string) => {
    while (performance.now() < until) {
      await post(address())
      knocks++
    }
  }
  const all = [
    // Thirty networks, some with several calls at once, and one that shares the service's own address.
    ...Array.from({ length: 30 }, (_, n) => attacker(() => `198.51.100.${n}`)),
    ...Array.from({ length: 20 }, () => attacker(() => "203.0.113.5")),
    attacker(() => "192.0.2.1"),
  ]
  // They have used up what there is before the service calls for the first time.
  await Bun.sleep(3000)
  for (const address of ["192.0.2.99", "192.0.2.1", "192.0.2.99", "192.0.2.1"]) {
    const began = performance.now()
    expect([address, (await post(address, "{}", good)).status]).toEqual([address, 202])
    expect(performance.now() - began).toBeLessThan(4000)
  }
  await Promise.all(all)
  expect(runs).toHaveLength(4)
  expect(knocks).toBeGreaterThan(500)
}, 30_000)

test("who was let in before waits for nobody's time to come back, until they are refused", async () => {
  let now = 0
  const line = new Line(() => now)
  // One check of a stranger's that took long: half a minute's worth of what failed ones may take.
  const slow = line.enter("stranger", false)!
  expect(await slow.turn()).toBe(true)
  slow.ran(5000)
  let went = false
  const other = line.enter("another", false)!
  void other.turn().then((got) => (went = got))
  const known = line.enter("service", true)!
  expect(await Promise.race([known.turn(), Bun.sleep(200).then(() => "late")])).toBe(true)
  expect(went).toBe(false)
  // It was refused this time: now it is like the others.
  known.ran(10)
  const again = line.enter("service", true)!
  expect(await Promise.race([again.turn(), Bun.sleep(200).then(() => "late")])).toBe("late")
  again.leave()
  // Ten milliseconds are made good in a tenth of a second; a stranger's never are.
  now = 101
  const later = line.enter("service", true)!
  expect(await Promise.race([later.turn(), Bun.sleep(200).then(() => "late")])).toBe(true)
  later.leave()
  const stranger = line.enter("stranger", false)!
  expect(await Promise.race([stranger.turn(), Bun.sleep(200).then(() => "late")])).toBe("late")
  for (const one of [other, stranger]) one.leave()
})

test("what is let in costs nothing, and what is sent again does", async () => {
  // A thousand at once would be far more than failed ones may take.
  const { post, runs, limiter, kept } = hooked(
    many,
    { secrets: ["KEY"] },
    async () => ({ values: { KEY: "k1" }, missing: {} }),
    200,
  )
  const send = (body: string, from = "192.0.2.1") =>
    post(from, body, {
      "x-case": "named",
      "x-id": body,
      "x-sig": createHmac("sha256", "k1").update(body).digest("hex"),
    })
  const began = performance.now()
  for (let n = 0; n < 60; n++) expect((await send(`${n}`)).status).toBe(202)
  expect(performance.now() - began).toBeLessThan(4000)
  // Whoever saw one and sends it again pays, isn't known by it, and uses up nothing of the service's.
  const left = () => (limiter as any).buckets.get("trg_1").tokens
  const before = left()
  for (let n = 0; n < 12; n++) await send("1", "198.51.100.77")
  expect(left()).toBe(before)
  expect(kept.has("from 198.51.100.77")).toBe(false)
  const since = performance.now()
  await send("1", "198.51.100.77")
  expect(performance.now() - since).toBeGreaterThan(500)
  expect(runs).toHaveLength(60)
}, 30_000)

test("bodies that are too big, too slow or never come hold up nobody for long", async () => {
  const { post, looked } = hooked(many)
  const big = new Uint8Array((1 << 20) + 1)
  for (let n = 0; n < 70; n++) expect((await post("198.51.100.1", big)).status).toBe(413)
  expect((await post("198.51.100.2", "{}", { "x-long": "x".repeat(33 * 1024) })).status).toBe(431)
  const before = looked()
  // Every place is taken by somebody who sends nothing more.
  const endless = () => new ReadableStream({ start: (into) => into.enqueue(new Uint8Array(1)) })
  const slow = Array.from({ length: 60 }, (_, n) =>
    post(`203.0.113.${n}`, endless()).then((one) => one.status),
  )
  await Bun.sleep(1200)
  expect((await post("192.0.2.1", "{}", good)).status).toBe(202)
  const all = await Promise.all(slow)
  expect(new Set(all)).toEqual(new Set([408, 429]))
  expect(looked()).toBe(before + 1)
}, 30_000)

test("nobody hears that it was taken before a run is there", async () => {
  const { post, runs, state } = hooked(many, { secrets: ["KEY"] }, async () => ({
    values: { KEY: "k1" },
    missing: {},
  }))
  const send = () =>
    post("192.0.2.1", "{}", {
      "x-case": "named",
      "x-id": "one",
      "x-sig": createHmac("sha256", "k1").update("{}").digest("hex"),
    })
  // Throne is only starting, or stops before the run is made: its sender tries again, and is no replay.
  state.ready = false
  expect((await send()).status).toBe(503)
  state.ready = true
  expect((await send()).status).toBe(202)
  expect(await (await send()).json()).toEqual({ already: true })
  expect(runs).toHaveLength(1)
})

test("an address is believed where Cloudflare says it, and nowhere else", async () => {
  const { post, kept } = hooked(many)
  const own = { from: { listener: "own" } as const }
  // On this machine it would be the caller's own word: it neither knows them by it nor tells the check.
  const said = await post("192.0.2.1", "{}", { "x-case": "where" }, own)
  expect(await said.json()).toEqual({ address: null })
  expect((await post("192.0.2.1", "{}", good, own)).status).toBe(202)
  expect([...kept].some((one) => one.startsWith("from "))).toBe(false)
  expect(await (await post("192.0.2.1", "{}", { "x-case": "where" })).json()).toEqual({
    address: "192.0.2.1",
  })
  expect(await (await post("not one", "{}", { "x-case": "where" })).json()).toEqual({
    address: null,
  })
})

test("a caller by IPv6 is known by its /64, however it is written", () => {
  for (const [address, network] of [
    ["192.0.2.1", "192.0.2.1"],
    ["2001:db8::a:b:c:d", "2001:db8:0:0::/64"],
    ["2001:db8::1", "2001:db8:0:0::/64"],
    ["2001:0DB8:0000:0000:1::", "2001:db8:0:0::/64"],
    ["2001:db8:1:2:3:4:5:6", "2001:db8:1:2::/64"],
    ["2001:db8:1:2::", "2001:db8:1:2::/64"],
    ["2001:db8:1::5", "2001:db8:1:0::/64"],
    ["::1", "0:0:0:0::/64"],
    ["::ffff:192.0.2.1", "192.0.2.1"],
  ])
    expect([address, networkOf(address!)]).toEqual([address, network!])
})

test("a secret that is missing is not looked for again at each knock", async () => {
  let asked = 0
  const { post, deps } = hooked(
    many,
    { secrets: ["KEY"] },
    async () => (asked++, { values: {}, missing: { KEY: "the vault says no" } }),
  )
  for (let n = 0; n < 10; n++) expect((await post("192.0.2.1", "{}", good)).status).toBe(503)
  expect(asked).toBe(1)
  expect(deps.checks!.last.get("trg_1")).toMatchObject({
    outcome: "failed",
    why: "secret KEY: the vault says no",
  })
})

test("a request that comes again under another id is the same one", async () => {
  const { post, runs, deps } = hooked(many, { secrets: ["KEY"] }, async () => ({
    values: { KEY: "k1" },
    missing: {},
  }))
  const mac = createHmac("sha256", "k1").update("{}").digest("hex")
  const send = (id: string, headers = {}) =>
    post("192.0.2.1", "{}", { "x-case": "named", "x-sig": mac, "x-id": id, ...headers })
  expect((await send("one")).status).toBe(202)
  expect(await (await send("two")).json()).toEqual({ already: true })
  // Nor one that is signed anew under the same.
  const other = createHmac("sha256", "k1").update("{} ").digest("hex")
  expect(
    await (
      await post("192.0.2.1", "{} ", { "x-case": "named", "x-sig": other, "x-id": "one" })
    ).json(),
  ).toEqual({ already: true })
  // The other signature that the check takes is over the same.
  const old = createHmac("sha1", "k1").update("{}").digest("hex")
  expect(
    await (
      await post("192.0.2.1", "{}", { "x-case": "named", "x-sig": old, "x-id": "three" })
    ).json(),
  ).toEqual({ already: true })
  expect(deps.checks!.last.get("trg_1")).toMatchObject({ outcome: "duplicate" })
  expect(runs).toHaveLength(1)
})

test("a GET is answered by a check that takes it, begins nothing, and is nothing to anybody else", async () => {
  const { post, runs, deps } = hooked(many, { get: true })
  const get = (one: string, method = "GET") =>
    post("192.0.2.1", "{}", { "x-case": one }, { method })
  const said = await get("where")
  expect([said.status, await said.json(), said.headers.get("x-robots-tag")]).toEqual([
    200,
    { address: "192.0.2.1" },
    "noindex",
  ])
  const head = await get("where", "HEAD")
  expect([head.status, await head.text(), head.headers.get("content-type")]).toEqual([
    200,
    "",
    "application/json; charset=utf-8",
  ])
  const seen = []
  for (const one of ["let", "refuses", "empty", "nowhere"]) {
    const got = await get(one)
    seen.push([got.status, await got.text(), [...got.headers].toSorted()])
  }
  expect(seen).toEqual(seen.map(() => [404, "not found", seen[0]![2]]))
  expect(runs).toEqual([])
  expect(deps.checks!.last.get("trg_1")!.outcome).not.toBe("accepted")
  // Without `get` it is refused as one that isn't there, unread.
  const plain = hooked(many)
  const refused = await plain.post("192.0.2.1", "{}", { "x-case": "where" }, { method: "GET" })
  const unknown = await serveJobHook(
    new Request("http://throne/hooks/jobs/trg_9"),
    "trg_9",
    plain.deps,
  )
  expect([refused.status, await refused.text()]).toEqual([unknown.status, await unknown.text()])
  expect([refused.status, plain.looked()]).toEqual([405, 0])
})

test("nothing is built for a stranger: what is missing is built once, as throne starts", async () => {
  const builds: string[] = []
  const job = {
    id: "job_1",
    name: "x",
    revision: 1,
    spec: { files: { "webhook.ts": "" } },
    triggers: [{ config: { check: true } }],
  }
  const runner = new JobRunner({
    root,
    store: { list: async () => [job, { ...job, id: "job_2", triggers: [] }] },
  } as never)
  runner.build = async (id) => (builds.push(id), { ok: false, at: 0, error: "no" })
  expect(await runner.checkCode(job as never)).toBeUndefined()
  expect(builds).toEqual([])
  await runner.readyChecks()
  expect(builds).toEqual(["job_1"])
  const { post } = hooked(undefined)
  expect((await post("192.0.2.1")).status).toBe(503)
})

test("a check whose types are wrong, one that is async among them, is refused as it is saved", async () => {
  const words = async (check: string) => (await saved(check)).built.error
  expect(await words(`${from}export default check(async () => accept())\n`)).toMatch(/webhook\.ts/)
}, 180_000)
