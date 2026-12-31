// The one way to a model that comes with Throne; one of the person's own is asked by the machine (own.ts). It runs in the machine's guard, not in the machine: the provider's key stays
// out of an account's isolate, and what a call used is counted beside the books it is kept in
// (ledger.ts), also when whoever asked stops listening. Nothing else would outlive that.
// Which models there are, where they are and what they cost is the deployment's to say (`ModelEnv`).
//
// The guard counts and hands on Messages events. A binding speaks chat completions, translated
// by the same wire as a person's own model.
import { signatureFor, type Json } from "../../../server/src/llm/anthropic.ts"
import { toChatRequest, reasoningEffort } from "../../../server/src/llm/openai.ts"
import { eventsOf, shown, waits as chatWaits } from "./own-wire.ts"
import type { Ledger } from "./ledger.ts"
import { inTime, Late } from "./time.ts"
import { SseReader } from "./sse.ts"

/** One line across machines. It sees no prompt, price or answer. */
export interface ModelQueue {
  wait(ticket: { id: string; machine: string; foreground: boolean }): Promise<boolean>
  cancel(id: string): Promise<void>
  busy(afterMs: number): Promise<void>
}

export interface ModelEnv {
  readonly MODEL_QUEUE?: { getByName(name: string): ModelQueue }
  readonly MODEL_GATEWAY?: string
  /** A keyless, streaming chat model. Only the guard receives this binding. */
  readonly AI?: {
    run(
      id: string,
      body: Json,
      options: {
        returnRawResponse: true
        signal: AbortSignal
        gateway?: { id: string; skipCache: true; collectLog: false }
      },
    ): Promise<Response>
  }
  /** The Messages base address, without `/v1/messages`. Takes precedence over AI. */
  readonly MODEL_URL?: string
  readonly MODEL_KEY?: string
  /** The models as JSON: a list of `ModelSpec`, the first the default. */
  readonly MODELS?: string
  /**
   * Which of the models judge what rules ask in words (decisions.ts), with commas between: the first,
   * and the next where one is busy or gone. None: rules ask nothing in words.
   */
  readonly DECIDES?: string
  /** Who counts what is spent and may refuse it. None: no model is asked but on a person's own account (own.ts). */
  readonly METER?: Meter
}

interface ModelSpec {
  readonly id: string
  readonly name?: string
  readonly aliases?: readonly string[]
  /** Private model identifier on the binding. */
  readonly binding?: string
  /** How many tokens it reads at most, and writes in one answer. */
  readonly context: number
  readonly max_tokens: number
  /** The `output_config.effort` it takes; none: it is never sent one. */
  readonly efforts?: ReadonlyArray<string>
  /** Sent with each of its requests as it is, such as how it thinks. */
  readonly request?: Readonly<Record<string, unknown>>
  /** Dollars for a million tokens. */
  readonly price?: Tokens
}

export interface Tokens {
  readonly input: number
  readonly output: number
  readonly cache_read: number
  readonly cache_write: number
}

/**
 * What is asked of a meter before a call, and told after. `id` names the call: told again, it is
 * still one, and the larger of the two is what it used.
 */
export interface Asked {
  readonly id: string
  readonly machine: string
  readonly agent: string
  readonly model: string
  /** About how many tokens it sends. */
  readonly about: number
  /** Understands a refused hold with a remaining balance. Only the retry is shortened. */
  readonly shortens?: true
  readonly shortened?: true
  /** How many it may write in answer. */
  readonly max_tokens: number
  /** The most it can cost in dollars, to put aside before it is made; null where it has no price. */
  readonly most: number | null
}
export interface Spent extends Asked {
  readonly tokens: Tokens
  /** By the model's price; null where it has none. */
  readonly usd: number | null
  /** The answer was cut off, so its tokens are what was seen of it, and in part a guess. */
  readonly cut: boolean
}
export interface Meter {
  /**
   * Why this call may not be made, in words for the person; null when it may. As `closed` it is said of
   * the whole machine, such as one that is switched off: then no account of the person's own helps either.
   */
  may(asked: Asked): Promise<
    | string
    | { readonly closed: string }
    // No hold. Dollars available after outstanding holds, and what to say if even a short answer won't fit.
    | { readonly left: number; readonly reason: string }
    | null
  >
  spent(spent: Spent): Promise<void>
}

/** A model as the machine is told of it. */
export type ModelView = Pick<ModelSpec, "id" | "context" | "efforts" | "aliases" | "name"> & {
  /** Which account of the person's own it is on (own.ts); none: it comes with Throne. */
  readonly account?: string
  /** Whose thoughts it can read: those of this name at this address alone. */
  readonly wrote?: string
}
/** A script may use the effort scale of another harness. Save the level this model actually takes. */
export function effortFor(model: ModelView | undefined, effort: string): string | undefined {
  if (!effort || model?.efforts?.includes(effort)) return effort
  if (model && !model.account && /^(minimal|low|medium|high|xhigh|max)$/.test(effort))
    return reasoningEffort(
      { thinking: { type: "adaptive" }, output_config: { effort } },
      { id: model.id, reasoningEfforts: model.efforts },
    )
  return undefined
}

export interface ModelCall {
  readonly foreground?: boolean
  readonly id: string
  readonly agent: string
  readonly model: string
  readonly effort: string
  /** `system`, `messages` and `tools`, as JSON. */
  readonly body: string
}

const specs = (env: ModelEnv): ReadonlyArray<ModelSpec> =>
  env.MODELS
    ? (JSON.parse(env.MODELS) as ModelSpec[]).filter(
        (spec) => env.MODEL_URL || (env.AI && spec.binding),
      )
    : []

export function modelsOf(env: ModelEnv) {
  const models = specs(env).map(({ id, context, efforts, aliases, name }): ModelView => ({
    id,
    context,
    ...(efforts ? { efforts } : {}),
    ...(aliases ? { aliases } : {}),
    ...(name ? { name } : {}),
  }))
  const decides = new Set<string>()
  for (const candidate of (env.DECIDES ?? "").split(",")) {
    const id = candidate.trim()
    const model =
      models.find((one) => one.id === id) ?? models.find((one) => one.aliases?.includes(id))
    if (model) decides.add(model.id)
  }
  return { models, decides: [...decides] }
}

export const usdOf = (tokens: Tokens, price: Tokens | undefined): number | null =>
  price === undefined
    ? null
    : (Object.keys(price) as Array<keyof Tokens>).reduce(
        (sum, kind) => sum + (tokens[kind] * price[kind]) / 1e6,
        0,
      )
export const priceOf = (env: ModelEnv, model: string) =>
  specs(env).find((one) => one.id === model)?.price

const refusal = (error: string, status: number, after?: string | null) =>
  Response.json({ error }, { status, headers: after ? { "retry-after": after } : {} })

/** A provider that takes no more now says so in one of several ways: all of them are one status here. */
export const busyStatus = 429
const saysBusy =
  /concurren\w* (request )?limit|too many (concurrent |simultaneous )?requests|rate.?limit|overloaded|at capacity/i
export const turnedAway = (status: number, words: string): boolean =>
  status === 429 || status === 503 || status === 529 || saysBusy.test(words)

/** The whole machine may ask nothing: nothing stands in, and there is no way on. */
export const closedStatus = 423

/** How providers say that a request is longer than the model reads. */
export const saysTooLong =
  /too long|too many (input )?tokens|context (window|length)|maximum context/i

/**
 * Why there is no answer, in Throne's words alone: a provider's own may name it, and are about an account
 * that is the deployment's and not the person's. Whoever asked acts on these (turns.ts): they say what is
 * busy and what is too long so that it is known.
 */
const inOurWords = (status: number, words: string): { error: string; status: number } =>
  turnedAway(status, words)
    ? { error: "the models are busy", status: busyStatus }
    : // It is the deployment's account that has nothing left, and no matter of the person's.
      status === 402
      ? { error: "The model could not answer.", status: 502 }
      : status === 401 || status === 403
        ? { error: "the model provider did not let Throne in", status: 403 }
        : saysTooLong.test(words)
          ? { error: "This is too long for the model.", status: 400 }
          : status === 400 && /content[ _-]?filter|safety|refus/i.test(words)
            ? { error: "The model refused to answer this.", status: 400 }
            : status >= 500 || status < 400
              ? { error: "The model could not answer.", status: status < 400 ? 502 : status }
              : {
                  error:
                    "The model did not take this. Write to it again, or begin with a new agent.",
                  status,
                }

const tokenKinds = [
  "input_tokens",
  "output_tokens",
  "cache_read_input_tokens",
  "cache_creation_input_tokens",
]
const usageIn = (given: unknown) =>
  Object.fromEntries(
    Object.entries(numbers(given as Record<string, unknown> | undefined)).filter(([name]) =>
      tokenKinds.includes(name),
    ),
  )
const blockFields = "type text thinking signature data id name input partial_json".split(" ")
const picked = (given: object | undefined, fields: ReadonlyArray<string>) =>
  Object.fromEntries(Object.entries(given ?? {}).filter(([name]) => fields.includes(name)))

const stops = ["end_turn", "max_tokens", "stop_sequence", "tool_use", "pause_turn", "refusal"]
/** What a tool's call is known by: it is told to nobody what the provider calls it. */
const callId = (call: string, index: unknown) =>
  `toolu_${call.replaceAll("-", "")}_${Number(index) || 0}`

/** An event as it is handed on: what the wire has for it, and nothing that a provider adds of its own. */
function handedOn(raw: unknown, model: string, call: string): object | undefined {
  const one = raw as {
    type?: string
    index?: number
    content_block?: object
    delta?: Record<string, unknown>
    usage?: unknown
    message?: { usage?: unknown }
    error?: { type?: unknown; message?: unknown }
  } | null
  switch (one?.type) {
    case "message_start":
      return {
        type: one.type,
        message: {
          id: `msg_${call.replaceAll("-", "")}`,
          type: "message",
          role: "assistant",
          model,
          content: [],
          stop_reason: null,
          stop_sequence: null,
          usage: usageIn(one.message?.usage),
        },
      }
    case "content_block_start": {
      const block = picked(one.content_block, blockFields)
      return {
        type: one.type,
        index: one.index,
        content_block:
          block.type === "tool_use" ? { ...block, id: callId(call, one.index) } : block,
      }
    }
    case "content_block_delta":
      return { type: one.type, index: one.index, delta: picked(one.delta, blockFields) }
    case "content_block_stop":
      return { type: one.type, index: one.index }
    case "message_delta":
      return {
        type: one.type,
        delta: {
          stop_reason:
            one.delta?.stop_reason == null
              ? null
              : (stops.find((had) => had === one.delta!.stop_reason) ?? "end_turn"),
          stop_sequence: null,
        },
        usage: usageIn(one.usage),
      }
    case "message_stop":
      return { type: one.type }
    case "error": {
      const { error, status } = inOurWords(500, `${one.error?.type} ${one.error?.message}`)
      return {
        type: one.type,
        error: { type: status === busyStatus ? "overloaded_error" : "api_error", message: error },
      }
    }
  }
  return undefined
}

/** How long a provider may take to begin its answer, and to say nothing in the middle of one. */
export const waits = { first: 60_000, silent: 90_000 }
/** How often what an answer has used is put down as it comes. */
const seenMs = 5000

/** What a machine's guard has for a call: its books, the network, and what ends the call. */
export interface Calling {
  readonly machine: string
  readonly ledger: Pick<Ledger, "may" | "spent" | "seen">
  readonly net: { fetch(request: Request): Promise<Response> }
  /** Ends it, whether or not it has begun to answer. */
  readonly stop: AbortController
  /** It is over, and what it used is on the books. */
  readonly over: () => void
  readonly waiting?: (queued: boolean) => void
  /** A refused attempt releases its hold. The next has its own id in the ledger. */
  readonly attempt?: (id: string) => void
  readonly waits?: typeof waits
}

async function askBinding(
  env: ModelEnv,
  spec: ModelSpec,
  call: ModelCall,
  asked: Asked,
  signal: AbortSignal,
  wait: typeof waits,
) {
  const signature = signatureFor(spec.id)
  const given = JSON.parse(call.body) as Json
  const { messages, tools, tool_choice, parallel_tool_calls, stream_options } = toChatRequest(
    { ...given, stream: true },
    { id: spec.id, reasoning: true },
    signature,
  )
  const effort = effortFor(spec, call.effort) || undefined
  const body: Json = {
    ...spec.request,
    messages,
    tools,
    tool_choice,
    parallel_tool_calls,
    stream_options,
    reasoning_effort: effort,
    stream: true,
    max_tokens: asked.max_tokens,
  }
  // A second spelling must not raise the held cap, or a model field redirect the request.
  delete body.max_completion_tokens
  delete body.model
  const quit = new AbortController()
  const ended = AbortSignal.any([signal, quit.signal])
  const gateway = env.MODEL_GATEWAY?.trim()
  const answer = await env.AI!.run(spec.binding!, body, {
    returnRawResponse: true,
    signal: ended,
    ...(gateway ? { gateway: { id: gateway, skipCache: true, collectLog: false } } : {}),
  })
  if (signal.aborted) {
    void answer.body?.cancel().catch(() => undefined)
    throw new Error("it was stopped")
  }
  if (!answer.ok || !answer.body) return answer
  const events = eventsOf(
    { api: "openai-chat", provider: "model" },
    answer,
    ended,
    { ...chatWaits, ...wait },
    { model: spec.id, signature, inputEstimate: asked.about },
    (text) => text,
  )
  return new Response(
    shown(events, () => quit.abort()),
    { headers: { "content-type": "text/event-stream" } },
  )
}

/** Asks a model, and answers its events as they come, or `{error}` with why there are none. */
export async function askModel(
  env: ModelEnv,
  call: ModelCall,
  calling: Calling,
): Promise<Response> {
  const spec = specs(env).find((one) => one.id === call.model)
  if (!spec) {
    calling.over()
    return refusal(`there is no model ${call.model} here`, 404)
  }
  const deadline = Date.now() + 120_000
  const { signal } = calling.stop
  let current = call
  for (;;) {
    // No hold while waiting, including after a refusal. The original id still stops every attempt.
    if (env.MODEL_QUEUE) {
      const granted = await waitForModel(env.MODEL_QUEUE, current, calling, deadline)
      if (!granted || signal.aborted) {
        calling.over()
        return signal.aborted
          ? refusal("it was stopped", 499)
          : refusal(
              "The included model is still busy. Your conversation is saved. Send another message to continue.",
              408,
            )
      }
    }
    const result = await attempt(env, current, calling, spec)
    if (result instanceof Response) return result
    current = { ...call, id: crypto.randomUUID() }
    calling.attempt?.(current.id)
  }
}

async function waitForModel(
  namespace: NonNullable<ModelEnv["MODEL_QUEUE"]>,
  call: ModelCall,
  calling: Calling,
  deadline: number,
) {
  const { signal } = calling.stop
  const remaining = deadline - Date.now()
  if (signal.aborted || remaining <= 0) return false
  let queue: ModelQueue | undefined
  let shown = false
  const timer = setTimeout(() => {
    shown = true
    calling.waiting?.(true)
  }, 250)
  try {
    queue = namespace.getByName("included")
    return await inTime(
      queue.wait({ id: call.id, machine: calling.machine, foreground: call.foreground === true }),
      remaining,
      signal,
    )
  } catch {
    // Use the original stub for ordered delivery unless the connection has already failed.
    if (queue) {
      const withdraw = async (line: ModelQueue) => line.cancel(call.id)
      void withdraw(queue)
        .catch(() => withdraw(namespace.getByName("included")))
        .catch(() => undefined)
    }
    return false
  } finally {
    clearTimeout(timer)
    if (shown) calling.waiting?.(false)
  }
}

function retryDelay(header: string | null) {
  if (!header) return 3_000
  const delay = /^\d+(?:\.\d+)?$/.test(header)
    ? Number(header) * 1000
    : Date.parse(header) - Date.now()
  return Number.isFinite(delay) ? Math.max(1_000, delay) : 3_000
}

async function attempt(
  env: ModelEnv,
  call: ModelCall,
  calling: Calling,
  spec: ModelSpec,
): Promise<Response | "retry"> {
  const { machine, ledger, net, stop, waits: wait = waits } = calling
  const base = env.MODEL_URL
  const { price } = spec
  // No text is more tokens than it has bytes, and none costs more than one written to the cache.
  const bytes = new TextEncoder().encode(call.body).byteLength
  const about = Math.ceil(call.body.length / 4)
  // The meter also estimates bytes from `about`, rounded up to a multiple of four.
  const input = price ? Math.max(bytes, about * 4) * Math.max(price.input, price.cache_write) : 0
  let asked: Asked = {
    id: call.id,
    machine,
    agent: call.agent,
    model: call.model,
    about,
    shortens: true,
    max_tokens: spec.max_tokens,
    most: price ? (input + spec.max_tokens * price.output) / 1e6 : null,
  }
  const count = new Count()
  let ended: Promise<void> | undefined
  const end = (tokens: () => Tokens, cut: boolean) =>
    (ended ??= ledger.spent(call.id, tokens(), cut).finally(calling.over))
  const nothing = () => new Count().tokens()

  let no = await ledger.may(asked)
  if (
    no &&
    typeof no === "object" &&
    "left" in no &&
    price &&
    price.output > 0 &&
    !stop.signal.aborted
  ) {
    // A balance is only a hint. Another call can spend it first. Only a new hold permits the request.
    const limit = Math.floor((no.left * 1e6 - input) / price.output)
    if (Number.isSafeInteger(limit) && limit >= 256 && limit < spec.max_tokens) {
      asked = {
        ...asked,
        shortened: true,
        max_tokens: limit,
        most: (input + limit * price.output) / 1e6,
      }
      no = await ledger.may(asked)
    }
  }
  if (no !== null) {
    calling.over()
    if (typeof no !== "string" && "closed" in no) return refusal(no.closed, closedStatus)
    const error = typeof no === "string" ? no : no.reason
    // A legacy meter only has words. An outage or a request that is too large is not exhaustion.
    const exhausted = typeof no === "string" ? /\bused up\b/i.test(no) : no.left <= 0
    return Response.json({ error, exhausted }, { status: 402 })
  }
  if (stop.signal.aborted) {
    await end(nothing, false)
    return refusal("it was stopped", 499)
  }
  let answer: Response
  try {
    // The guard sets the held cap last. Even a body with its own max_tokens cannot override it.
    if (!base) {
      answer = await inTime(
        askBinding(env, spec, call, asked, stop.signal, wait),
        wait.first,
        stop.signal,
      )
    } else {
      const body = JSON.stringify({
        ...JSON.parse(call.body),
        ...spec.request,
        ...(call.effort && spec.efforts?.includes(call.effort)
          ? { output_config: { effort: call.effort } }
          : {}),
        model: spec.id,
        max_tokens: asked.max_tokens,
        stream: true,
      })
      answer = await inTime(
        net.fetch(
          new Request(`${base.replace(/\/$/, "")}/v1/messages`, {
            method: "POST",
            signal: stop.signal,
            headers: {
              "content-type": "application/json",
              "anthropic-version": "2023-06-01",
              "x-api-key": env.MODEL_KEY ?? "",
            },
            body,
          }),
        ),
        wait.first,
        stop.signal,
      )
    }
  } catch (error) {
    // It has it, and may have worked on it: what was sent is counted.
    const late = error instanceof Late || stop.signal.aborted
    stop.abort()
    await end(late ? () => count.tokens(asked.about) : nothing, late)
    return refusal(
      late ? "the model did not answer in time" : "the model could not be reached",
      502,
    )
  }
  if (env.MODEL_QUEUE && answer.status === 429) {
    void answer.body?.cancel().catch(() => undefined)
    const after = retryDelay(answer.headers.get("retry-after"))
    // Tell everybody to wait, and settle the refusal for zero before rejoining the line.
    const pause = async () => env.MODEL_QUEUE!.getByName("included").busy(after)
    const [paused] = await Promise.all([
      inTime(pause(), 5000, stop.signal).then(
        () => true,
        () => false,
      ),
      ledger.spent(call.id, nothing(), false),
    ])
    if (paused) return "retry"
    calling.over()
    return stop.signal.aborted
      ? refusal("it was stopped", 499)
      : refusal("The included model is busy. Send another message to continue.", 408)
  }
  if (!answer.ok || !answer.body) {
    const said = (await inTime(answer.json(), 10_000).catch(() => undefined)) as
      | { error?: { message?: unknown } }
      | undefined
    // A call that a provider refuses costs nothing.
    await end(nothing, false)
    const words = typeof said?.error?.message === "string" ? said.error.message.slice(0, 5000) : ""
    const { error, status } = inOurWords(answer.status, words)
    if (status !== busyStatus) console.error("a model's provider refused a call:", answer.status)
    return refusal(error, status, answer.headers.get("retry-after"))
  }
  const from = answer.body.getReader()
  const cut = () => end(() => count.tokens(asked.about), true)
  const quit = () => void Promise.all([cut(), from.cancel().catch(() => undefined)])
  stop.signal.addEventListener("abort", quit)
  if (stop.signal.aborted) quit()
  let put = 0
  const bytesOf = new TextEncoder()
  return new Response(
    new ReadableStream<Uint8Array>({
      async pull(into) {
        try {
          // Until there is something to hand on: a stream that was given nothing is not asked again.
          for (let given = false; !given;) {
            const { done, value } = await inTime(from.read(), wait.silent, stop.signal)
            if (done) {
              await (count.whole ? end(() => count.tokens(), false) : cut())
              into.close()
              return
            }
            for (const event of count.feed(value)) {
              const one = handedOn(event, spec.id, call.id)
              if (!one) continue
              into.enqueue(bytesOf.encode(`data: ${JSON.stringify(one)}\n\n`))
              given = true
            }
            // Whoever reads may stop at the last event, and never ask for the end.
            if (count.whole) await end(() => count.tokens(), false)
            else if (count.begun && Date.now() - put > seenMs) {
              put = Date.now()
              ledger.seen(call.id, count.tokens(asked.about))
            }
          }
        } catch (error) {
          quit()
          await ended
          throw error
        }
      },
      async cancel() {
        quit()
        await ended
      },
    }),
    {
      headers: {
        "content-type": "text/event-stream",
        ...(asked.shortened ? { "x-throne-shortened": "1" } : {}),
      },
    },
  )
}

/** What an answer has used, from its events as they pass. */
class Count {
  private readonly events = new SseReader()
  private said: Partial<Record<string, number>> | undefined
  /** Whether the last word on what it used was said: some providers begin with next to nothing. */
  private final = false
  private written = 0
  whole = false
  /** It was turned away before it had begun, though by an answer: nothing was used. */
  private refused = false
  /** The provider has said what it was sent. */
  get begun(): boolean {
    return this.said !== undefined
  }

  /** The events that these bytes complete, counted. */
  feed(bytes: Uint8Array): unknown[] {
    const events = this.events.feed(bytes)
    for (const event of events) {
      const one = event as {
        type?: string
        message?: { usage?: Record<string, number> }
        usage?: Record<string, number>
        delta?: Record<string, unknown>
      }
      if (one.type === "error") this.refused = !this.begun && this.written === 0
      else if (one.type === "message_start") this.said = { ...one.message?.usage }
      else if (one.type === "message_delta") {
        const usage = numbers(one.usage)
        this.said = { ...this.said, ...usage }
        this.final ||= Object.keys(usage).length > 0
      } else if (one.type === "message_stop") this.whole = this.final = true
      else if (one.type === "content_block_delta")
        // Its thinking and what it gives a tool too: all of it was written.
        for (const [name, text] of Object.entries(one.delta ?? {}))
          if (name !== "type" && typeof text === "string") this.written += text.length
    }
    return events
  }

  /**
   * As the provider says. Of a call that was cut off before its last word, what it began with is a
   * floor and no more: `about` was sent, and what came was written. What was read from a cache is
   * counted as that, and the rest that is missing as new.
   */
  tokens(about = 0): Tokens {
    if (this.refused) return { input: 0, output: 0, cache_read: 0, cache_write: 0 }
    const { said } = this
    const cache_read = said?.cache_read_input_tokens ?? 0
    const cache_write = said?.cache_creation_input_tokens ?? 0
    const input = said?.input_tokens ?? 0
    const guess = this.whole ? 0 : Math.ceil(this.written / 4)
    return {
      input: this.final ? input : Math.max(input, about - cache_read - cache_write),
      output: Math.max(said?.output_tokens ?? 0, guess),
      cache_read,
      cache_write,
    }
  }
}
const numbers = (given: Record<string, unknown> | undefined) =>
  Object.fromEntries(
    Object.entries(given ?? {}).filter(
      (one): one is [string, number] => typeof one[1] === "number",
    ),
  )
