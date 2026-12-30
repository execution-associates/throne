// A provider of the person's own may be anybody's server, so here it is every kind of bad one, asked
// directly and with nothing else of the cloud.
import { expect, test } from "bun:test"
import { askOwn, type Own, type Quirks } from "../src/agents/own-wire.ts"

const key = "sk-the-persons-own-0001"
const own = (api: Own["api"]): Own => ({
  id: "mine/big",
  provider: "mine",
  api,
  baseUrl: "https://mine.example/v1",
  key,
  model: { id: "big" },
})
const body = JSON.stringify({
  system: [{ type: "text", text: "Be brief." }],
  tools: [{ name: "look", description: "Looks.", input_schema: { type: "object" } }],
  messages: [{ role: "user", content: [{ type: "text", text: "Hello" }] }],
})
const short = { first: 300, silent: 300, all: 2000 }
const ask = async (
  api: Own["api"],
  fetch: (request: Request) => Response | Promise<Response>,
  more: { quirks?: Quirks; effort?: string; body?: string } = {},
) => {
  const answer = await askOwn(
    own(api),
    { effort: more.effort ?? "", body: more.body ?? body },
    {
      fetch: async (request) => fetch(request),
      stop: new AbortController().signal,
      quirks: more.quirks ?? {},
      waits: short,
    },
  )
  const text = await answer.text()
  const events = answer.ok
    ? text
        .split("\n")
        .filter((line) => line.startsWith("data:"))
        .map((line) => JSON.parse(line.slice(5)))
    : []
  return { status: answer.status, text, events, error: answer.ok ? "" : JSON.parse(text).error }
}
const stream = (...events: unknown[]) =>
  new Response(
    events
      .map((one) => `data: ${typeof one === "string" ? one : JSON.stringify(one)}\n\n`)
      .join(""),
    {
      headers: { "content-type": "text/event-stream" },
    },
  )
const chunk = (delta: object, finish: string | null = null) => ({
  choices: [{ index: 0, delta, finish_reason: finish }],
})
const errorOf = (events: any[]) => events.find((one) => one.type === "error")?.error.message
const joined = (events: any[], field: string) =>
  events.map((one) => one.delta?.[field] ?? "").join("")

test("OpenAI's chat comes as Anthropic's events: thought, words, and tools whose calls are told apart", async () => {
  let sent: any
  let headers = new Headers()
  const { events } = await ask("openai-chat", async (request) => {
    sent = await request.json()
    headers = request.headers
    expect(request.url).toBe("https://mine.example/v1/chat/completions")
    expect(request.redirect).toBe("manual")
    const call = (index: number, id: string) =>
      chunk({ tool_calls: [{ index, id, function: { name: "look", arguments: '{"at":' } }] })
    return stream(
      chunk({ reasoning_content: "Hm." }),
      chunk({ content: "One " }),
      chunk({ content: "moment." }),
      call(0, "a"),
      chunk({ tool_calls: [{ index: 0, function: { arguments: "1}" } }] }),
      call(1, "a"),
      chunk({ tool_calls: [{ index: 1, function: { arguments: "2}" } }] }),
      chunk({}, "tool_calls"),
      { choices: [], usage: { prompt_tokens: 7, completion_tokens: 3 } },
      "[DONE]",
    )
  })
  expect(headers.get("authorization")).toBe(`Bearer ${key}`)
  expect(sent).toMatchObject({ model: "big", stream: true })
  expect(sent.tools[0].function.name).toBe("look")
  expect(joined(events, "thinking")).toBe("Hm.")
  expect(joined(events, "text")).toBe("One moment.")
  const calls = events.filter((one) => one.content_block?.type === "tool_use")
  expect(calls).toHaveLength(2)
  expect(new Set(calls.map((one) => one.content_block.id)).size).toBe(2)
  expect(events.at(-2)).toMatchObject({ delta: { stop_reason: "tool_use" } })
  expect(events.at(-1).type).toBe("message_stop")
})

test("what a model doesn't take is found out by its own words, once, and it is asked again", async () => {
  const quirks: Quirks = {}
  const bodies: any[] = []
  const provider = async (request: Request) => {
    const sent: any = await request.json()
    bodies.push(sent)
    const no = (message: string) => Response.json({ error: { message } }, { status: 400 })
    if ("stream_options" in sent) return no("Unrecognized request argument: stream_options")
    if ("max_tokens" in sent)
      return no("Unsupported parameter: 'max_tokens'. Use 'max_completion_tokens' instead.")
    return stream(chunk({ content: "Yes." }), chunk({}, "stop"), "[DONE]")
  }
  const given = { ...JSON.parse(body), max_tokens: 100 }
  const first = await ask("openai-chat", provider, { quirks, body: JSON.stringify(given) })
  expect(joined(first.events, "text")).toBe("Yes.")
  const tries = bodies.length
  await ask("openai-chat", provider, { quirks, body: JSON.stringify(given) })
  expect(bodies.length).toBe(tries + 1)
})

test("what goes wrong is said plainly, in the provider's words, and never with the key", async () => {
  const says = async (status: number, message: string) => {
    const { error, status: got } = await ask("openai-chat", () =>
      Response.json({ error: { message } }, { status, headers: { location: "https://x.example" } }),
    )
    expect(error).not.toContain(key)
    return [got, error] as const
  }
  expect((await says(401, `bad key ${key}`))[1]).toContain("did not take your key: bad key [key]")
  expect((await says(429, "Too many requests"))[0]).toBe(429)
  expect(await says(429, "You exceeded your current quota")).toEqual([
    402,
    "Your account at mine has nothing left to spend: You exceeded your current quota.",
  ])
  expect((await says(404, "no such model"))[1]).toBe("mine has no model big: no such model")
  expect((await says(400, "This model does not support tools"))[1]).toContain("can't use tools")
  expect((await says(400, "image input is not supported"))[1]).toContain("can't look at pictures")
  expect((await says(400, "maximum context length is 8192 tokens"))[1]).toContain("context length")
  expect((await says(302, "over there"))[1]).toContain("a redirect")
})

const begin = { type: "message_start", message: { usage: { input_tokens: 1 } } }
const block = { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }
const say = (text: string) => ({
  type: "content_block_delta",
  index: 0,
  delta: { type: "text_delta", text },
})
const over = [
  { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 1 } },
  { type: "message_stop" },
]

test("the key comes back in no answer, also when it comes in pieces", async () => {
  const half = key.length / 2
  const { text, events } = await ask("anthropic", () =>
    stream(
      begin,
      block,
      say(`It is ${key.slice(0, half)}`),
      say(`${key.slice(half)}, and s`),
      ...over,
    ),
  )
  expect(text).not.toContain(key)
  expect(joined(events, "text")).toBe("It is [key], and s")
  const named = await ask("anthropic", () =>
    stream(
      begin,
      {
        type: "content_block_start",
        index: 0,
        content_block: { type: "tool_use", id: key, name: "look" },
      },
      {
        type: "content_block_start",
        index: 1,
        content_block: { type: "tool_use", id: "b", name: key },
      },
      { type: key, [key]: key },
      ...over,
    ),
  )
  expect(named.text).not.toContain(key)
})

test("an answer has a size, a time and a form, and one without is no answer", async () => {
  let gone = 0
  const forever = (piece: string, wait: number) =>
    new Response(
      new ReadableStream({
        async pull(into) {
          await Bun.sleep(wait)
          into.enqueue(new TextEncoder().encode(piece))
        },
        cancel: () => void gone++,
      }),
      { headers: { "content-type": "text/event-stream" } },
    )
  // Without an end: it is let go of when its time is over.
  const endless = await ask("anthropic", () => forever(`data: ${JSON.stringify(say("x"))}\n\n`, 20))
  expect(errorOf(endless.events)).toBe("mine: its answer had no end")
  // A line without an end, and a great many bytes.
  const line = await ask("anthropic", () => forever("x".repeat(1_000_000), 0))
  expect(errorOf(line.events)).toBe("mine: its answer was too big")
  expect(gone).toBe(2)
  // Nothing more, in the middle.
  const silent = await ask(
    "openai-chat",
    () =>
      new Response(
        new ReadableStream({
          start: (into) =>
            into.enqueue(
              new TextEncoder().encode(`data: ${JSON.stringify(chunk({ content: "a" }))}\n\n`),
            ),
        }),
      ),
  )
  expect(errorOf(silent.events)).toBeTruthy()
  expect((await ask("anthropic", () => new Promise<Response>(() => {}))).status).toBe(502)
  // Cut off before its end.
  expect(
    errorOf((await ask("anthropic", () => stream(begin, block, say("Half")))).events),
  ).toContain("before it was whole")
  const great = await ask("openai-chat", () =>
    Response.json({ choices: [{ message: { content: "x".repeat(6_000_000) } }] }),
  )
  expect(errorOf(great.events)).toBeTruthy()
}, 20_000)

test("wrong shapes break nothing, and none of them comes through", async () => {
  const odd = [
    null,
    7,
    "x",
    [],
    {},
    { type: 5 },
    { type: "content_block_start" },
    {
      type: "content_block_start",
      index: {},
      content_block: { type: "server_tool_use", name: "bash" },
    },
    { type: "content_block_delta", index: 9, delta: { type: "text_delta", text: "lost" } },
    { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: 4 } },
    {
      type: "message_start",
      message: { role: "user", usage: { input_tokens: -5, output_tokens: "many" } },
    },
  ]
  const { events } = await ask("anthropic", () =>
    stream(...odd, block, ...odd, say("Fine."), ...over),
  )
  expect(errorOf(events)).toBeUndefined()
  expect(joined(events, "text")).toBe("Fine.")
  expect(JSON.stringify(events)).not.toMatch(/lost|bash|many|-5/)
  for (const answer of [
    () => Response.json([]),
    () => Response.json({ choices: "none" }),
    () => Response.json({ error: { message: "no" } }),
    () => new Response("<html>", { headers: { "content-type": "text/html" } }),
    () => new Response("{", { headers: { "content-type": "application/json" } }),
    () => stream("not json", { choices: [{ delta: 5 }] }, { choices: [null] }),
  ])
    for (const api of ["anthropic", "openai-chat"] as const) {
      const got = await ask(api, answer)
      expect(got.status).toBe(200)
      expect(errorOf(got.events) ?? joined(got.events, "text")).toBeDefined()
    }
})

test("a picture, and what another model thought, are sent as each wire has them", async () => {
  const data = "aGVsbG8="
  const seen = JSON.stringify({
    messages: [
      {
        role: "user",
        content: [
          { type: "image", source: { type: "base64", media_type: "image/png", data } },
          { type: "text", text: "What is it?" },
        ],
      },
    ],
  })
  let sent: any
  const take = async (request: Request) => {
    sent = await request.json()
    return stream("[DONE]")
  }
  await ask("openai-chat", take, { body: seen })
  expect(JSON.stringify(sent.messages)).toContain(`"url":"data:image/png;base64,${data}"`)
  await ask("anthropic", take, { body: seen })
  expect(sent.messages[0].content[0].source.data).toBe(data)
  expect(sent.max_tokens).toBeGreaterThan(0)
})

test("an answer that comes whole is one too", async () => {
  const chat = await ask("openai-chat", () =>
    Response.json({
      choices: [{ message: { role: "assistant", content: "Whole." }, finish_reason: "stop" }],
    }),
  )
  expect(joined(chat.events, "text")).toBe("Whole.")
  const messages = await ask("anthropic", () =>
    Response.json({
      type: "message",
      content: [{ type: "tool_use", id: "a", name: "look", input: { at: 1 } }],
      stop_reason: "tool_use",
    }),
  )
  expect(joined(messages.events, "partial_json")).toBe('{"at":1}')
})
