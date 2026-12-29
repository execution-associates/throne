// A job's own check of who calls its webhook, where a machine runs it (jobs/checks.ts): what it can do,
// and what it can't, with the code as a save makes it (jobs/build.ts).
import { afterAll, beforeAll, expect, test } from "bun:test"
import { createHmac } from "node:crypto"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { buildRevision, checkOf } from "../src/jobs/build.ts"
import { runCheck } from "../src/jobs/checks.ts"
import { checkSpec } from "../src/jobs/spec.ts"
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
const asks = async (
  code: string,
  body: string | Uint8Array = "{}",
  headers: Record<string, string> = {},
  secrets: Record<string, string> = {},
) => {
  const bytes = typeof body === "string" ? new TextEncoder().encode(body) : body
  const request = new Request("http://throne/hooks/jobs/trg_1?a=1", { method: "POST", headers })
  return judged(
    await runCheck({
      code,
      request: checkedRequest(request, "192.0.2.1", Date.now())!,
      bytes,
      secrets,
    }),
  )
}
const from = `import { accept, answer, check, refuse, signed } from "throne/webhook"\n`
/** Many small ones in one save, by name. */
let many = ""
beforeAll(async () => {
  const { built, code } = await saved(
    `${from}import { cases } from "./lib/cases.ts"
export default check((request, secrets) => cases[request.headers["x-case"]!]!(request, secrets))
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
  expect(good).toEqual({ kind: "accept", id: expect.stringMatching(/^[0-9a-f]{64}$/) })
  expect((await runs("signed", body, sign(String(now * 1000)), secrets)).kind).toBe("accept")
  for (const headers of [
    sign(String(now), "k2"),
    sign(String(now), "k1", body.slice(1)),
    sign(String(now - 301)),
    sign(String(now + 301)),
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

test("it is answered soon, also the first time", async () => {
  const began = performance.now()
  await Promise.all(Array.from({ length: 20 }, () => runs("seen")))
  expect(performance.now() - began).toBeLessThan(3000)
})

test("a check that imports more than is made for it is refused as it is saved, in plain words", () => {
  const code = "export default 1"
  const words = (files: Record<string, string>) => {
    try {
      checkSpec({ code, files })
      return "it was taken"
    } catch (error) {
      return (error as Error).message
    }
  }
  const only = /runs for whoever calls, so it and its files import only throne\/webhook/
  expect(words({ "webhook.ts": `import { Effect } from "effect"` })).toMatch(only)
  expect(words({ "webhook.ts": `import { Script } from "throne"` })).toMatch(only)
  expect(words({ "webhook.ts": `import { readFileSync } from "node:fs"` })).toMatch(only)
  expect(words({ "webhook.ts": `import "./a.ts"`, "a.ts": `import "bun"` })).toMatch(only)
  expect(words({ "webhook.ts": `import main from "./main.ts"` })).toMatch(/put what both need/)
  expect(
    words({
      "webhook.ts": `import { check } from "throne/webhook"\nimport "./a.ts"`,
      "a.ts": `import "./webhook.ts"`,
    }),
  ).toBe("it was taken")
})
test("a check whose types are wrong, one that is async among them, is refused as it is saved", async () => {
  const words = async (check: string) => (await saved(check)).built.error
  expect(await words(`${from}export default check(async () => accept())\n`)).toMatch(/webhook\.ts/)
}, 180_000)
