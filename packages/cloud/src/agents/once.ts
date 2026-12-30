// One question to a model and its answer in words, with no tools and nothing kept: what a conversation
// comes to (turns.ts), and what a pipeline asks of an item (decisions.ts). Counted as any call is.
import type { AgentHost } from "./host.ts"
import type { Line, Rank, Turned } from "./line.ts"
import { busyWords, isBusy } from "./line.ts"
import { busyStatus, type ModelCall, turnedAway } from "./model.ts"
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

/**
 * Asks until there is an answer. Where one of the models is busy, or can't answer, the next is asked at
 * once; with none left the first is asked again after a pause, if any of them was only busy (line.ts).
 */
export async function askOnce(
  line: Line,
  rank: Rank,
  net: Pick<AgentHost, "ask" | "left">,
  /** The first to answer does, in this order. */
  models: ReadonlyArray<string>,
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
    for (const model of models) {
      const place = await line.place(rank, body.length, stop)
      if (!place) throw new Error("it was stopped")
      try {
        const text = await asked(net, { ...call, model }, body, stop, place.light)
        line.answered()
        return { text, model }
      } catch (error) {
        // What may not be spent is not spent on another either.
        if (!(error instanceof NoAnswer) || error.status === 402) throw error
        why = error
        if (isBusy(error.status)) {
          busy = true
          after = error.after
        }
      } finally {
        place.leave()
      }
    }
    if (!busy) throw why
    if (!(await line.pause(rank, turned, after, stop))) throw new NoAnswer(busyWords, busyStatus)
  }
}

async function asked(
  net: Pick<AgentHost, "ask" | "left">,
  call: Omit<ModelCall, "id" | "body">,
  /** Already with every secret hidden. */
  body: string,
  stop: AbortSignal | undefined,
  sent: () => void,
): Promise<string> {
  const id = crypto.randomUUID()
  const read = async (): Promise<string> => {
    const answer = await net.ask({ id, ...call, body })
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
    await net.left(id).catch(() => undefined)
    throw error
  }
}
