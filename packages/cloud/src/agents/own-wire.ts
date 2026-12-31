// A model on the person's own account: asked at the address that they gave, with the key that they gave
// for it, over either of the two wires that throne speaks (server/src/llm). It answers as the included
// ones do (model.ts), in Anthropic's events, so that nothing after it knows the difference.
//
// The address may be anybody's. So nothing it says is believed further than its form: an answer has a
// size, a time and an order, each event is made anew from what it may hold, a redirect is not followed,
// and the key goes nowhere else and comes back nowhere, should the answer repeat it.
import type { ProviderModel } from "@throne/protocol"
import {
  isObject,
  type Json,
  list,
  messagesUrl,
  passThroughBody,
  providerMessage,
  signatureFor,
} from "../../../server/src/llm/anthropic.ts"
import {
  ChatStream,
  fromChatResponse,
  type StreamEvent,
  toChatRequest,
} from "../../../server/src/llm/openai.ts"
import { charsIn, isKey, parsedOf, textOf, TooMuch } from "./given.ts"
import { busyStatus, turnedAway } from "./model.ts"
import { Lines } from "./sse.ts"
import { inTime } from "./time.ts"

/** Whose model it is, and how it is reached. */
export interface Own {
  /** `<provider>/<model>`, as everything here calls it. */
  readonly id: string
  readonly provider: string
  readonly api: "openai-chat" | "anthropic"
  readonly baseUrl: string
  readonly key: string
  readonly model: ProviderModel
}
/** What a provider turned out not to take, found out as it said so. */
export interface Quirks {
  /** It wants the length of an answer by its newer name. */
  completion?: true
  /** It takes no `stream_options`, or no effort. */
  noUsage?: true
  noEffort?: true
  /** The most it writes, or reads. */
  maxOutput?: number
  context?: number
}
export interface Asking {
  readonly fetch: (request: Request) => Promise<Response>
  readonly stop: AbortSignal
  readonly quirks: Quirks
  readonly waits?: typeof waits
  /** It is over: read to its end, refused, or left. */
  readonly over?: () => void
}

/**
 * How long it may take to begin, to send nothing in the middle, to say only that it is still there, and
 * in all.
 */
export const waits = { first: 120_000, silent: 120_000, idle: 600_000, all: 30 * 60_000 }
/** The most characters of an answer; and in bytes of what they come in, of one line, and of a refusal. */
const most = {
  answer: 1_000_000,
  stream: 24_000_000,
  line: 1_100_000,
  refusal: 64_000,
  blocks: 200,
}
/** What is asked for where nobody knows how much a model writes: Anthropic's wire has to be told. */
const usualOutput = 8192

const refusal = (error: string, status: number, after?: string | null) =>
  Response.json({ error }, { status, headers: after ? { "retry-after": after } : {} })

/** Asks it, and answers its events as they come, or `{error}` with why there are none. */
export async function askOwn(own: Own, call: { effort: string; body: string }, asking: Asking) {
  const { quirks, stop, waits: wait = waits, over = () => undefined } = asking
  const given = JSON.parse(call.body) as Json
  const hidden = (text: string) => (isKey(own.key) ? text.replaceAll(own.key, "[key]") : text)
  // What it doesn't take is found out by its own words, once for each.
  for (let tries = 0; ; tries++) {
    let answer: Response
    const quit = new AbortController()
    const ended = AbortSignal.any([stop, quit.signal])
    try {
      answer = await inTime(
        asking.fetch(request(own, given, call.effort, quirks, ended)),
        wait.first,
        stop,
      )
    } catch {
      quit.abort()
      over()
      return stop.aborted
        ? refusal("it was stopped", 499)
        : refusal(`${own.provider} could not be reached, or did not answer in time`, 502)
    }
    if (answer.ok && answer.body) {
      const context = {
        model: own.id,
        signature: signatureFor(own.id),
        inputEstimate: Math.ceil(call.body.length / 3.5),
      }
      const ends = () => {
        quit.abort()
        over()
      }
      const events = eventsOf(own, answer, ended, wait, context, hidden)
      return new Response(shown(sound(own, events, hidden, idsIn(given)), ends), {
        headers: { "content-type": "text/event-stream" },
      })
    }
    const body = await textOf(answer.body, most.refusal, 10_000, stop).catch(() => "")
    quit.abort()
    // The key is out of it before it is cut, or half of one could stand at the cut.
    const words = /^\s*</.test(body) ? "" : providerMessage(parsedOf(body, hidden) ?? hidden(body))
    if (answer.status >= 400 && tries < 4 && learnt(words, quirks, own)) continue
    over()
    return refused(own, answer, words)
  }
}
/** What the tools that were used in a conversation are called by. */
const idsIn = (given: Json) =>
  new Set(
    list(given.messages).flatMap((one) =>
      list(isObject(one) ? one.content : undefined).flatMap((block) =>
        isObject(block) && block.type === "tool_use" ? [String(block.id)] : [],
      ),
    ),
  )

function request(
  own: Own,
  given: Json,
  effort: string,
  quirks: Quirks,
  signal: AbortSignal,
): Request {
  const model: ProviderModel = {
    ...own.model,
    ...(quirks.noEffort ? { reasoningEfforts: [] } : {}),
  }
  const efforts = model.reasoningEfforts ?? []
  const output = quirks.maxOutput ?? model.maxOutputTokens
  const headers = new Headers({ "content-type": "application/json", accept: "text/event-stream" })
  let url: string
  let body: Json
  if (own.api === "anthropic") {
    url = messagesUrl(own.baseUrl)
    headers.set("x-api-key", own.key)
    headers.set("anthropic-version", "2023-06-01")
    body = {
      ...passThroughBody(given, model.id),
      max_tokens: output ?? usualOutput,
      stream: true,
      ...(efforts.includes(effort) ? { output_config: { effort } } : {}),
    }
  } else {
    url = `${own.baseUrl}/chat/completions`
    headers.set("authorization", `Bearer ${own.key}`)
    const { max_tokens, ...chat } = toChatRequest(
      {
        ...given,
        stream: true,
        ...(output === undefined ? {} : { max_tokens: output }),
        ...(effort === "" ? {} : { output_config: { effort } }),
      },
      model,
      signatureFor(own.id),
    )
    if (quirks.noUsage) delete chat.stream_options
    body = {
      ...chat,
      ...(max_tokens === undefined
        ? {}
        : { [quirks.completion ? "max_completion_tokens" : "max_tokens"]: max_tokens }),
    }
  }
  return new Request(url, {
    method: "POST",
    redirect: "manual",
    signal,
    headers,
    body: JSON.stringify(body),
  })
}

/** Whether these words say what it doesn't take, and it can be asked again without. */
function learnt(words: string, quirks: Quirks, own: Own): boolean {
  const once = <K extends keyof Quirks>(name: K, value: NonNullable<Quirks[K]>) => {
    if (quirks[name] === value) return false
    quirks[name] = value
    return true
  }
  const number = (pattern: RegExp) => Number(pattern.exec(words)?.[1]?.replaceAll(/[,_]/g, ""))
  if (own.api === "openai-chat") {
    if (/max_completion_tokens/i.test(words) && !quirks.completion) return once("completion", true)
    if (/stream_options|include_usage/i.test(words)) return once("noUsage", true)
  }
  if (/reasoning[_ ]effort|output_config|\beffort\b/i.test(words)) return once("noEffort", true)
  if (/max_(completion_)?tokens/i.test(words) && !/context/i.test(words)) {
    const said = number(
      /(?:maximum|at most|less than or equal to|<=|limit(?: of| is)?|up to|>)\D{0,40}?(\d[\d,_]{2,8})/i,
    )
    if (said >= 256 && said < (quirks.maxOutput ?? own.model.maxOutputTokens ?? Infinity))
      return once("maxOutput", said)
  }
  // It is not asked again for this: whoever made the request makes a shorter one (turns.ts).
  const reads = number(/context (?:length|window|size)\D{0,40}?(\d[\d,_]{3,9})/i)
  if (reads >= 1000) quirks.context = reads
  return false
}

/** Why it didn't answer, for the person whose account it is: in its own words, as they can do something about it. */
function refused({ id, provider }: Own, answer: Response, words: string): Response {
  const { status } = answer
  // Not the provider's answer but the cloud's own, which did not let the request out (jobs/host.ts).
  if (answer.headers.has("x-throne-refused")) return refusal(words, 400)
  const said = words === "" ? "" : `: ${words}`
  const after = answer.headers.get("retry-after")
  if (status < 400)
    return refusal(
      `${provider} answered with a redirect, and your key goes nowhere but to the address that you gave. Set the address it has now in Settings › Models.`,
      421,
    )
  if (status === 401 || status === 403)
    return refusal(
      `${provider} did not take your key${said}. Set it anew in Settings › Models.`,
      401,
    )
  if (
    status === 402 ||
    /insufficient[_ ](quota|balance|funds|credit)|exceeded your current quota|billing/i.test(words)
  )
    return refusal(`Your account at ${provider} has nothing left to spend${said}.`, 402)
  if (turnedAway(status, words)) return refusal(`${provider} is busy${said}`, busyStatus, after)
  if (
    /\b(tools?|functions?|function calling)\b/i.test(words) &&
    /not? (be )?support|unsupported|does ?n.t support/i.test(words)
  )
    return refusal(
      `${id} can't use tools, and an agent does nothing without them. Choose another model for it${said}.`,
      400,
    )
  if (
    /\b(images?|vision|multimodal)\b/i.test(words) &&
    /not? (be )?support|unsupported|does ?n.t support/i.test(words)
  )
    return refusal(
      `${id} can't look at pictures, and there is one in this conversation. Choose another model for it${said}.`,
      400,
    )
  if (status === 404)
    return refusal(`${provider} has no model ${id.slice(provider.length + 1)}${said}`, 404)
  return refusal(`${provider} answered ${status}${said}`, status)
}

// ---- its answer ---------------------------------------------------------------------------------

/** The data of each of its events. It ends one that says nothing for too long, or never comes to an end. */
async function* dataOf(
  body: ReadableStream<Uint8Array>,
  wait: typeof waits,
  ended: AbortSignal,
): AsyncGenerator<string, void> {
  const from = body.getReader()
  const lines = new Lines(most.line)
  const until = Date.now() + wait.all
  let said = Date.now()
  let size = 0
  const data = (line: string) => (line.startsWith("data:") ? [line.slice(5).trim()] : [])
  try {
    for (;;) {
      const now = Date.now()
      // Some send a line that says nothing for as long as they think.
      if (now > until || now - said > wait.idle) throw new Error("its answer had no end")
      const { done, value } = await inTime(from.read(), wait.silent, ended)
      if (done) {
        yield* data(lines.rest())
        return
      }
      size += value.byteLength
      if (size > most.stream) throw new TooMuch()
      const all = lines.feed(value).flatMap(data)
      if (all.length > 0) said = now
      yield* all
    }
  } finally {
    void from.cancel().catch(() => undefined)
  }
}

/** Its answer as Anthropic's events, whichever it speaks, and also where it doesn't stream. */
export async function* eventsOf(
  own: Pick<Own, "api" | "provider">,
  answer: Response,
  ended: AbortSignal,
  wait: typeof waits,
  context: { model: string; signature: string; inputEstimate: number },
  hidden: (text: string) => string,
): AsyncGenerator<Json, void> {
  /** All that it says, in whatever part of an event: some of it is held until the end. */
  let size = 0
  const counted = (part: unknown) => {
    size += charsIn(part ?? "")
    if (size > most.answer) throw new TooMuch()
  }
  try {
    if (/\bjson\b/i.test(answer.headers.get("content-type") ?? "")) {
      const whole = parsedOf(await textOf(answer.body, most.line, wait.silent, ended), hidden)
      if (!isObject(whole)) throw new Error("its answer was not in the form that it should have")
      if (whole.error !== undefined && whole.error !== null) throw new Error(providerMessage(whole))
      yield* wholeAs(own.api === "anthropic" ? whole : fromChatResponse(whole, context))
      return
    }
    if (own.api === "anthropic") {
      for await (const data of dataOf(answer.body!, wait, ended)) {
        const event = parsedOf(data, hidden)
        if (!isObject(event)) continue
        counted(event.content_block ?? event.delta)
        yield event
      }
      return
    }
    const chat = new ChatStream(context, own.provider)
    const all = (events: ReadonlyArray<StreamEvent>) => events.map((one) => one.data)
    yield* all(chat.start())
    let done = false
    for await (const data of dataOf(answer.body!, wait, ended)) {
      if (data === "[DONE]") {
        done = true
        break
      }
      const event = parsedOf(data, hidden)
      if (isObject(event)) counted(event.choices)
      yield* all(chat.push(event))
      if (chat.failed !== undefined) return
    }
    yield* all(chat.end(done))
  } catch (error) {
    yield {
      type: "error",
      error: {
        // It is not asked for the same once more.
        type: error instanceof TooMuch ? "invalid_request_error" : "api_error",
        message: error instanceof Error ? error.message : String(error),
      },
    }
  }
}
/** A message that came whole, as the events it would have come in. */
function* wholeAs(message: Json): Generator<Json, void> {
  yield { type: "message_start", message: { usage: message.usage } }
  for (const [index, block] of list(message.content).entries()) {
    if (!isObject(block)) continue
    const { input, text, thinking, signature, ...start } = block
    yield {
      type: "content_block_start",
      index,
      content_block: { ...start, ...(block.type === "tool_use" ? { input: {} } : {}) },
    }
    const delta = (one: Json) => ({ type: "content_block_delta", index, delta: one })
    if (typeof text === "string") yield delta({ type: "text_delta", text })
    if (typeof thinking === "string") yield delta({ type: "thinking_delta", thinking })
    if (typeof signature === "string") yield delta({ type: "signature_delta", signature })
    if (block.type === "tool_use")
      yield delta({ type: "input_json_delta", partial_json: JSON.stringify(input ?? {}) })
    yield { type: "content_block_stop", index }
  }
  yield { type: "message_delta", delta: { stop_reason: message.stop_reason }, usage: message.usage }
  yield { type: "message_stop" }
}

/** Takes the key out of a text that comes in pieces: what may be its beginning waits for the next piece. */
class Without {
  private held = ""
  constructor(
    private readonly key: string,
    private readonly hidden: (text: string) => string,
  ) {}
  take(more: string): string {
    const text = this.hidden(this.held + more)
    let keep = Math.min(this.key.length - 1, text.length)
    while (keep > 0 && !this.key.startsWith(text.slice(-keep))) keep--
    this.held = text.slice(text.length - keep)
    return text.slice(0, text.length - keep)
  }
  rest(): string {
    const { held } = this
    this.held = ""
    return held
  }
}

const deltas: Readonly<Record<string, readonly [block: string, field: string]>> = {
  text_delta: ["text", "text"],
  thinking_delta: ["thinking", "thinking"],
  signature_delta: ["thinking", "signature"],
}
const counts = (given: unknown) =>
  Object.fromEntries(
    [
      "input_tokens",
      "output_tokens",
      "cache_read_input_tokens",
      "cache_creation_input_tokens",
    ].flatMap((name) => {
      const value = isObject(given) ? given[name] : undefined
      return typeof value === "number" && value >= 0 && value < 1e9
        ? [[name, Math.floor(value)]]
        : []
    }),
  )
const reasons = new Set([
  "end_turn",
  "max_tokens",
  "stop_sequence",
  "tool_use",
  "pause_turn",
  "refusal",
])

/**
 * The same events made anew: in their order, each with what it may have and nothing else, numbered from
 * nought, and none of them with the key in it. What a tool is given is handed on once it is whole: only
 * then is it known what it says.
 */
export async function* sound(
  own: Own,
  events: AsyncIterable<Json>,
  hidden: (text: string) => string,
  /** What tools were called by before: it is each of them once. */
  ids: Set<string>,
): AsyncGenerator<Json, void> {
  let begun = false
  let called = false
  /** What a tool was given is not JSON: it was cut off in it, or is none. */
  let torn = false
  /** What a tool was given is more than is taken apart here. */
  let tooMuch: Error | undefined
  let reason: string | undefined
  let usage: Record<string, number> = {}
  let next = 0
  type Open = {
    index: number
    type: string
    without: Without
    /** The kind of piece that is held back, and the field it is in. */
    last?: readonly [string, string]
    input: string[]
  }
  const open = new Map<unknown, Open>()
  const start = function* () {
    if (begun) return
    begun = true
    yield {
      type: "message_start",
      message: {
        id: `msg_${crypto.randomUUID().replaceAll("-", "")}`,
        type: "message",
        role: "assistant",
        model: own.id,
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 0, output_tokens: 0, ...usage },
      },
    }
  }
  const piece = function* (one: Open, [type, field]: readonly [string, string], text: string) {
    if (text !== "")
      yield { type: "content_block_delta", index: one.index, delta: { type, [field]: text } }
  }
  const says = function* (one: Open, kind: readonly [string, string], text: string) {
    // What was held back is of the kind that it came in.
    if (one.last && one.last[0] !== kind[0]) yield* piece(one, one.last, one.without.rest())
    one.last = kind
    yield* piece(one, kind, one.without.take(text))
  }
  const stop = function* (at: unknown) {
    const one = open.get(at)
    if (!one) return
    open.delete(at)
    if (one.last) yield* piece(one, one.last, one.without.rest())
    // One that is given nothing is given it as an empty text.
    const given = one.input.join("")
    if (one.type === "tool_use" && given.trim() !== "") {
      let input: unknown
      try {
        input = parsedOf(given, hidden)
      } catch (error) {
        tooMuch = error as Error
      }
      if (isObject(input))
        yield* piece(one, ["input_json_delta", "partial_json"], JSON.stringify(input))
      else torn = true
    }
    yield { type: "content_block_stop", index: one.index }
  }
  const failed = (type: string, message: string) => ({ type: "error", error: { type, message } })
  for await (const event of events) {
    switch (event.type) {
      case "message_start":
        usage = counts(isObject(event.message) ? event.message.usage : undefined)
        yield* start()
        break
      case "content_block_start": {
        const block = isObject(event.content_block) ? event.content_block : {}
        const { type } = block
        if (next >= most.blocks || open.has(event.index)) break
        let made: Json
        if (type === "text") made = { type, text: "" }
        else if (type === "thinking") made = { type, thinking: "", signature: "" }
        else if (type === "redacted_thinking" && typeof block.data === "string")
          made = { type, data: block.data }
        else if (
          type === "tool_use" &&
          typeof block.name === "string" &&
          /^[\w.-]{1,128}$/.test(block.name)
        ) {
          let id = typeof block.id === "string" && /^[\w-]{1,128}$/.test(block.id) ? block.id : ""
          // Two calls of one id would be one, and neither of them told from the other.
          if (id === "" || ids.has(id)) id = `toolu_${crypto.randomUUID().replaceAll("-", "")}`
          ids.add(id)
          called = true
          made = { type, id, name: block.name, input: {} }
        } else break
        yield* start()
        const one: Open = {
          index: next++,
          type: made.type as string,
          without: new Without(own.key, hidden),
          input: [],
        }
        open.set(event.index, one)
        yield { type: "content_block_start", index: one.index, content_block: made }
        // Some say its beginning here.
        for (const [kind, [of, field]] of Object.entries(deltas))
          if (of === type && typeof block[field] === "string")
            yield* says(one, [kind, field], block[field])
        break
      }
      case "content_block_delta": {
        const one = open.get(event.index)
        const delta = isObject(event.delta) ? event.delta : {}
        const kind = String(delta.type)
        if (one?.type === "tool_use") {
          if (kind === "input_json_delta" && typeof delta.partial_json === "string")
            one.input.push(delta.partial_json)
          break
        }
        const [block, field] = deltas[kind] ?? []
        if (one && field !== undefined && block === one.type && typeof delta[field] === "string")
          yield* says(one, [kind, field], delta[field])
        break
      }
      case "content_block_stop":
        yield* stop(event.index)
        break
      case "message_delta":
        if (isObject(event.delta) && typeof event.delta.stop_reason === "string")
          reason = reasons.has(event.delta.stop_reason) ? event.delta.stop_reason : "end_turn"
        usage = { ...usage, ...counts(event.usage) }
        break
      case "error": {
        const error = isObject(event.error) ? event.error : {}
        yield failed(
          String(error.type ?? "api_error").slice(0, 100),
          `${own.provider}: ${providerMessage({ error }) || "it broke off"}`,
        )
        return
      }
      case "message_stop":
        reason ??= "end_turn"
        break
      default:
        continue
    }
    if (event.type === "message_stop") break
  }
  // Without a word of its end it was cut off, and is no answer.
  if (reason === undefined) {
    yield failed("api_error", `${own.provider}'s answer ended before it was whole`)
    return
  }
  yield* start()
  for (const at of open.keys()) yield* stop(at)
  // What it calls is what it did, whatever it says of it.
  if (called && reason !== "max_tokens") reason = "tool_use"
  else if (!called && reason === "tool_use") reason = "end_turn"
  if (tooMuch) {
    yield failed("invalid_request_error", `${own.provider}: ${tooMuch.message}`)
    return
  }
  if (torn && reason === "tool_use") {
    yield failed("api_error", `${own.provider}: what it gave a tool was not whole`)
    return
  }
  yield { type: "message_delta", delta: { stop_reason: reason, stop_sequence: null }, usage }
  yield { type: "message_stop" }
}

export function shown(
  from: AsyncGenerator<Json, void>,
  ends: () => void,
): ReadableStream<Uint8Array> {
  const bytes = new TextEncoder()
  return new ReadableStream<Uint8Array>({
    async pull(into) {
      const { done, value } = await from.next()
      if (!done) return into.enqueue(bytes.encode(`data: ${JSON.stringify(value)}\n\n`))
      ends()
      into.close()
    },
    cancel() {
      // What it waits for is ended by this, and only then can it end itself.
      ends()
      void from.return().catch(() => undefined)
    },
  })
}
