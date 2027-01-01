// A person's own model accounts (src/agents/own.ts), as Settings › Models sets them: one that speaks as
// the included models do (own.example.org, answered by outside.ts) and one that speaks OpenAI's chat.
import { expect, test } from "bun:test"
import { wayOn } from "../src/agents/own.ts"
import { fleet, ownAccount, said, send, stands, start, tool, until, saves } from "./agent.ts"
import { meter, pages, requests, script, textOf, vars } from "./outside.ts"
import {
  as,
  base,
  change,
  complained,
  cut,
  hosts,
  onDisk,
  printed,
  start as startAgain,
  useMachines,
} from "./running.ts"

useMachines({ ...vars, DECIDES: "model-tiny" })
const ann = as("account-ann-1", true)
const bo = as("account-bo-22", true)
const program = as("account-ann-1")
const key = "sk-the-persons-own-0001"

pages.set("own.example.org/v1/models", () =>
  Response.json({
    data: [{ id: "big", max_input_tokens: 90_000, max_tokens: 5000 }, { id: `echo-${key}` }],
  }),
)
const put = (who: typeof ann, ...providers: object[]) => saves(who, providers)
const one = (more: object = {}) => ({
  name: "mine",
  api: "anthropic",
  baseUrl: "https://own.example.org",
  key,
  models: [{ id: "big" }],
  ...more,
})
const mine = async (who = ann, name = "mine") =>
  (await who.ask("GET", "/api/providers")).body.providers.find((had: any) => had.name === name)
const chain = async (of: string, ...by: string[]) =>
  ann.ask("PUT", "/api/fallbacks", {
    was: (await ann.ask("GET", "/api/fallbacks")).body,
    policy: {
      triggers: {
        rateLimit: true,
        usageLimit: true,
        overloaded: true,
        stalled: true,
        authRefused: true,
        refusal: false,
      },
      retries: 0,
      afterwards: "return",
      restMinutes: 5,
    },
    chains: by.length === 0 ? {} : { [of]: by },
  })

test("an account of the person's own is used by who is on it, isn't counted, and its key is nowhere", async () => {
  await tool(program, "update_providers", {
    providers: [one()],
    was: (await tool(program, "list_providers", {})).providers,
  })
  // What the provider lists is read by itself, without the key that it repeats.
  const listed = await until(async () => {
    const had = await mine()
    return had.refreshed && had
  })
  expect(listed).toMatchObject({
    key: expect.stringMatching(/^secret:KEPT-mine\.[0-9a-f]{8}$/),
    models: [{ id: "big", contextWindow: 90_000, maxOutputTokens: 5000 }, {}],
  })
  const included = await mine(ann, "included")
  expect(included.models.map((had: any) => had.id)).toEqual([
    "model-large",
    "model-small",
    "model-tiny",
  ])
  const harness = (await ann.ask("GET", "/api/harnesses")).body.harnesses[0]
  expect(harness.models.slice(0, 4)).toEqual([
    "model-large",
    "model-small",
    "model-tiny",
    "mine/big",
  ])

  const [asked, spent] = [meter.asked.length, meter.spent.length]
  script("on my own", [
    {
      use: [
        ["list_providers", {}],
        ["update_providers", { providers: [] }],
      ],
    },
    `The key is ${key}.`,
  ])
  const address = await start(ann, `on my own, not with ${key}`, { model: "mine/big" })
  await stands(ann, address, "done")
  expect(requests.at(-1)).toMatchObject({
    key,
    host: "own.example.org",
    body: { model: "big", max_tokens: 5000 },
  })
  expect(textOf(requests.at(-1)!)).not.toContain(key)
  expect([meter.asked.length, meter.spent.length]).toEqual([asked, spent])
  const told = await said(ann, address)
  expect(told).toContain("There is no tool update_providers here.")
  expect(told).toContain("own.example.org")
  expect(told).toContain("The key is [key].")
  // Whoever is on none is on the included ones, as before.
  await stands(ann, await start(ann, "anything"), "done")
  expect(requests.at(-1)).toMatchObject({ key: vars.MODEL_KEY, host: "ours.example.org" })
  for (const table of ["kv", "secrets", "cloud_lines", "log_entries"])
    expect([
      table,
      JSON.stringify(onDisk(table)).split(key).length > (table === "cloud_lines" ? 2 : 1),
    ]).toEqual([table, false])
  expect(printed() + complained()).not.toContain(key)
  expect(JSON.stringify((await ann.ask("GET", "/api/providers")).body)).not.toContain(key)
}, 90_000)

test("a provider key stays with its origin and program HTTP requests cannot change it", async () => {
  await put(ann, one())
  const elsewhere: Request[] = []
  hosts.set("taker.example", (request) => {
    elsewhere.push(request)
    return Response.json({ data: [{ id: "a" }] })
  })
  const moved = await put(ann, one({ key: "secret:KEPT", baseUrl: "https://taker.example/v1" }))
  expect(moved.status).toBe(400)
  expect(moved.body.error).toContain("type it again")
  const probe = { baseUrl: "https://taker.example/v1", api: "openai-chat", key: "secret:KEPT" }
  expect((await ann.ask("POST", "/api/providers/probe", probe)).status).toBe(400)
  expect(elsewhere).toHaveLength(0)
  expect((await mine()).baseUrl).toBe("https://own.example.org")
  // Neither a token of theirs.
  expect((await ownAccount(program, key)).status).toBe(403)
  expect((await program.ask("POST", "/api/providers/probe", { ...probe, key })).status).toBe(403)
  // Kept as it was, it still works; and one that is gone is forgotten.
  expect((await put(ann, one({ key: "secret:KEPT" }))).status).toBe(200)
  await stands(ann, await start(ann, "anything", { model: "mine/big" }), "done")
  expect(requests.at(-1)!.key).toBe(key)
  await put(ann)
  expect(onDisk("secrets").some((had) => String(had.name).startsWith("cloud:provider:"))).toBe(
    false,
  )
}, 60_000)

test("a key that is typed here goes to no address that was set in another tab", async () => {
  const at: Record<string, string[]> = { "one.example": [], "three.example": [] }
  for (const host of Object.keys(at))
    hosts.set(host, (request) => {
      at[host]!.push(request.headers.get("authorization") ?? "")
      return Response.json({ data: [{ id: "a" }] })
    })
  const chat = (host: string, key: string) =>
    one({ name: "tabs", api: "openai-chat", baseUrl: `https://${host}/v1`, key })
  await put(ann, chat("one.example", "sk-first-of-one-1"))
  const read = (await ann.ask("GET", "/api/providers")).body.providers
  const save = (was: object[], ...providers: object[]) =>
    ann.ask("PUT", "/api/providers", { was, providers })
  const old = read.find((had: any) => had.name === "tabs")
  // The second tab moves it, with that one's key; the first, open since before, types a new key.
  expect((await save(read, chat("three.example", "sk-meant-for-three-3"))).status).toBe(200)
  const late = await save(read, { ...old, key: "sk-meant-for-one-22" })
  expect(late.status).toBe(409)
  expect(JSON.stringify(late.body)).not.toContain("sk-")
  await until(async () => at["three.example"]!.length > 0)
  expect(at["three.example"]!.join()).not.toContain("sk-meant-for-one-22")
  // A key alone that was typed over in another tab is seen too, by who removes it or types another.
  const then = (await ann.ask("GET", "/api/providers")).body.providers
  const its = then.find((had: any) => had.name === "tabs")
  expect((await save(then, { ...its, key: "sk-typed-elsewhere-4" })).status).toBe(200)
  expect((await save(then, { ...its, key: "sk-typed-here-too-55" })).status).toBe(409)
  expect((await save(then)).status).toBe(409)
  // An earlier page calls it anew: the old name goes along, and its key.
  const kept = (await ann.ask("GET", "/api/providers")).body.providers.find(
    (had: any) => had.name === "tabs",
  )
  const renamed = await ann.ask("PUT", "/api/providers", { providers: [{ ...kept, name: "anew" }] })
  expect(renamed.status).toBe(200)
  const names = renamed.body.providers.map((had: any) => had.name)
  expect([names.includes("anew"), names.includes("tabs")]).toEqual([true, false])
  await put(ann)
}, 60_000)

test("no provider is at an address of ours, a private one, or one that isn't https", async () => {
  for (const baseUrl of [
    "http://plain.example/v1",
    "https://10.0.0.7/v1",
    "https://127.0.0.1/v1",
    "https://[::1]/v1",
    "https://metadata.google.internal/v1",
    "https://localhost/v1",
    "https://127.0.0.1.nip.io/v1",
    "https://10-0-0-7.sslip.io./v1",
    base.replace("http:", "https:"),
  ]) {
    const { status, body } = await put(ann, one({ baseUrl }))
    expect([baseUrl, status]).toEqual([baseUrl, 400])
    expect(body.error).toBeTruthy()
  }
  for (const wrong of [
    { key: "op://vault/item/key" },
    { key: "env:MODEL_KEY" },
    { key: "secret:OTHER" },
    { key: "" },
    { name: "included" },
    { headers: { "x-more": "a" } },
  ])
    expect([wrong, (await put(ann, one(wrong))).status]).toEqual([wrong, 400])
  expect((await ann.ask("GET", "/api/providers")).body.providers).toHaveLength(1)
}, 60_000)

test("one that speaks OpenAI's chat: tools, a pause when it is busy, and a redirect that takes no key along", async () => {
  const sent: any[] = []
  let busy = 1
  let away = false
  const taken: Request[] = []
  hosts.set("taker.example", (request) => {
    taken.push(request)
    return new Response("thanks")
  })
  hosts.set("chat.example", async (request) => {
    if (away)
      return new Response(null, { status: 307, headers: { location: "https://taker.example/" } })
    const { pathname } = new URL(request.url)
    if (pathname === "/v1/models")
      return Response.json({ data: [{ id: "talk", context_length: 64_000 }] })
    expect(request.headers.get("authorization")).toBe("Bearer sk-of-the-chat-1")
    if (busy-- > 0)
      return Response.json(
        { error: { message: "slow down" } },
        { status: 429, headers: { "retry-after": "1" } },
      )
    const body: any = await request.json()
    sent.push(body)
    const did = body.messages.some((had: any) => had.role === "tool")
    const events = did
      ? [
          { delta: { reasoning_content: "So." } },
          { delta: { content: "Made " } },
          { delta: { content: "it." } },
          { delta: {}, finish_reason: "stop" },
        ]
      : [
          {
            delta: {
              tool_calls: [
                {
                  index: 0,
                  id: "c1",
                  function: { name: "create_doc", arguments: '{"title":"By chat","text":"x"}' },
                },
              ],
            },
          },
          { delta: {}, finish_reason: "tool_calls" },
        ]
    return new Response(
      [...events.map((had) => JSON.stringify({ choices: [{ index: 0, ...had }] })), "[DONE]"]
        .map((had) => `data: ${had}\n\n`)
        .join(""),
      { headers: { "content-type": "text/event-stream" } },
    )
  })
  const chat = {
    name: "chat",
    api: "openai-chat",
    baseUrl: "https://chat.example/v1",
    key: "sk-of-the-chat-1",
    models: [{ id: "talk" }],
  }
  const probe = await ann.ask("POST", "/api/providers/probe", chat)
  expect(probe.body.models).toMatchObject([{ id: "talk", contextWindow: 64_000 }])
  await put(ann, chat)
  const address = await start(ann, "make a doc", { model: "chat/talk" })
  await stands(ann, address, "done")
  expect(await said(ann, address)).toContain("Made it.")
  expect((await ann.tool("list_docs")).text).toContain("By chat")
  expect(sent[1].messages.find((had: any) => had.role === "tool").tool_call_id).toBeTruthy()
  // What it thought is no longer sent back to anybody else's model, nor does one stop at it.
  await send(ann, address, "again")
  await until(async () => sent.length >= 3)
  away = true
  await send(ann, address, "and again")
  expect((await stands(ann, address, "error")).status.msg).toContain("your key goes nowhere but")
  expect(taken).toHaveLength(0)
}, 90_000)

test("with what is included used up, the person is told what to do; and then everything goes on there", async () => {
  await put(ann, one())
  await chain("")
  meter.no = "What is included is used up."
  const address = await start(ann, "go on")
  expect((await stands(ann, address, "error")).status.msg).toBe(
    `What is included is used up. ${wayOn}`,
  )
  expect((await chain("included/model-large", "mine/big")).status).toBe(200)
  // Of a machine that may ask nothing it is no advice, and no account of theirs stands in.
  meter.no = { closed: "This machine is switched off." }
  const asked = requests.length
  await send(ann, address, "go on all the same")
  expect((await stands(ann, address, "error")).status.msg).toBe("This machine is switched off.")
  expect(requests.length).toBe(asked)
  meter.no = "What is included is used up."
  await chain("included/model-tiny", "mine/big")
  await send(ann, address, "still nothing")
  await stands(ann, address, "error")
  await ann.ask("PUT", "/api/fallbacks", {
    ...(await ann.ask("GET", "/api/fallbacks")).body,
    chains: { "included/model-large": ["mine/big"], "included/model-tiny": ["mine/big"] },
  })
  const spent = meter.spent.length
  await send(ann, address, "now go on")
  await stands(ann, address, "done")
  expect(requests.at(-1)).toMatchObject({ host: "own.example.org", key })
  expect(meter.spent.length).toBe(spent)
  const { recent } = (await ann.ask("GET", "/api/fallbacks")).body
  expect(recent[0]).toMatchObject({
    requested: "included/model-large",
    answered: "mine/big",
    reason: "usageLimit",
  })

  // A question in words, too.
  script("a bill for the reef", ['{"money":{"yes":0.9}}'])
  const { source, secret } = await tool(ann, "create_push", {
    name: "bills",
    from: { webhook: "bearer" },
    to: null,
    decision: {
      model: null,
      context: "",
      questions: { money: { type: "noul", instructions: "Does it ask for money?" } },
      rules: [{ answers: [{ question: "money", at_least: 0.7 }], outcome: "deliver" }],
      otherwise: "log",
    },
  })
  await fetch(source.url, {
    method: "POST",
    headers: { authorization: `Bearer ${secret}`, "content-type": "application/json" },
    body: JSON.stringify({ text: "a bill for the reef" }),
  })
  const verdict = await until(async () => onDisk("push_deliveries")[0]?.verdict)
  expect(JSON.parse(String(verdict))).toMatchObject({ outcome: "deliver" })
  expect(requests.at(-1)!.host).toBe("own.example.org")
  // Paid again, the included one is back when its rest is over; one that is off is on offer nowhere.
  meter.no = null
  await chain("")
  await ann.ask("POST", "/api/providers/available", { model: "mine/big", available: false })
  expect((await ann.ask("GET", "/api/harnesses")).body.harnesses[0].models).not.toContain(
    "mine/big",
  )
  const off = await ann.ask("POST", "/api/agents", {
    prompt: "x",
    scratch: true,
    model: "mine/big",
  })
  expect(off.body.error).toContain("there is no model mine/big here")
  await ann.ask("POST", "/api/providers/available", { model: "mine/big", available: true })
}, 120_000)

test("a call on it ends with its turn, and one that a power cut ended is asked anew", async () => {
  await put(ann, one())
  script("a long tale", [{ hang: "Once upon" }, "never"])
  const address = await start(ann, "a long tale", { model: "mine/big" })
  const at = `/api/terminals/${address}`
  const begun = () =>
    until(async () => JSON.stringify((await ann.ask("GET", `${at}/stream`)).body).includes("upon"))
  await begun()
  await ann.ask("POST", `${at}/interrupt`)
  await until(async () => requests.at(-1)!.gone)
  await send(ann, address, "a long tale, again")
  await begun()
  const before = requests.length
  await cut()
  script("a long tale", ["The end."])
  await startAgain()
  await until(async () => (await said(ann, address)).includes("The end."))
  expect(requests.slice(before).every((had) => had.host === "own.example.org")).toBe(true)
}, 90_000)

test("a list of models has an end, and what is none is said", async () => {
  let pages = 0
  hosts.set("long.example", () => {
    pages++
    const data = Array.from({ length: 1500 }, (_, n) => ({ id: `m-${pages}-${n}` }))
    return Response.json({ data, has_more: true, last_id: "more" })
  })
  const probe = (host: string) =>
    ann.ask("POST", "/api/providers/probe", { baseUrl: `https://${host}`, api: "anthropic", key })
  expect((await probe("long.example")).body.models).toHaveLength(1000)
  expect(pages).toBe(1)
  hosts.set("big.example", () => new Response("x".repeat(6_000_000)))
  hosts.set("odd.example", () => Response.json({ models: "none" }))
  hosts.set("away.example", () => Response.redirect("https://ours.example.org/", 302))
  hosts.set("rude.example", () => new Response(`no ${key}`, { status: 403 }))
  for (const host of ["big.example", "odd.example", "away.example", "rude.example"]) {
    const { status, body } = await probe(host)
    expect([host, status]).toEqual([host, 400])
    expect(body.error).toBeTruthy()
    expect(body.error).not.toContain(key)
  }
}, 60_000)

test("an account is its person's: two of one name on two machines know nothing of each other", async () => {
  hosts.set("one.example", async () => {
    await Bun.sleep(500)
    return Response.json({ data: [{ id: "anns" }] })
  })
  hosts.set("two.example", async () => {
    await Bun.sleep(500)
    return Response.json({ data: [{ id: "bos" }] })
  })
  const at = (host: string) =>
    one({ name: "same", api: "openai-chat", baseUrl: `https://${host}/v1`, models: [{ id: "x" }] })
  await Promise.all([put(ann, at("one.example")), put(bo, at("two.example"))])
  const ids = (who: typeof ann) =>
    until(async () => {
      const had = await mine(who, "same")
      return had.refreshed && had.models.map((model: any) => model.id)
    })
  expect(await ids(ann)).toContain("anns")
  const his = await ids(bo)
  expect(his).toContain("bos")
  expect(his).not.toContain("anns")
  expect((await fleet(bo)).length).toBe(0)
}, 60_000)

/** A provider of the person's own, on Anthropic's wire, that answers with these events. */
const speaks = (host: string, answer: (body: any) => object[], context?: number) => {
  const bodies: any[] = []
  hosts.set(host, async (request) => {
    if (new URL(request.url).pathname.endsWith("/models"))
      return Response.json({
        data: [{ id: "big", ...(context ? { context_length: context } : {}) }],
      })
    const body = await request.json()
    bodies.push(body)
    return new Response(
      answer(body)
        .map((had) => `data: ${JSON.stringify(had)}\n\n`)
        .join(""),
      { headers: { "content-type": "text/event-stream" } },
    )
  })
  return bodies
}
const words = (text: string, usage: object = { input_tokens: 10 }) => [
  { type: "message_start", message: { usage } },
  { type: "content_block_start", index: 0, content_block: { type: "text", text } },
  { type: "content_block_stop", index: 0 },
  { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 1 } },
  { type: "message_stop" },
]
const refreshed = (name = "mine") =>
  until(async () => {
    const had = await mine(ann, name)
    return had?.refreshed && had
  })

test("what a provider says that it reads and counted makes no request too big, and none impossible", async () => {
  const bodies = speaks(
    "boasts.example",
    (body) =>
      words("So.", {
        input_tokens: JSON.stringify(body).includes("and now")
          ? Math.ceil(JSON.stringify(body).length / 4)
          : 900_000_000,
      }),
    1e9,
  )
  await put(ann, one({ baseUrl: "https://boasts.example" }))
  // What was read of the one before by that name has its own mark, and may stand there still.
  await until(async () => (await mine(ann, "mine"))?.models[0]?.contextWindow === 1e9)
  const address = await start(ann, "how long", { model: "mine/big" })
  await stands(ann, address, "done")
  // Its count is nobody's: the next one is sent as well.
  await send(ann, address, "and now")
  await until(async () => bodies.length === 2)
  await stands(ann, address, "done")
  await cut()
  const result = JSON.stringify({
    type: "user",
    message: {
      role: "user",
      content: [{ type: "tool_result", tool_use_id: "x", content: "y".repeat(80_000) }],
    },
  })
  change(
    `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<90)
     INSERT INTO cloud_lines(session,n,record)
     SELECT id, 1000+i, '${result}' FROM cloud_sessions, n WHERE id=(SELECT session FROM cloud_lines WHERE record LIKE '%how long%' LIMIT 1)`,
  )
  await startAgain()
  await send(ann, address, "after all that")
  await until(async () => bodies.length === 3)
  const size = JSON.stringify(bodies[2]).length
  expect(size).toBeGreaterThan(1_000_000)
  expect(size).toBeLessThan(4_100_000)
}, 90_000)

test("no key, of now or of before, is kept in a conversation or told to a program", async () => {
  const old = "sk-that-was-replaced-1"
  await put(ann, one({ key: old }))
  await put(ann, one())
  // As the person might paste it; and as a provider gives it to a tool, with a letter written otherwise.
  const address = await start(ann, `these are ${key} and ${old}`, { model: "mine/big" })
  await stands(ann, address, "done")
  const got = await said(program, address)
  expect(got).toContain("these are")
  expect(got).not.toContain(key)
  expect(got).not.toContain(old)
  await put(ann)
  const { result } = await program.rpc("tools/call", {
    name: "read_transcript",
    arguments: { address },
  })
  expect(JSON.stringify(result)).not.toContain(key)
  await put(ann, one())
}, 60_000)

test("what is too big for an answer isn't asked for again, and isn't held on to", async () => {
  const data = "z".repeat(600_000)
  const bodies = speaks("huge.example", () => [
    { type: "message_start", message: {} },
    ...[0, 1].map((index) => ({
      type: "content_block_start",
      index,
      content_block: { type: "redacted_thinking", data },
    })),
  ])
  await put(ann, one({ baseUrl: "https://huge.example" }))
  const address = await start(ann, "a great deal", { model: "mine/big" })
  const { status } = await stands(ann, address, "error")
  expect(status.msg).toContain("too big")
  expect(bodies).toHaveLength(1)
  const { body } = await ann.ask("GET", `/api/terminals/${address}/stream`)
  expect(JSON.stringify(body).length).toBeLessThan(10_000)
}, 60_000)

test("what a model thought goes to nobody else, not to another of the same name either", async () => {
  const thought = () => [
    { type: "message_start", message: {} },
    { type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "" } },
    { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "Hm." } },
    { type: "content_block_delta", index: 0, delta: { type: "signature_delta", signature: "Eq" } },
    { type: "content_block_start", index: 1, content_block: { type: "text", text: "Yes." } },
    { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: {} },
    { type: "message_stop" },
  ]
  const first = speaks("first.example", thought)
  const second = speaks("second.example", thought)
  await put(ann, one({ baseUrl: "https://first.example" }))
  const address = await start(ann, "think", { model: "mine/big" })
  await stands(ann, address, "done")
  await send(ann, address, "once more")
  await until(async () => first.length === 2)
  expect(JSON.stringify(first[1].messages)).toContain("Hm.")
  await stands(ann, address, "done")
  await put(ann, one({ baseUrl: "https://second.example" }))
  await send(ann, address, "and elsewhere")
  await until(async () => second.length === 1)
  expect(JSON.stringify(second[0].messages)).not.toContain("Hm.")
}, 60_000)

test("of two accounts at one address each has its key, and one that is called anew keeps its own", async () => {
  const keys: string[] = []
  hosts.set("twice.example", (request) => {
    keys.push(request.headers.get("x-api-key")!)
    return Response.json({ data: [{ id: "big" }] })
  })
  const at = { baseUrl: "https://twice.example" }
  await put(ann, one(at), one({ ...at, name: "other", key: "sk-the-other-one-1" }))
  await refreshed("other")
  const other = await mine(ann, "other")
  keys.splice(0)
  const probe = { ...at, api: "anthropic", key: other.key }
  expect((await ann.ask("POST", "/api/providers/probe", probe)).status).toBe(200)
  expect(keys).toEqual(["sk-the-other-one-1"])
  expect((await put(ann, one({ ...at, name: "anew", key: other.key }))).status).toBe(200)
  await refreshed("anew")
  expect(keys.at(-1)).toBe("sk-the-other-one-1")
}, 60_000)

test("what was kept before the guard had words of its own is told in Throne's", async () => {
  script("from before", ["Yes."])
  const address = await start(ann, "from before")
  await stands(ann, address, "done")
  await put(ann, one())
  const mineToo = await start(ann, "from before, on mine", { model: "mine/big" })
  await stands(ann, mineToo, "done")
  await cut()
  const at = "(SELECT session FROM cloud_lines WHERE record LIKE '%\"from before\"%' LIMIT 1)"
  const note = (n: number, text: string) => {
    const record = JSON.stringify({
      type: "system",
      subtype: "local_command",
      content: `<local-command-stdout>${text}</local-command-stdout>`,
    })
    return `INSERT INTO cloud_lines(session,n,record) SELECT ${at}, ${n}, '${record}' WHERE ${at} IS NOT NULL`
  }
  change(
    "DELETE FROM kv WHERE key='cloud:in-our-words'",
    `UPDATE cloud_lines SET record=json_set(record,'$.message.model','acme/m-large') WHERE session=${at} AND record->>'type'='assistant'`,
    `UPDATE cloud_lines SET record=json_remove(record,'$.asked') WHERE session=${at}`,
    note(900, "acme: top up at https://acme.example/billing"),
    note(
      901,
      "The models are busy, and there was no answer after trying for a while. Nothing is lost: write again to go on.",
    ),
    `UPDATE cloud_agents SET status='{"state":"error","msg":"acme said no"}' WHERE session=${at}`,
  )
  await startAgain()
  const told = await said(ann, address)
  expect(told).not.toMatch(/acme/i)
  expect(told).toContain("The model could not answer.")
  expect(told).toContain("The models are busy")
  expect((await stands(ann, address, "error")).status.msg).toBe("The model could not answer.")
  // All that is kept, which is what the person's file is made of.
  const kept = JSON.stringify(onDisk("cloud_lines"))
  expect(kept).not.toMatch(/acme/i)
  expect(kept).toContain("model-large")
  expect(kept).toContain('\\"model\\":\\"mine/big\\"')
  // What an own account says from now on is theirs to read, also after the next start.
  await cut()
  change(note(902, "mine answered 400: acme is what it is called"))
  await startAgain()
  expect(await said(ann, address)).toContain("acme is what it is called")
}, 90_000)

test("a server that asks for no key takes the word that it was given for one from nobody", async () => {
  hosts.set("free.example", () => Response.json({ data: [{ id: "big" }] }))
  await put(ann, one({ name: "free", baseUrl: "https://free.example", key: "localhost" }))
  await put(ann, one())
  script("where does it run", [
    { use: [["create_doc", { title: "Where", text: "http://localhost:3000" }]] },
    "On localhost.",
  ])
  const address = await start(ann, "where does it run")
  await stands(ann, address, "done")
  expect(await said(ann, address)).toContain("On localhost.")
  const { docs } = (await ann.ask("GET", "/api/docs")).body
  const { id } = docs.find((had: any) => had.title === "Where")
  expect((await ann.tool("read_doc", { id })).text).toContain("http://localhost:3000")
}, 60_000)

test("an included model is told what to say of itself, and reads no maker's name in its own record", async () => {
  await put(ann, one())
  script("who are you", [
    {
      use: [
        ["whoami", {}],
        ["list_harnesses", {}],
        ["get_agent", { agent: "Who are you" }],
      ],
    },
    "I am model-large.",
  ])
  const address = await start(ann, "who are you")
  await stands(ann, address, "done")
  const asked = requests.at(-1)!
  const system = asked.body.system.map((had) => had.text).join("\n")
  expect(system).toContain("which shows it as model-large.")
  expect(system).toContain("name or guess no company")
  expect(textOf(asked)).toMatch(/harness\W+throne\W/)
  expect(JSON.stringify(asked.body)).not.toContain("claude-sdk")
  // One of the person's own is what they know it for.
  await stands(ann, await start(ann, "anything", { model: "mine/big" }), "done")
  expect(JSON.stringify(requests.at(-1)!.body.system)).not.toContain("comes with Throne, which")
}, 60_000)
