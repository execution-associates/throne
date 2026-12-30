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
const short = { first: 300, silent: 300, idle: 700, all: 2000 }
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

const starts = (index: number, content_block: object) => ({
  type: "content_block_start",
  index,
  content_block,
})
const more = (index: number, delta: object) => ({ type: "content_block_delta", index, delta })

test("the key is found however it is written, and before anything is cut", async () => {
  // Its first half where a block begins, the second as it goes on.
  const split = await ask("anthropic", () =>
    stream(begin, starts(0, { type: "text", text: key.slice(0, 10) }), say(key.slice(10)), ...over),
  )
  expect(joined(split.events, "text")).toBe("[key]")
  // Its first letter as JSON may write it, in what a tool is given.
  const escaped = `\\u0073${key.slice(1)}`
  const given = await ask("anthropic", () =>
    stream(
      begin,
      starts(0, { type: "tool_use", id: "a", name: "look", input: {} }),
      more(0, { type: "input_json_delta", partial_json: `{"at":"${escaped.slice(0, 9)}` }),
      more(0, { type: "input_json_delta", partial_json: `${escaped.slice(9)}"}` }),
      ...over,
    ),
  )
  expect(JSON.parse(joined(given.events, "partial_json"))).toEqual({ at: "[key]" })
  // At the end of what is kept of a mistake.
  const words = `${"x".repeat(390)} ${key}`
  for (const answer of [
    () => Response.json({ error: { message: words } }, { status: 400 }),
    () => stream(begin, { type: "error", error: { type: "api_error", message: words } }),
  ]) {
    const { error, events } = await ask("anthropic", answer)
    expect(error || errorOf(events)).not.toContain(key.slice(0, 6))
  }
})

test("all that it says is counted, in whatever part of an answer it stands", async () => {
  const data = "x".repeat(900_000)
  const { text, events } = await ask("anthropic", () =>
    stream(begin, ...[0, 1, 2].map((n) => starts(n, { type: "redacted_thinking", data })), ...over),
  )
  expect(errorOf(events)).toBe("mine: its answer was too big")
  expect(text.length).toBeLessThan(1_500_000)
  // Held until the end, as a second tool's input is.
  const call = (index: number, given: string) =>
    chunk({
      tool_calls: [{ index, id: `c${index}`, function: { name: "look", arguments: given } }],
    })
  const held = await ask("openai-chat", () =>
    stream(
      call(0, "{}"),
      ...Array.from({ length: 30 }, () => call(1, "y".repeat(50_000))),
      "[DONE]",
    ),
  )
  expect(errorOf(held.events)).toBe("mine: its answer was too big")
  // It isn't asked for once more: that would be as long.
  expect(held.events.at(-1).error.type).toBe("invalid_request_error")
})

test("what is many things in few letters isn't taken apart, and a line in crumbs is read once", async () => {
  const many = await ask("anthropic", () => stream(begin, `[${"{},".repeat(320_000)}{}]`, ...over))
  expect(errorOf(many.events)).toBe("mine: its answer was too big")
  const crumbs = new TextEncoder().encode("y".repeat(256))
  let sent = 0
  const began = performance.now()
  const slow = await ask(
    "anthropic",
    () =>
      new Response(
        new ReadableStream({
          pull(into) {
            into.enqueue(crumbs)
            if (++sent > 20_000) into.close()
          },
        }),
        { headers: { "content-type": "text/event-stream" } },
      ),
  )
  expect(errorOf(slow.events)).toBe("mine: its answer was too big")
  expect(sent * 256).toBeLessThan(1_300_000)
  expect(performance.now() - began).toBeLessThan(1500)
})

test("a provider that is only still there is left, and so is one that nobody listens to", async () => {
  const still = (gone: () => void) =>
    new Response(
      new ReadableStream({
        async pull(into) {
          await Bun.sleep(30)
          into.enqueue(new TextEncoder().encode(": thinking\n\n"))
        },
        cancel: gone,
      }),
      { headers: { "content-type": "text/event-stream" } },
    )
  let gone = 0
  const began = performance.now()
  const left = await ask("anthropic", () => still(() => void gone++))
  expect(errorOf(left.events)).toBe("mine: its answer had no end")
  expect(performance.now() - began).toBeLessThan(1500)
  let ended = 0
  let signal: AbortSignal | undefined
  const answer = await askOwn(
    own("anthropic"),
    { effort: "", body },
    {
      fetch: async (request) => {
        signal = request.signal
        return still(() => void gone++)
      },
      stop: new AbortController().signal,
      quirks: {},
      waits: { ...short, idle: 60_000, all: 60_000 },
      over: () => void ended++,
    },
  )
  const reader = answer.body!.getReader()
  void reader.read().catch(() => undefined)
  await Bun.sleep(50)
  await reader.cancel()
  await Bun.sleep(100)
  expect({ ended, aborted: signal!.aborted, gone }).toEqual({ ended: 1, aborted: true, gone: 2 })
})

test("what is held back stays of its own kind, and a tool's call is one of all in the conversation", async () => {
  const { events } = await ask("anthropic", () =>
    stream(
      begin,
      starts(0, { type: "thinking", thinking: "", signature: "" }),
      more(0, { type: "thinking_delta", thinking: "docs" }),
      more(0, { type: "signature_delta", signature: "EqQBSIG" }),
      ...over,
    ),
  )
  expect(joined(events, "thinking")).toBe("docs")
  expect(joined(events, "signature")).toBe("EqQBSIG")
  const before = JSON.stringify({
    messages: [
      { role: "user", content: [{ type: "text", text: "Look." }] },
      { role: "assistant", content: [{ type: "tool_use", id: "call_0", name: "look", input: {} }] },
      { role: "user", content: [{ type: "tool_result", tool_use_id: "call_0", content: "x" }] },
    ],
  })
  const calls = async (id: string, given = before) => {
    const got = await ask(
      "anthropic",
      () => stream(begin, starts(0, { type: "tool_use", id, name: "look", input: {} }), ...over),
      { body: given },
    )
    return got.events.find((one) => one.content_block)!.content_block.id
  }
  expect(await calls("call_0")).toMatch(/^toolu_/)
  expect(await calls("call_1")).toBe("call_1")
  // One of before is no call of this answer.
  const none = await ask("anthropic", () => stream(begin, block, say("No."), ...over), {
    body: before,
  })
  expect(none.events.at(-2).delta.stop_reason).toBe("end_turn")
})

test("a tool that is given nothing is used, as each wire says that", async () => {
  // As Anthropic's own does it: one piece, and nothing in it.
  const { events } = await ask("anthropic", () =>
    stream(
      begin,
      starts(0, { type: "tool_use", id: "toolu_1", name: "list_docs", input: {} }),
      more(0, { type: "input_json_delta", partial_json: "" }),
      { type: "content_block_stop", index: 0 },
      { type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 1 } },
      { type: "message_stop" },
    ),
  )
  expect(errorOf(events)).toBeUndefined()
  expect(joined(events, "partial_json")).toBe("")
  expect(events.at(-2).delta.stop_reason).toBe("tool_use")
  const chat = await ask("openai-chat", () =>
    stream(
      chunk({
        tool_calls: [{ index: 0, id: "a", function: { name: "list_docs", arguments: "" } }],
      }),
      chunk({}, "tool_calls"),
      "[DONE]",
    ),
  )
  expect(errorOf(chat.events)).toBeUndefined()
  expect(chat.events.at(-2).delta.stop_reason).toBe("tool_use")
})

test("a tool that is given more parts than are taken apart is no broken line, and isn't asked for again", async () => {
  const piece = `${'"",'.repeat(80_000)}`
  const { events } = await ask("anthropic", () =>
    stream(
      begin,
      starts(0, { type: "tool_use", id: "a", name: "look", input: {} }),
      ...['{"at":[', piece, piece, piece, piece, '""]}'].map((partial_json) =>
        more(0, { type: "input_json_delta", partial_json }),
      ),
      ...over,
    ),
  )
  expect(events.at(-1)).toMatchObject({
    type: "error",
    error: { type: "invalid_request_error", message: "mine: its answer was too big" },
  })
})

test("a word that a server was given for want of a key is no secret", async () => {
  const answer = await askOwn(
    { ...own("anthropic"), key: "localhost" },
    { effort: "", body },
    {
      fetch: async () => stream(begin, block, say("It is at localhost."), ...over),
      stop: new AbortController().signal,
      quirks: {},
      waits: short,
    },
  )
  expect(await answer.text()).toContain("localhost.")
})
