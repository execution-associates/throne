// The one way to a model. It runs in the machine's guard, not in the machine: the provider's key stays
// out of an account's isolate, and what a call used is counted beside the books it is kept in
// (ledger.ts), also when whoever asked stops listening. Nothing else would outlive that.
// Which models there are, where they are and what they cost is the deployment's to say (`ModelEnv`).
//
// The wire is Anthropic's Messages API, streamed: what a transcript keeps and the page's live stream
// carry are its own blocks and events, so nothing is translated.
import type { Ledger } from "./ledger.ts"
import { SseReader } from "./sse.ts"

export interface ModelEnv {
  /** The provider's base address, without `/v1/messages`. None: there are no models here. */
  readonly MODEL_URL?: string
  readonly MODEL_KEY?: string
  /** The models as JSON: a list of `ModelSpec`, the first the default. */
  readonly MODELS?: string
  /** Where a key of the person's own is used. None: they can set none. */
  readonly OWN_MODEL_URL?: string
  /** Who counts what is spent and may refuse it. None: no model is asked but on a person's own key. */
  readonly METER?: Meter
}

interface ModelSpec {
  readonly id: string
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

/** What is asked of a meter before a call, and told after. `id` names the call: told twice, it is one. */
export interface Asked {
  readonly id: string
  readonly machine: string
  readonly agent: string
  readonly model: string
  /** On the person's own key: nothing of the deployment's is spent. */
  readonly own: boolean
  /** About how many tokens it sends. */
  readonly about: number
}
export interface Spent extends Asked {
  readonly tokens: Tokens
  /** By the model's price; null where it has none. */
  readonly usd: number | null
  /** The answer was cut off, so its tokens are what was seen of it, and in part a guess. */
  readonly cut: boolean
}
export interface Meter {
  /** Why this call may not be made, in words for the person; null when it may. */
  may(asked: Asked): Promise<string | null>
  spent(spent: Spent): Promise<void>
}

/** A model as the machine is told of it. */
export type ModelView = Pick<ModelSpec, "id" | "context" | "efforts">
export interface ModelCall {
  readonly id: string
  readonly agent: string
  readonly model: string
  readonly effort: string
  /** The person's own key, when they set one. */
  readonly key?: string
  /** `system`, `messages` and `tools`, as JSON. */
  readonly body: string
}

const specs = (env: ModelEnv): ReadonlyArray<ModelSpec> =>
  env.MODEL_URL && env.MODELS ? (JSON.parse(env.MODELS) as ModelSpec[]) : []

export const modelsOf = (env: ModelEnv) => ({
  models: specs(env).map(({ id, context, efforts }): ModelView => ({
    id,
    context,
    ...(efforts ? { efforts } : {}),
  })),
  own: Boolean(env.OWN_MODEL_URL),
})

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

/** Asks a model, and answers its events as they come, or `{error}` with why there are none. */
export async function askModel(
  env: ModelEnv,
  machine: string,
  ledger: Pick<Ledger, "may" | "spent">,
  net: { fetch(request: Request): Promise<Response> },
  call: ModelCall,
): Promise<Response> {
  const spec = specs(env).find((one) => one.id === call.model)
  const own = call.key !== undefined
  const base = own ? env.OWN_MODEL_URL : env.MODEL_URL
  if (!spec || !base) return refusal(`there is no model ${call.model} here`, 404)
  const asked: Asked = {
    id: call.id,
    machine,
    agent: call.agent,
    model: call.model,
    own,
    about: Math.ceil(call.body.length / 4),
  }
  const no = await ledger.may(asked)
  if (no !== null) return refusal(no, 402)

  const count = new Count()
  let answer: Response
  try {
    answer = await net.fetch(
      new Request(`${base.replace(/\/$/, "")}/v1/messages`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "anthropic-version": "2023-06-01",
          "x-api-key": call.key ?? env.MODEL_KEY ?? "",
        },
        body: JSON.stringify({
          ...(JSON.parse(call.body) as object),
          ...spec.request,
          ...(call.effort && spec.efforts?.includes(call.effort)
            ? { output_config: { effort: call.effort } }
            : {}),
          model: spec.id,
          max_tokens: spec.max_tokens,
          stream: true,
        }),
      }),
    )
  } catch {
    await ledger.spent(call.id, count.tokens(), false)
    return refusal("the model could not be reached", 502)
  }
  if (!answer.ok || !answer.body) {
    // A call that a provider refuses costs nothing.
    await ledger.spent(call.id, count.tokens(), false)
    const said = (await answer.json().catch(() => undefined)) as
      | { error?: { message?: unknown } }
      | undefined
    const words = typeof said?.error?.message === "string" ? said.error.message.slice(0, 500) : ""
    // The key is the deployment's to put right, not the person's: they are told no more.
    if (!own && (answer.status === 401 || answer.status === 403))
      return refusal("the model provider did not let Throne in", 403)
    return refusal(
      words || `the model provider answered ${answer.status}`,
      answer.status >= 400 ? answer.status : 502,
      answer.headers.get("retry-after"),
    )
  }
  const from = answer.body.getReader()
  let over = false
  const end = async (cut: boolean) => {
    if (over) return
    over = true
    await ledger.spent(call.id, count.tokens(cut ? asked.about : 0), cut)
  }
  return new Response(
    new ReadableStream<Uint8Array>({
      async pull(into) {
        try {
          const { done, value } = await from.read()
          if (done) {
            await end(!count.whole)
            into.close()
            return
          }
          count.feed(value)
          into.enqueue(value)
          // Whoever reads may stop at the last event, and never ask for the end.
          if (count.whole) await end(false)
        } catch (error) {
          await end(true)
          throw error
        }
      },
      async cancel() {
        await Promise.all([end(true), from.cancel().catch(() => undefined)])
      },
    }),
    { headers: { "content-type": "text/event-stream" } },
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

  feed(bytes: Uint8Array): void {
    for (const event of this.events.feed(bytes)) {
      const one = event as {
        type?: string
        message?: { usage?: Record<string, number> }
        usage?: Record<string, number>
        delta?: Record<string, unknown>
      }
      if (one.type === "message_start") this.said = { ...one.message?.usage }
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
  }

  /**
   * As the provider says. Of a call that was cut off before its last word, what it began with is a
   * floor and no more: `about` was sent, and what came was written. What was read from a cache is
   * counted as that, and the rest that is missing as new.
   */
  tokens(about = 0): Tokens {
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
