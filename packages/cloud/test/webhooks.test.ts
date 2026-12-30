// Webhooks of services that Throne knows nothing of, each with a way of its own: a bot sets both up with
// its own tools. The services here are the test's own. And what a stranger, who has only the address,
// gets of a check that is a script of ours.
import { expect, test } from "bun:test"
import { createHmac } from "node:crypto"
import { tool, until } from "./agent.ts"
import { make, plays, say } from "./bot.ts"
import { type ModelRequest, requests, textOf, vars } from "./outside.ts"
import { as, base, onDisk, printed, useMachines } from "./running.ts"

useMachines(vars)
const ann = as("account-ann-1", true)

const post = (
  url: string,
  body: string | Uint8Array,
  headers: Record<string, string> = {},
  from = "192.0.2.7",
) =>
  fetch(base + new URL(url).pathname + new URL(url).search, {
    method: "POST",
    headers: { "content-type": "application/json", "throne-caller": from, ...headers },
    body: body as BodyInit,
    redirect: "manual",
  })
const hmac = (secret: string, encoding: "hex" | "base64", ...parts: Array<string | Uint8Array>) => {
  const made = createHmac("sha256", secret)
  for (const one of parts) made.update(one)
  return made.digest(encoding)
}

/** Heron signs the time and the body, in hex, in a header. */
const heron = {
  secret: "heron-secret-0001",
  send: (url: string, body: string, time = String(Math.floor(Date.now() / 1000)), more = {}) =>
    post(url, body, {
      "x-heron-time": time,
      "x-heron-signature": `v0=${hmac(heron.secret, "hex", `v0:${time}:`, body)}`,
      ...more,
    }),
}
const heronCheck = `import { accept, check, refuse, signed } from "throne/webhook"
export default check(({ headers, body, bytes }, secrets) => {
  const time = headers["x-heron-time"]
  if (!signed({ secret: secrets.HERON!, signature: headers["x-heron-signature"], prefix: "v0=", message: ["v0:", time ?? "", ":", bytes], time }))
    return refuse("its signature is not Heron's")
  return accept({ id: JSON.parse(body).id })
})
`
const teller = (name: string, output = "") => `import { Effect } from "effect"
import { Script, tellBot } from "throne"
export default Script.make("${name}", { run: Effect.fn(function* (input: any) {
  yield* tellBot("harbor", "${name} says: " + input.text)
  ${output}
}) })
`
/** Plover asks first whether the address is ours, and waits three seconds; then it signs in base64 and shows what it is answered. */
const plover = { secret: "plover-secret-0002" }
const ploverCheck = `import { accept, answer, check, refuse, signed } from "throne/webhook"
export default check(({ headers, body, bytes }, secrets) => {
  const said = JSON.parse(body)
  if (said.type === "hello") return answer({ headers: { "x-plover-hello": said.challenge }, body: { challenge: said.challenge } })
  return signed({ secret: secrets.PLOVER!, signature: headers["x-plover-mac"], message: bytes, encoding: "base64" }) ? accept({ input: said.event }) : refuse()
})
`
const results = (asked: ModelRequest): any[] =>
  asked.body.messages
    .at(-1)!
    .content.filter((one: any) => one.type === "tool_result")
    .map((one: any) =>
      JSON.parse(
        typeof one.content === "string"
          ? one.content
          : one.content.map((at: any) => at.text).join(""),
      ),
    )

let heronUrl = ""
let ploverUrl = ""
test("a bot gives two services an address each, one that signs its own way and one that asks first", async () => {
  await ann.ask("PUT", "/api/secrets", { name: "HERON", value: heron.secret })
  await ann.ask("PUT", "/api/secrets", { name: "PLOVER", value: plover.secret })
  await make(ann, "harbor")
  plays(
    "connect heron and plover",
    () => ({ use: [["find_tools", { words: "create a job, add a trigger" }]] }),
    () => ({
      use: [
        [
          "create_job",
          {
            name: "heron",
            code: teller("heron"),
            files: { "webhook.ts": heronCheck },
            settings: { secrets: ["HERON"] },
          },
        ],
        [
          "create_job",
          {
            name: "plover",
            code: teller(
              "plover",
              `return { status: 200, headers: { "x-plover-seen": "yes" }, body: { reply: "At nine." } }`,
            ),
            files: { "webhook.ts": ploverCheck },
            settings: { secrets: ["PLOVER"] },
          },
        ],
      ],
    }),
    () => ({
      use: [
        [
          "add_trigger",
          { job: "heron", kind: "webhook", config: { check: true, secrets: ["HERON"] } },
        ],
        [
          "add_trigger",
          {
            job: "plover",
            kind: "webhook",
            config: { check: true, secrets: ["PLOVER"], answer_seconds: 10 },
          },
        ],
      ],
    }),
    (asked) => {
      const [one, two] = results(asked)
      heronUrl = one.webhook.url
      ploverUrl = two.webhook.url
      return "Connected."
    },
  )
  await say(ann, "harbor", "connect heron and plover")
  await until(async () => ploverUrl !== "")
  expect(heronUrl).toStartWith("http")

  // The very first call of a script that has never run, which the service waits three seconds for.
  const began = performance.now()
  const hello = await post(ploverUrl, JSON.stringify({ type: "hello", challenge: "c-91" }))
  const first = performance.now() - began
  expect(hello.status).toBe(200)
  expect(await hello.json()).toEqual({ challenge: "c-91" })
  expect(hello.headers.get("x-plover-hello")).toBe("c-91")
  expect(first).toBeLessThan(3000)
  console.log(`MEASURED first answer of a cold check: ${first.toFixed(0)} ms`)
  expect((await tool(ann, "list_runs", { job: "plover" })).runs).toEqual([])

  const event = JSON.stringify({ event: { text: "a boat is in" } })
  const got = await post(ploverUrl, event, { "x-plover-mac": hmac(plover.secret, "base64", event) })
  expect([got.status, got.headers.get("x-plover-seen"), await got.json()]).toEqual([
    200,
    "yes",
    { reply: "At nine." },
  ])
  const taken = await heron.send(heronUrl, JSON.stringify({ id: "h1", text: "high water" }))
  expect([taken.status, Object.keys(await taken.json())]).toEqual([202, ["run_id", "run", "n"]])
  for (const words of ["heron says: high water", "plover says: a boat is in"])
    await until(async () => requests.some((one) => textOf(one).includes(words)))
}, 120_000)

const runsOf = async (job: string) => (await tool(ann, "list_runs", { job, limit: 50 })).runs.length
const last = async (job: string) => (await tool(ann, "get_job", { job })).job.triggers[0].last_check

test("nobody else is let in, no run is begun for them, and they hear nothing of why", async () => {
  const before = await runsOf("heron")
  const body = JSON.stringify({ id: "h2", text: "sell the boat" })
  const time = String(Math.floor(Date.now() / 1000))
  const late = String(Math.floor(Date.now() / 1000) - 301)
  const good = `v0=${hmac(heron.secret, "hex", `v0:${time}:`, body)}`
  for (const [what, headers, sent] of [
    ["nothing", {}, body],
    [
      "another key",
      {
        "x-heron-time": time,
        "x-heron-signature": `v0=${hmac("other", "hex", `v0:${time}:`, body)}`,
      },
      body,
    ],
    ["a part of it", { "x-heron-time": time, "x-heron-signature": good.slice(0, -2) }, body],
    ["nothing after the prefix", { "x-heron-time": time, "x-heron-signature": "v0=" }, body],
    ["another body", { "x-heron-time": time, "x-heron-signature": good }, `${body} `],
    ["another time", { "x-heron-time": String(Number(time) + 1), "x-heron-signature": good }, body],
    [
      "an old one",
      {
        "x-heron-time": late,
        "x-heron-signature": `v0=${hmac(heron.secret, "hex", `v0:${late}:`, body)}`,
      },
      body,
    ],
    [
      "no time",
      { "x-heron-time": "", "x-heron-signature": `v0=${hmac(heron.secret, "hex", "v0::", body)}` },
      body,
    ],
  ] as const) {
    const got = await post(heronUrl, sent, headers, "192.0.2.50")
    expect([what, got.status, await got.json()]).toEqual([what, 401, { error: "refused" }])
  }
  expect(await last("heron")).toMatchObject({
    outcome: "refused",
    why: "its signature is not Heron's",
  })
  expect(await runsOf("heron")).toBe(before)

  // Sent again, by the service or by somebody who saw it: taken once.
  const send = () => post(heronUrl, body, { "x-heron-time": time, "x-heron-signature": good })
  expect((await send()).status).toBe(202)
  const again = await send()
  expect([again.status, await again.json()]).toEqual([200, { already: true }])
  // And where the check names no id, the signature is one.
  const event = JSON.stringify({ event: { text: "twice" } })
  const mac = { "x-plover-mac": hmac(plover.secret, "base64", event) }
  expect(await (await post(ploverUrl, event, mac)).json()).toEqual({ reply: "At nine." })
  expect(await (await post(ploverUrl, event, mac)).json()).toEqual({ already: true })
  expect(await runsOf("heron")).toBe(before + 1)
}, 60_000)

test("those who are refused, however many call, keep out nobody else", async () => {
  const until = performance.now() + 4000
  const statuses = new Set<number>()
  const attacker = async (from: string) => {
    while (performance.now() < until) statuses.add((await post(heronUrl, "{}", {}, from)).status)
  }
  const all = Array.from({ length: 30 }, (_, n) => attacker(`198.51.100.${n % 12}`))
  await Bun.sleep(2500)
  for (const id of ["h3", "h4"]) {
    const began = performance.now()
    expect((await heron.send(heronUrl, JSON.stringify({ id, text: "still here" }))).status).toBe(
      202,
    )
    // A service gives up after some seconds (patienceMs), and its run is begun in that time as well. It
    // waits for none of the others: a quarter of a second, as without them.
    expect(performance.now() - began).toBeLessThan(4000)
  }
  await Promise.all(all)
  for (const one of statuses) expect([401, 429]).toContain(one)
  expect((await post(heronUrl, new Uint8Array((1 << 20) + 1), {}, "198.51.100.90")).status).toBe(
    413,
  )
}, 60_000)

/** A check of its own, and where it is reached. */
const checked = async (name: string, check: string, run = `return input`, config = {}) => {
  await tool(ann, "create_job", {
    name,
    code: `import { Effect } from "effect"\nimport { Script } from "throne"\nexport default Script.make("${name}", { run: Effect.fn(function* (input: any) { ${run} }) })\n`,
    files: {
      "webhook.ts": `import { accept, answer, check, json, refuse, signed } from "throne/webhook"\nexport default check((request, secrets) => { ${check} })\n`,
    },
    settings: { secrets: ["HERON"] },
  })
  const { webhook, trigger } = await tool(ann, "add_trigger", {
    job: name,
    kind: "webhook",
    config: { check: true, ...config },
  })
  return { url: webhook.url as string, id: trigger.id as string }
}

test("a check has no network, no time, no secret but its own, and nothing of what signs the person in", async () => {
  const sees = await checked(
    "sees",
    "return answer({ body: { request: { ...request, bytes: [...request.bytes] }, secrets } })",
  )
  const odd = new Uint8Array([0xef, 0xbb, 0xbf, 0x7b, 0x00, 0xff, 0x0d, 0x0a, 0x7d])
  const got = await (
    await post(`${sees.url}?a=1&b=%20x`, odd, {
      cookie: "CF_Authorization=me",
      authorization: "Basic abc",
      "cf-access-jwt-assertion": "me",
      "cf-access-client-secret": "me",
      "x-forwarded-for": "10.0.0.1",
      "x-real-ip": "10.0.0.2",
      forwarded: "for=10.0.0.3",
      "x-throne-terminal": "t1",
      "x-mine": "kept",
    })
  ).json()
  expect(got.secrets).toEqual({})
  expect(got.request.bytes).toEqual([...odd])
  expect(got.request.body).toStartWith("\ufeff{\u0000")
  expect(got.request).toMatchObject({
    method: "POST",
    query: { a: "1", b: " x" },
    search: "a=1&b=%20x",
    address: "192.0.2.7",
  })
  expect(got.request.headers).toMatchObject({ authorization: "Basic abc", "x-mine": "kept" })
  expect(JSON.stringify(got.request.headers)).not.toMatch(/"me"|CF_Auth|10\.0\.0|t1"|throne/)

  const reaches = await checked("reaches", `fetch("https://heron.example/"); return accept()`)
  await post(reaches.url, "{}")
  const later = await checked("later", "return Promise.resolve(accept()) as never")
  expect((await post(later.url, "{}")).status).toBe(503)
  expect(await last("later")).toMatchObject({
    outcome: "failed",
    why: "a check answers at once: it can't be async",
  })
  const lies = await checked("lies", `return { kind: "yes" } as never`)
  expect((await post(lies.url, "{}")).status).toBe(401)
  // What it throws is its author's to read, with no secret in it.
  const blabs = await checked(
    "blabs",
    "console.log(secrets.HERON); throw new Error('it is ' + secrets.HERON)",
    "return 1",
    { secrets: ["HERON"] },
  )
  const told = await post(blabs.url, "{}")
  expect([told.status, await told.text()]).toEqual([
    503,
    expect.not.stringContaining("heron-secret"),
  ])
  expect(await last("blabs")).toMatchObject({ outcome: "failed", why: "it is ••••" })
  expect(printed()).not.toContain(heron.secret)
  expect(JSON.stringify(onDisk("log_entries"))).not.toContain(heron.secret)
  for (const job of ["later", "lies", "blabs"]) expect(await runsOf(job)).toBe(0)
}, 90_000)

test("a GET is answered where the check takes it, begins nothing, and shows nothing to anybody else", async () => {
  const { url, id } = await checked(
    "asks",
    `const { query } = request; return query["hub.mode"] === "subscribe" ? answer({ body: query["hub.challenge"]! }) : accept()`,
    "return 1",
    { get: true },
  )
  const at = (to: string) => base + new URL(to).pathname
  const get = async (to: string, method = "GET") => {
    const got = await fetch(to, {
      method,
      headers: { "throne-caller": "192.0.2.60" },
      redirect: "manual",
    })
    return [got.status, await got.text(), got.headers.get("content-type")]
  }
  expect(await get(`${at(url)}?hub.mode=subscribe&hub.challenge=c7`)).toEqual([
    200,
    "c7",
    "text/plain; charset=utf-8",
  ])
  expect(await get(at(url))).toEqual([404, "not found", "text/plain; charset=utf-8"])
  expect(await runsOf("asks")).toBe(0)
  // One without, one with a key, and any other of throne's hooks refuse it in the same words.
  const no = await get(at(heronUrl))
  expect(no.slice(0, 2)).toEqual([405, `{"error":"POST only"}`])
  const { source } = await tool(ann, "create_push", { name: "shells", from: { webhook: "bearer" } })
  expect(await get(at(source.url))).toEqual(no)
  await tool(ann, "update_trigger", { trigger: id, config: { check: true } })
  expect(await get(`${at(url)}?hub.mode=subscribe&hub.challenge=c7`)).toEqual(no)
  expect((await get(at(url).replace(/.$/, (one) => (one === "0" ? "1" : "0"))))[0]).toBe(404)
}, 60_000)

test("an answer on our own address is nothing to a browser", async () => {
  const page = "<script>alert(1)</script>"
  const { url } = await checked("answers", "return answer(JSON.parse(request.body))")
  let n = 0
  const says = (answer: unknown) => post(url, JSON.stringify(answer), {}, `203.0.113.${++n}`)
  const html = await says({ headers: { "content-type": "text/html" }, body: page })
  expect([html.status, html.headers.get("content-type"), await html.text()]).toEqual([
    200,
    "text/plain; charset=utf-8",
    page,
  ])
  expect(html.headers.get("content-security-policy")).toContain("sandbox")
  expect(html.headers.get("x-content-type-options")).toBe("nosniff")
  const more = await says({
    status: 418,
    headers: {
      "Set-Cookie": "a=b",
      Location: "https://elsewhere.example",
      Refresh: "0;url=https://elsewhere.example",
      "Clear-Site-Data": '"*"',
      "Access-Control-Allow-Origin": "*",
      "Service-Worker-Allowed": "/",
      "X-Accel-Redirect": "/etc/passwd",
      "X-Frame-Options": "ALLOWALL",
      "X-Two": "a\r\nset-cookie: c=d",
      "X-Fine": "yes",
    },
    body: "tea",
  })
  expect([more.status, more.headers.get("x-fine"), await more.text()]).toEqual([418, "yes", "tea"])
  for (const name of [
    "set-cookie",
    "location",
    "refresh",
    "clear-site-data",
    "access-control-allow-origin",
    "service-worker-allowed",
    "x-accel-redirect",
    "x-two",
  ])
    expect([name, more.headers.get(name)]).toEqual([name, null])
  expect(more.headers.get("x-frame-options")).toBe("DENY")
  for (const bad of [
    { status: 302, headers: { location: "/" } },
    { status: 101 },
    { status: 200.5 },
    { body: "x".repeat(65 * 1024) },
    { set: 1 },
    "text",
  ])
    expect((await says(bad)).status).toBe(500)
}, 60_000)

test("a run that is late, fails or says something else is answered as today", async () => {
  const wait = { answer_seconds: 1 }
  const late = await checked(
    "late",
    "return accept()",
    `yield* Effect.sleep("3 seconds"); return { body: "late" }`,
    wait,
  )
  const fails = await checked("fails", "return accept()", `return yield* Effect.fail("no")`, wait)
  const other = await checked("other", "return accept()", "return [1, 2]", wait)
  for (const { url } of [late, fails, other]) {
    const got = await post(url, "{}")
    expect([got.status, Object.keys(await got.json())]).toEqual([202, ["run_id", "run", "n"]])
  }
  // One with a key may keep its caller waiting as well.
  await tool(ann, "create_job", {
    name: "keyed",
    code: `import { Effect } from "effect"\nimport { Script } from "throne"\nexport default Script.make("keyed", { run: (input: any) => Effect.succeed({ body: { got: input } }) })\n`,
  })
  const { webhook } = await tool(ann, "add_trigger", {
    job: "keyed",
    kind: "webhook",
    config: { answer_seconds: 10 },
  })
  const at = `https://x${webhook.path}`
  expect(
    await (await post(at, `{"a":1}`, { authorization: `Bearer ${webhook.key}` })).json(),
  ).toEqual({ got: { a: 1 } })
  expect((await post(at, "{}", { authorization: "Bearer no" })).status).toBe(401)
}, 60_000)

test("a trigger is held to what its job has, and goes back to a key", async () => {
  const refused = async (args: object, words: RegExp) => {
    const got = await ann.tool("add_trigger", { kind: "webhook", ...args })
    expect(got.isError).toBe(true)
    expect(got.text).toMatch(words)
  }
  await refused({ job: "keyed", config: { check: true } }, /has no webhook\.ts/)
  await refused(
    { job: "heron", config: { check: true, secrets: ["PLOVER"] } },
    /settings name no such secret/,
  )
  await refused({ job: "heron", config: { answer_seconds: 11 } }, /1 to 10/)
  await refused({ job: "heron", config: { check: "yes" } }, /true or false/)
  await refused({ job: "heron", config: { check: true, secrets: "HERON" } }, /is a list/)
  await refused({ job: "heron", config: { get: true } }, /only a job's own check answers a GET/)
  const { id, url } = await checked("turns", "return accept()")
  expect((await post(url, "{}")).status).toBe(202)
  expect((await ann.tool("rotate_webhook", { trigger: id })).isError).toBe(true)
  const { webhook } = await tool(ann, "update_trigger", { trigger: id, config: {} })
  expect((await post(url, "{}")).status).toBe(401)
  expect((await post(url, "{}", { authorization: `Bearer ${webhook.key}` })).status).toBe(202)
  await tool(ann, "update_trigger", { trigger: id, config: { check: true } })
  expect((await post(url, "{}")).status).toBe(202)
  // What it is sent as its service would, throne says what came of it.
  const time = String(Math.floor(Date.now() / 1000))
  const { triggers } = (await tool(ann, "get_job", { job: "heron" })).job
  const tested = await tool(ann, "test_webhook", {
    trigger: triggers[0].id,
    text: `{"id":"t1","text":"a test"}`,
    headers: {
      "x-heron-time": time,
      "x-heron-signature": `v0=${hmac(heron.secret, "hex", `v0:${time}:`, `{"id":"t1","text":"a test"}`)}`,
    },
  })
  expect(tested).toMatchObject({ status: 202, check: { outcome: "accepted" } })
}, 60_000)
