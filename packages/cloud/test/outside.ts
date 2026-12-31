// What the cloud's agents reach outside, answered by the test itself over HTTP: a model that says what
// a script has it say, the meter that counts it, and a few web pages.
import type { Contained, OwnTerms } from "../src/limits.ts"
import type { Asked, Meter, Spent } from "../src/agents/model.ts"

/** One answer of the model's: words, tools it uses, or how it goes wrong. */
export type Step =
  | string
  | { readonly use: ReadonlyArray<readonly [name: string, input: object]>; readonly say?: string }
  | { readonly truncated: true; readonly say: string }
  | { readonly status: number; readonly error?: string; readonly after?: number }
  /** Begins to answer, and no more comes until `release`. */
  | { readonly hang: string; readonly late?: true }
  /** Refused with a page for browsers, as a check for robots does. */
  | { readonly page: string }
  /** Has the request, and says nothing at all. */
  | { readonly silent: true }

export interface ModelRequest {
  readonly key: string | null
  /** Which provider was asked. */
  readonly host: string
  readonly body: {
    readonly model: string
    readonly max_tokens: number
    readonly system: ReadonlyArray<{ text: string }>
    readonly tools: ReadonlyArray<{ name: string; description: string; input_schema: object }>
    readonly messages: ReadonlyArray<{
      role: string
      content: ReadonlyArray<Record<string, unknown> & { type: string }>
    }>
    readonly output_config?: { effort?: string }
  }
  /** Its connection was closed before it was answered. */
  gone: boolean
}

const scripts = new Map<string, ReadonlyArray<Step> | ((said: ModelRequest) => Step)>()
/** What the model does when it is told something with this word in it, answer by answer. */
export const script = (
  word: string,
  steps: ReadonlyArray<Step> | ((said: ModelRequest) => Step),
): void => void scripts.set(word, steps)
export const requests: ModelRequest[] = []
export const pages = new Map<string, (request: Request) => Response | Promise<Response>>()
export const meter = {
  asked: [] as Asked[],
  spent: [] as Spent[],
  /** The calls that it was told of once more. */
  again: [] as string[],
  /** The limits it heard of. */
  limited: [] as Array<{ machine: string; limit: string; most: number; until: number | null }>,
  /** What containers may (limits.ts, `OwnTerms`), and what each was used for. */
  terms: null as OwnTerms | null,
  contained: [] as Contained[],
  /** Why the deployment has no room for a container, or null. */
  room: null as string | null,
  /** Whether that can't be asked, and how often it was. */
  roomDown: false,
  rooms: 0,
  /** How long it takes to say it: what it says is from before. */
  slow: 0,
  /** How often it was asked for that. */
  asks: 0,
  /** How long each browser was open, by its id: told again, it is no other. */
  browsed: new Map<string, { machine: string; ms: number }>(),
  /** What a machine's browser may, where that is not for LIMITS to say. */
  browser: null as OwnTerms | null,
  may: null as null | ((asked: Asked) => Awaited<ReturnType<Meter["may"]>>),
  /** Why nothing more may be spent. */
  no: null as Awaited<ReturnType<Meter["may"]>>,
  down: false,
  /** It has the question, and never answers. */
  hangs: false,
}
let released = Promise.withResolvers<void>()
/** Lets every answer that hangs go on. */
export const release = (): void => {
  released.resolve()
  released = Promise.withResolvers()
}

const said = (one: ModelRequest["body"]["messages"][number]) =>
  one.role === "user" && one.content.some(({ type }) => type === "text")
/** Everything a request holds, as one text. */
export const textOf = (one: ModelRequest) => JSON.stringify(one.body.messages)

function stepFor(asked: ModelRequest): Step {
  const { messages } = asked.body
  const last = messages.findLastIndex(said)
  const words = JSON.stringify(messages[last]?.content ?? "")
  const [, plan] = [...scripts].find(([word]) => words.includes(word)) ?? []
  if (!plan) return "Hello."
  if (typeof plan === "function") return plan(asked)
  const at = messages.slice(last).filter((one) => one.role === "assistant").length
  return plan[Math.min(at, plan.length - 1)]!
}

let n = 0
function answered(
  asked: ModelRequest,
  step: Exclude<Step, { silent: true }>,
  signal: AbortSignal,
): Response {
  if (typeof step === "object" && "status" in step)
    return Response.json(
      { type: "error", error: { type: "api_error", message: step.error ?? "no" } },
      {
        status: step.status,
        headers: step.after === undefined ? {} : { "retry-after": String(step.after) },
      },
    )
  if (typeof step === "object" && "page" in step)
    return new Response(step.page, { status: 403, headers: { "content-type": "text/html" } })
  const hangs = typeof step === "object" && "hang" in step
  const words = typeof step === "string" ? step : hangs ? step.hang : (step.say ?? "")
  const uses = typeof step === "object" && "use" in step ? step.use : []
  return new Response(
    new ReadableStream({
      async start(into) {
        const send = (event: { type: string } & Record<string, unknown>) =>
          into.enqueue(
            new TextEncoder().encode(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`),
          )
        const id = `msg_${++n}`
        send({
          type: "message_start",
          message: {
            id,
            type: "message",
            role: "assistant",
            model: asked.body.model,
            content: [],
            // Some providers say nothing true before their last word.
            usage:
              hangs && "late" in step
                ? { input_tokens: 0, output_tokens: 1, cost: 999 }
                : { input_tokens: 100, output_tokens: 1, cache_read_input_tokens: 1000 },
          },
        })
        let index = 0
        if (words !== "") {
          send({ type: "content_block_start", index, content_block: { type: "text", text: "" } })
          for (const word of words.split(/(?= )/)) {
            send({ type: "content_block_delta", index, delta: { type: "text_delta", text: word } })
            await Bun.sleep(1)
          }
          if (hangs) {
            await released.promise
            if (signal.aborted) return
          }
          send({ type: "content_block_stop", index })
          index++
        }
        for (const [name, input] of uses) {
          const text = JSON.stringify(input)
          send({
            type: "content_block_start",
            index,
            content_block: { type: "tool_use", id: `toolu_${++n}`, name, input: {} },
          })
          for (const part of [text.slice(0, 7), text.slice(7)])
            send({
              type: "content_block_delta",
              index,
              delta: { type: "input_json_delta", partial_json: part },
            })
          send({ type: "content_block_stop", index })
          index++
        }
        send({
          type: "message_delta",
          delta: {
            stop_reason:
              typeof step === "object" && "truncated" in step
                ? "max_tokens"
                : uses.length > 0
                  ? "tool_use"
                  : "end_turn",
          },
          usage: { output_tokens: 50 },
        })
        send({ type: "message_stop" })
        into.close()
      },
    }),
    { headers: { "content-type": "text/event-stream" } },
  )
}

/** A provider that takes so many at a time and turns the others away. */
export const refuse = { over: Infinity, now: 0, times: 0 }

const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  idleTimeout: 255,
  async fetch(request) {
    const url = new URL(request.url)
    if (url.pathname.endsWith("/v1/messages")) {
      const asked: ModelRequest = {
        key: request.headers.get("x-api-key"),
        host: url.pathname.split("/")[2]!,
        body: (await request.json()) as ModelRequest["body"],
        gone: false,
      }
      if (refuse.now >= refuse.over) {
        refuse.times++
        // As one provider says it, with a status that says little.
        return Response.json({ error: { message: "Concurrency limit reached" } }, { status: 400 })
      }
      requests.push(asked)
      refuse.now++
      if (refuse.over < Infinity) await Bun.sleep(300)
      refuse.now--
      request.signal.addEventListener("abort", () => void (asked.gone = true))
      const step = stepFor(asked)
      if (typeof step === "object" && "silent" in step) return new Promise<Response>(() => {})
      return answered(asked, step, request.signal)
    }
    if (url.pathname.startsWith("/meter/")) {
      if (meter.hangs) return new Promise<Response>(() => {})
      if (meter.down) return new Response("down", { status: 503 })
      const body = await request.json()
      if (url.pathname.endsWith("spent")) {
        // As a meter has to: an id is one call. It is told again when the machine went down before it
        // heard that this has it, and the larger word is what the call used.
        const told = body as Spent
        const at = meter.spent.findIndex((one) => one.id === told.id)
        if (at < 0) meter.spent.push(told)
        else {
          meter.again.push(told.id)
          const all = ({ tokens }: Spent) => Object.values(tokens).reduce((sum, n) => sum + n, 0)
          if (all(told) > all(meter.spent[at]!)) meter.spent[at] = told
        }
      } else if (url.pathname.endsWith("containing")) {
        meter.rooms++
        if (meter.roomDown) return new Response("down", { status: 503 })
        return Response.json(meter.room)
      } else if (url.pathname.endsWith("limited")) meter.limited.push(body as never)
      else if (url.pathname.endsWith("contained")) meter.contained.push(body as never)
      else if (url.pathname.endsWith("containers")) {
        const said = JSON.stringify(meter.terms)
        meter.asks++
        await Bun.sleep(meter.slow)
        return new Response(said)
      } else if (url.pathname.endsWith("browsed")) {
        const { id, ...of } = body as { id: string; machine: string; ms: number }
        meter.browsed.set(id, of)
      } else if (url.pathname.endsWith("/browser")) return Response.json(meter.browser)
      else {
        meter.asked.push(body as Asked)
        if (meter.may) return Response.json(meter.may(body as Asked))
      }
      return Response.json(url.pathname.endsWith("may") ? meter.no : null)
    }
    const [, host, path] = /^\/web\/([^/]+)(\/.*)$/.exec(url.pathname) ?? []
    const page = host && pages.get(`${host}${path}`)
    return page ? page(request) : new Response("no such page", { status: 404 })
  },
})
const at = `http://127.0.0.1:${server.port}`

/** What the deployment gives the Worker. */
export const vars = {
  OUTSIDE: at,
  MODEL_URL: "https://ours.example.org",
  MODEL_KEY: "the-deployment's-key",
  MODELS: JSON.stringify([
    {
      id: "model-large",
      context: 200_000,
      max_tokens: 8000,
      name: "Large",
      aliases: ["former-large"],
      efforts: ["none", "low", "high", "max"],
      price: { input: 10, output: 50, cache_read: 1, cache_write: 12.5 },
    },
    { id: "model-small", aliases: ["former-small"], context: 200_000, max_tokens: 4000 },
    { id: "model-tiny", context: 100_000, max_tokens: 4000 },
  ]),
}
