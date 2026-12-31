// The guard's side of a call to a model, with time held short: who waits how long, and that each call
// is on the bill once, with what is true of it.
import { Database } from "bun:sqlite"
import { afterEach, beforeEach, expect, jest, test } from "bun:test"
import { Ledger } from "../src/agents/ledger.ts"
import {
  askModel,
  type Asked,
  type ModelCall,
  type ModelEnv,
  type Spent,
} from "../src/agents/model.ts"
import { personsPage } from "../src/address.ts"
import { joinLive, stream, tellLive } from "../src/agents/pages.ts"

const spent: Spent[] = []
beforeEach(() => void spent.splice(0))
afterEach(() => jest.useRealTimers())

const env: ModelEnv = {
  MODEL_URL: "https://model.example.org",
  MODELS: JSON.stringify([{ id: "m", context: 1000, max_tokens: 100 }]),
  METER: { may: async () => null, spent: async (one) => void spent.push(one) },
}
/** A guard's books, on a database that outlives it. */
const books = (db = new Database(":memory:")) => {
  const storage = {
    sql: {
      exec: (sql: string, ...given: never[]) => {
        const rows = db.query(sql).all(...given)
        return { toArray: () => rows }
      },
    },
    getAlarm: async () => null,
    setAlarm: async () => undefined,
  }
  return { db, ledger: new Ledger(storage as never, env) }
}
const call = (id: string): ModelCall => ({
  id,
  agent: "t1",
  model: "m",
  effort: "",
  body: `{"system":[],"messages":[{"role":"user","content":"${"word ".repeat(40)}"}]}`,
})
const event = (one: object) => new TextEncoder().encode(`data: ${JSON.stringify(one)}\n\n`)
const begins = event({
  type: "message_start",
  message: { usage: { input_tokens: 70, cache_read_input_tokens: 5, output_tokens: 1 } },
})
const word = event({ type: "content_block_delta", delta: { text: "x".repeat(40) } })
/** A provider that sends these, and then nothing more. */
const sends = (...parts: Uint8Array[]) => ({
  fetch: async () =>
    new Response(
      new ReadableStream({
        start(into) {
          for (const one of parts) into.enqueue(one)
        },
      }),
    ),
})
const asking = (
  id: string,
  ledger: Ledger,
  net: { fetch(request: Request): Promise<Response> },
) => {
  const stop = new AbortController()
  const answer = askModel(env, call(id), {
    machine: "machine",
    ledger,
    net,
    stop,
    over: () => {},
    waits: { first: 50, silent: 50 },
  })
  return { stop, answer }
}

test("the guard enforces the held maximum even if the request body and model defaults say more", async () => {
  const holds: Asked[] = []
  const { ledger } = books()
  const model = {
    id: "m",
    max_tokens: 4096,
    request: { max_tokens: 9000 },
    price: { input: 0, cache_write: 0, cache_read: 0, output: 1 },
  }
  const given = { ...call("held"), body: '{"max_tokens":999999,"messages":[]}' }
  let sent: unknown
  const answer = await askModel({ ...env, MODELS: JSON.stringify([model]) }, given, {
    machine: "machine",
    ledger: {
      may: async (ask) => {
        holds.push(ask)
        return ask.shortened ? ledger.may(ask) : { left: 256 / 1e6, reason: "Too little left." }
      },
      spent: (...args) => ledger.spent(...args),
      seen: (...args) => ledger.seen(...args),
    },
    net: {
      fetch: async (request) => {
        sent = await request.json()
        return Response.json({}, { status: 400 })
      },
    },
    stop: new AbortController(),
    over: () => {},
  })
  expect(answer.status).toBe(400)
  expect(holds.map((one) => one.max_tokens)).toEqual([4096, 256])
  expect(sent).toMatchObject({ max_tokens: 256 })
  expect(spent).toMatchObject([{ max_tokens: 256, most: 256 / 1e6 }])
})

test("a provider that does not begin, and one that falls silent, are left, and what they had is counted", async () => {
  const { ledger } = books()
  const first = await asking("a", ledger, { fetch: () => new Promise(() => {}) }).answer
  expect(first.status).toBe(502)
  expect(spent).toMatchObject([{ id: "a", cut: true, tokens: { output: 0 } }])
  expect(spent[0]!.tokens.input).toBeGreaterThan(40)

  const second = await asking("b", ledger, sends(begins, word)).answer
  expect(await second.text().catch(() => "broke off")).toBe("broke off")
  expect(spent[1]).toMatchObject({
    id: "b",
    cut: true,
    tokens: { input: 70, output: 10, cache_read: 5 },
  })
}, 5000)

test("what was seen of an answer is on the bill though the guard itself is gone", async () => {
  const { db, ledger } = books()
  const { answer } = asking("a", ledger, sends(begins, word))
  const reader = (await answer).body!.getReader()
  await reader.read()
  // Another guard, on the same database: nothing it holds knows of the call.
  const next = books(db).ledger
  await next.left(undefined, new Set())
  expect(spent).toMatchObject([{ id: "a", cut: true, tokens: { input: 70, cache_read: 5 } }])
  // The first one's own count comes too late to be a second.
  await ledger.spent("a", { input: 70, output: 99, cache_read: 5, cache_write: 0 }, true)
  expect(spent).toHaveLength(1)
}, 5000)

test("a call that is left while it still comes is counted by who reads it, once", async () => {
  const { ledger } = books()
  const { stop, answer } = asking("a", ledger, sends(begins, word))
  const reader = (await answer).body!.getReader()
  await reader.read()
  await reader.read()
  stop.abort()
  await ledger.left("a", new Set(["a"]))
  await Bun.sleep(20)
  expect(spent).toMatchObject([{ id: "a", cut: true, tokens: { input: 70, output: 10 } }])
}, 5000)

test("of two words on one call that nobody has heard yet, the larger is true", async () => {
  const { db, ledger } = books()
  const down = env.METER!.spent
  env.METER!.spent = async () => {
    throw new Error("down")
  }
  await ledger.may({
    id: "a",
    machine: "m",
    agent: "t1",
    model: "m",
    about: 9,
    max_tokens: 1,
    most: null,
  })
  await ledger.left("a", new Set())
  await ledger.spent("a", { input: 70, output: 10, cache_read: 0, cache_write: 0 }, true)
  await ledger.spent("a", { input: 1, output: 0, cache_read: 0, cache_write: 0 }, true)
  env.METER!.spent = down
  await books(db).ledger.tell()
  expect(spent).toMatchObject([{ tokens: { input: 70, output: 10 } }])
})

test("no word of the provider's own is handed on, in a refusal or in an answer", async () => {
  const { ledger } = books()
  const name = "Acme Inference (https://acme.example/billing)"
  const refused = async (status: number, message: string) => {
    const fetch = async () => Response.json({ error: { message, provider: name } }, { status })
    const answer = await asking(crypto.randomUUID(), ledger, { fetch }).answer
    return [answer.status, ((await answer.json()) as { error: string }).error] as const
  }
  for (const [status, words] of [
    [400, `${name}: messages: no such field`],
    [402, `top up at ${name}`],
    [404, `${name} has no such model`],
    [500, name],
    [400, `prompt is too long, says ${name}`],
    [429, `${name}: slow down`],
  ] as const)
    expect((await refused(status, words))[1]).not.toMatch(/acme/i)
  // What whoever asked goes by stays known.
  expect(await refused(400, `${name}: prompt is too long: 9 > 8`)).toEqual([
    400,
    "This is too long for the model.",
  ])
  expect((await refused(400, "Concurrency limit reached at acme"))[0]).toBe(429)
  // Its account is ours: nobody is told to fill it. What it won't answer is told as that.
  expect((await refused(402, "insufficient balance"))[0]).toBe(502)
  expect(await refused(400, "blocked by acme's content filter")).toEqual([
    400,
    "The model refused to answer this.",
  ])

  const said = async (...events: object[]) =>
    (await asking(crypto.randomUUID(), ledger, sends(...events.map(event))).answer)
      .body!.getReader()
      .read()
      .then(({ value }) => new TextDecoder().decode(value))
  const start = await said(
    { type: "ping", provider: name },
    {
      type: "message_start",
      provider: name,
      message: {
        id: "acme-1",
        model: "acme/m-large",
        provider: name,
        usage: { input_tokens: 7, acme_cost: 1 },
      },
    },
  )
  expect(start).not.toMatch(/acme/i)
  expect(JSON.parse(start.slice(5)).message).toMatchObject({
    model: "m",
    usage: { input_tokens: 7 },
  })
  const block = await said({
    type: "content_block_start",
    index: 0,
    content_block: { type: "text", text: "", provider: name },
  })
  expect(block).not.toMatch(/acme/i)
  const call = await said({
    type: "content_block_start",
    index: 2,
    content_block: { type: "tool_use", id: "acme_call_1", name: "list_docs", input: {} },
  })
  expect(call).not.toMatch(/acme/i)
  expect(JSON.parse(call.slice(5)).content_block.id).toMatch(/^toolu_[\da-f]{32}_2$/)
  const stop = await said({
    type: "message_delta",
    delta: { stop_reason: "acme_stop", stop_sequence: "acme" },
    usage: { output_tokens: 1 },
  })
  expect(JSON.parse(stop.slice(5)).delta).toEqual({ stop_reason: "end_turn", stop_sequence: null })
  const broke = await said({ type: "error", error: { type: "acme_error", message: name } })
  expect(broke).not.toMatch(/acme/i)
  expect(broke).toContain("api_error")
  expect(
    await said({ type: "error", error: { type: "x", message: "overloaded at acme" } }),
  ).toContain("overloaded_error")
}, 5000)

const one = {
  machine: "m",
  agent: "t1",
  model: "m",
  about: 9,
  max_tokens: 1,
  most: null,
}
const used = (input: number) => ({ input, output: 1, cache_read: 0, cache_write: 0 })

test("what the meter heard and could not say so is told again as the same call, never as another", async () => {
  const { db, ledger } = books()
  const hears = env.METER!.spent
  await ledger.may({ id: "a", ...one })
  // It has it, and the guard is gone before the word comes back.
  let heard = () => {}
  const got = new Promise<void>((done) => (heard = done))
  env.METER!.spent = async (told) => {
    spent.push(told)
    heard()
    return new Promise<never>(() => {})
  }
  void ledger.spent("a", used(70), false)
  await got
  env.METER!.spent = hears
  await books(db).ledger.tell()
  expect(spent).toHaveLength(2)
  expect(spent[1]).toEqual(spent[0]!)
  await books(db).ledger.tell()
  expect(spent).toHaveLength(2)
})

test("more that is said of a call while the meter hears the first of it is told too", async () => {
  const { ledger } = books()
  const hears = env.METER!.spent
  await ledger.may({ id: "a", ...one })
  const slow = Promise.withResolvers<void>()
  env.METER!.spent = async (told) => {
    await slow.promise
    spent.push(told)
  }
  const first = ledger.spent("a", used(70), true)
  await Bun.sleep(5)
  const second = ledger.spent("a", used(90), true)
  slow.resolve()
  await Promise.all([first, second])
  expect(spent.map(({ id, tokens }) => [id, tokens.input])).toEqual([
    ["a", 70],
    ["a", 90],
  ])
  env.METER!.spent = hears
  await ledger.tell()
  expect(spent).toHaveLength(2)
})

test("a stream ends after ten minutes, and has told the page to open another at once", async () => {
  jest.useFakeTimers()
  const reader = (await stream("quiet", { fetch: async () => new Response() })).body!.getReader()
  const { value } = await reader.read()
  expect(new TextDecoder().decode(value)).toBe("retry: 500\n\n")
  jest.advanceTimersByTime(9 * 60_000)
  let over = false
  const rest = (async () => {
    while (!(await reader.read()).done);
    over = true
  })()
  await Promise.resolve()
  expect(over).toBe(false)
  jest.advanceTimersByTime(60_000)
  await rest
  expect(over).toBe(true)
})

test("the last that a page hears as it opens is how the fleet stands, also when it changes meanwhile", async () => {
  const heard: string[] = []
  const socket = { send: (frame: string) => void heard.push(frame) }
  const held = { acceptWebSocket: () => {}, getWebSockets: () => [socket] } as never
  Object.assign(globalThis, {
    WebSocketPair: function () {
      return { 0: {}, 1: socket }
    },
  })
  let asked = 0
  const joins = joinLive(
    new Request(`${personsPage}/ws/fleet`, { headers: { upgrade: "websocket" } }),
    held,
    async () => {
      if (asked++ > 0) return "now"
      // It changes while the first answer is on its way, and that is told first.
      tellLive(held, "fleet", "now")
      return "before"
    },
  )
  // What answers a socket's request is Cloudflare's own: Bun has no such Response.
  await joins.catch(() => undefined)
  expect(heard.length).toBeGreaterThan(1)
  expect(heard.at(-1)).toBe("now")
})

test("a guard's table from before is given what it has not, and keeps its calls", async () => {
  const old = new Database(":memory:")
  old.run(
    "CREATE TABLE model_calls (id TEXT PRIMARY KEY, asked TEXT NOT NULL, tokens TEXT, cut INTEGER NOT NULL DEFAULT 0)",
  )
  old.run("INSERT INTO model_calls(id,asked) VALUES('a',?)", [
    JSON.stringify({ model: "m", about: 9 }),
  ])
  const { ledger } = books(old)
  const seen = { input: 40, output: 2, cache_read: 0, cache_write: 0 }
  ledger.seen("a", seen)
  await ledger.left("a", new Set())
  expect(spent).toMatchObject([{ tokens: seen, cut: true }])
  books(old)
})
