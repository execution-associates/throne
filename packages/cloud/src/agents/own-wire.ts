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
import { busyStatus, turnedAway } from "./model.ts"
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
}

/** How long it may take to begin, to say nothing in the middle, and in all. */
export const waits = { first: 120_000, silent: 120_000, all: 30 * 60_000 }
/** The most of an answer, of one line of it, and of what is read of a refusal. */
const most = { answer: 24_000_000, line: 4_000_000, refusal: 64_000, blocks: 200 }
/** What is asked for where nobody knows how much a model writes: Anthropic's wire has to be told. */
const usualOutput = 8192

const refusal = (error: string, status: number, after?: string | null) =>
  Response.json({ error }, { status, headers: after ? { "retry-after": after } : {} })

/** The bytes of a body, as many as may be; undefined where there are more. */
async function capped(
  body: ReadableStream<Uint8Array> | null,
  cap: number,
): Promise<string | undefined> {
  if (!body) return ""
  const from = body.getReader()
  const text = new TextDecoder()
  let out = ""
  let size = 0
  for (;;) {
    const { done, value } = await from.read()
    if (done) return out + text.decode()
    size += value.byteLength
    if (size > cap) {
      void from.cancel().catch(() => undefined)
      return undefined
    }
    out += text.decode(value, { stream: true })
  }
}

/** Asks it, and answers its events as they come, or `{error}` with why there are none. */
export async function askOwn(own: Own, call: { effort: string; body: string }, asking: Asking) {
  const { quirks, stop, waits: wait = waits } = asking
  const given = JSON.parse(call.body) as Json
  const hidden = (text: string) => text.replaceAll(own.key, "[key]")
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
      return stop.aborted
        ? refusal("it was stopped", 499)
        : refusal(`${own.provider} could not be reached, or did not answer in time`, 502)
    }
    if (answer.ok && answer.body) {
      const events = shown(own, eventsOf(own, answer, quit, wait, given), hidden)
      return new Response(events, { headers: { "content-type": "text/event-stream" } })
    }
    const body = await inTime(capped(answer.body, most.refusal), 10_000).catch(() => undefined)
    quit.abort()
    const words = hidden(providerMessage(/^\s*</.test(body ?? "") ? "" : (body ?? "")))
    if (answer.status >= 400 && tries < 4 && learnt(words, quirks, own)) continue
    return refused(own, answer, words)
  }
}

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
): AsyncGenerator<string, void> {
  const from = body.getReader()
  const text = new TextDecoder()
  const until = Date.now() + wait.all
  let left = ""
  let size = 0
  try {
    for (;;) {
      if (Date.now() > until) throw new Error("its answer had no end")
      const { done, value } = await inTime(from.read(), wait.silent)
      size += value?.byteLength ?? 0
      if (size > most.answer) throw new Error("its answer was too big")
      const lines = (left + (done ? text.decode() : text.decode(value, { stream: true }))).split(
        "\n",
      )
      left = done ? "" : lines.pop()!
      if (left.length > most.line) throw new Error("its answer was too big")
      for (const line of lines) if (line.startsWith("data:")) yield line.slice(5).trim()
      if (done) return
    }
  } finally {
    void from.cancel().catch(() => undefined)
  }
}
const parsed = (text: string): unknown => {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

/** Its answer as Anthropic's events, whichever it speaks, and also where it doesn't stream. */
async function* eventsOf(
  own: Own,
  answer: Response,
  quit: AbortController,
  wait: typeof waits,
  given: Json,
): AsyncGenerator<Json, void> {
  const context = {
    model: own.id,
    signature: signatureFor(own.id),
    inputEstimate: Math.ceil(JSON.stringify(given.messages ?? "").length / 3.5),
  }
  try {
    if (/\bjson\b/i.test(answer.headers.get("content-type") ?? "")) {
      const body = await inTime(capped(answer.body, most.line), wait.silent)
      const whole = body === undefined ? undefined : parsed(body)
      if (!isObject(whole)) throw new Error("its answer was not in the form that it should have")
      if (whole.error !== undefined && whole.error !== null) throw new Error(providerMessage(whole))
      yield* wholeAs(own.api === "anthropic" ? whole : fromChatResponse(whole, context))
      return
    }
    if (own.api === "anthropic") {
      for await (const data of dataOf(answer.body!, wait)) {
        const event = parsed(data)
        if (isObject(event)) yield event
      }
      return
    }
    const chat = new ChatStream(context, own.provider)
    const all = (events: ReadonlyArray<StreamEvent>) => events.map((one) => one.data)
    yield* all(chat.start())
    let done = false
    for await (const data of dataOf(answer.body!, wait)) {
      if (data === "[DONE]") {
        done = true
        break
      }
      yield* all(chat.push(parsed(data)))
      if (chat.failed !== undefined) return
    }
    yield* all(chat.end(done))
  } catch (error) {
    yield {
      type: "error",
      error: { type: "api_error", message: error instanceof Error ? error.message : String(error) },
    }
  } finally {
    quit.abort()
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
  input_json_delta: ["tool_use", "partial_json"],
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
      return typeof value === "number" && value >= 0 && value < 1e10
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
 * nought, and none of them with the key in it.
 */
export async function* sound(
  own: Own,
  events: AsyncIterable<Json>,
  hidden: (text: string) => string,
): AsyncGenerator<Json, void> {
  let begun = false
  let reason: string | undefined
  let usage: Record<string, number> = {}
  let next = 0
  const ids = new Set<string>()
  type Open = { index: number; type: string; without: Without; last?: readonly [string, string] }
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
  const stop = function* (at: unknown) {
    const one = open.get(at)
    if (!one) return
    open.delete(at)
    const rest = one.without.rest()
    if (rest !== "" && one.last)
      yield {
        type: "content_block_delta",
        index: one.index,
        delta: { type: one.last[0], [one.last[1]]: rest },
      }
    yield { type: "content_block_stop", index: one.index }
  }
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
          made = { type, data: hidden(block.data) }
        else if (
          type === "tool_use" &&
          typeof block.name === "string" &&
          /^[\w.-]{1,128}$/.test(hidden(block.name))
        ) {
          let id =
            typeof block.id === "string" && /^[\w-]{1,128}$/.test(hidden(block.id)) ? block.id : ""
          // Two calls of one id would be one, and neither of them told from the other.
          if (id === "" || ids.has(id)) id = `toolu_${crypto.randomUUID().replaceAll("-", "")}`
          ids.add(id)
          made = { type, id, name: block.name, input: {} }
        } else break
        yield* start()
        const index = next++
        open.set(event.index, {
          index,
          type: made.type as string,
          without: new Without(own.key, hidden),
        })
        yield { type: "content_block_start", index, content_block: made }
        // Some say its beginning here.
        const first =
          type === "text" ? block.text : type === "thinking" ? block.thinking : undefined
        if (typeof first === "string" && first !== "")
          yield {
            type: "content_block_delta",
            index,
            delta:
              type === "text"
                ? { type: "text_delta", text: hidden(first) }
                : { type: "thinking_delta", thinking: hidden(first) },
          }
        break
      }
      case "content_block_delta": {
        const one = open.get(event.index)
        const delta = isObject(event.delta) ? event.delta : {}
        const [block, field] = deltas[String(delta.type)] ?? []
        if (!one || field === undefined || block !== one.type || typeof delta[field] !== "string")
          break
        const text = one.without.take(delta[field])
        one.last = [String(delta.type), field]
        if (text !== "")
          yield {
            type: "content_block_delta",
            index: one.index,
            delta: { type: delta.type, [field]: text },
          }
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
        yield {
          type: "error",
          error: {
            type: hidden(String(error.type ?? "api_error")).slice(0, 100),
            message: `${own.provider}: ${hidden(providerMessage({ error })) || "it broke off"}`,
          },
        }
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
    yield {
      type: "error",
      error: { type: "api_error", message: `${own.provider}'s answer ended before it was whole` },
    }
    return
  }
  yield* start()
  for (const at of open.keys()) yield* stop(at)
  // What it calls is what it did, whatever it says of it.
  if (ids.size > 0 && reason !== "max_tokens") reason = "tool_use"
  else if (ids.size === 0 && reason === "tool_use") reason = "end_turn"
  yield { type: "message_delta", delta: { stop_reason: reason, stop_sequence: null }, usage }
  yield { type: "message_stop" }
}

function shown(
  own: Own,
  events: AsyncIterable<Json>,
  hidden: (text: string) => string,
): ReadableStream<Uint8Array> {
  const from = sound(own, events, hidden)
  const bytes = new TextEncoder()
  return new ReadableStream<Uint8Array>({
    async pull(into) {
      const { done, value } = await from.next()
      if (done) into.close()
      else into.enqueue(bytes.encode(`data: ${JSON.stringify(value)}\n\n`))
    },
    async cancel() {
      await from.return()
    },
  })
}
