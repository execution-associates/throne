// One question to a model and its answer in words, with no tools and nothing kept: what a conversation
// comes to (turns.ts), and what a pipeline asks of an item (decisions.ts). Counted as any call is.
import type { Line, Rank, Turned } from "./line.ts"
import { busyWords, isBusy } from "./line.ts"
import { busyStatus, type ModelCall, type ModelView, turnedAway } from "./model.ts"
import { SseReader } from "./sse.ts"
import { inTime } from "./time.ts"

/** What an answer may be, and how long it may take. */
const mostText = 200_000
const mostMs = 240_000

export class NoAnswer extends Error {
  constructor(
    message: string,
    readonly status: number,
    /** Seconds that the provider asks to be left alone. */
    readonly after?: number,
  ) {
    super(message)
  }
}

/** How models are asked: each account has a line of its own (turns.ts). */
export interface Ways {
  readonly line: (model: ModelView) => Line
  readonly ask: (call: ModelCall, model: ModelView) => Promise<Response>
  readonly left: (id: string) => Promise<void>
}

/**
 * Asks until there is an answer. Where one of the models is busy, or can't answer, the next is asked at
 * once; with none left the first is asked again after a pause, if any of them was only busy (line.ts).
 */
export async function askOnce(
  ways: Ways,
  rank: Rank,
  /** The first to answer does, in this order. */
  models: ReadonlyArray<ModelView>,
  call: Omit<ModelCall, "id" | "body" | "model">,
  /** Already with every secret hidden. */
  body: string,
  stop?: AbortSignal,
): Promise<{ text: string; model: string }> {
  const turned: Turned = { times: 0, since: Date.now() }
  for (;;) {
    let after: number | undefined
    let busy = false
    let why: unknown
    let last: Line | undefined
    for (const model of models) {
      // What may not be spent is not spent on another that comes with Throne either.
      if (why instanceof NoAnswer && why.status === 402 && model.account === undefined) continue
      const line = ways.line(model)
      const place = await line.place(rank, body.length, stop)
      if (!place) throw new Error("it was stopped")
      try {
        const text = await asked(ways, model, call, body, stop, place.light)
        line.answered()
        return { text, model: model.id }
      } catch (error) {
        if (!(error instanceof NoAnswer)) throw error
        why = error
        if (isBusy(error.status)) {
          busy = true
          last ??= line
          after = error.after
        }
      } finally {
        place.leave()
      }
    }
    if (!busy || !last) throw why
    if (!(await last.pause(rank, turned, after, stop))) throw new NoAnswer(busyWords, busyStatus)
  }
}

async function asked(
  ways: Ways,
  model: ModelView,
  call: Omit<ModelCall, "id" | "body" | "model">,
  /** Already with every secret hidden. */
  body: string,
  stop: AbortSignal | undefined,
  sent: () => void,
): Promise<string> {
  const id = crypto.randomUUID()
  const read = async (): Promise<string> => {
    const answer = await ways.ask({ id, ...call, model: model.id, body }, model)
    if (!answer.ok || !answer.body) {
      const said = (await answer.json().catch(() => undefined)) as { error?: unknown } | undefined
      throw new NoAnswer(
        typeof said?.error === "string" ? said.error : "the model did not answer",
        answer.status,
        Number(answer.headers.get("retry-after")) || undefined,
      )
    }
    sent()
    const events = new SseReader()
    let text = ""
    const from = answer.body.getReader()
    for (;;) {
      const { done, value } = await from.read()
      if (done) throw new NoAnswer("the answer broke off", 502)
      for (const event of events.feed(value)) {
        const one = event as {
          type?: string
          delta?: { type?: string; text?: string }
          error?: { type?: string; message?: unknown }
        }
        if (one.type === "error") {
          const why = String(one.error?.message ?? "the model stopped")
          throw new NoAnswer(
            why,
            text === "" && turnedAway(0, `${one.error?.type} ${why}`) ? busyStatus : 502,
          )
        }
        if (one.type === "content_block_delta" && one.delta?.type === "text_delta")
          text += one.delta.text ?? ""
        if (text.length > mostText) throw new NoAnswer("the answer was too long", 502)
        if (one.type === "message_stop") return text
      }
    }
  }
  try {
    return await inTime(read(), mostMs, stop)
  } catch (error) {
    // Whatever is still under way of it is ended, and counted.
    await ways.left(id).catch(() => undefined)
    throw error
  }
}
