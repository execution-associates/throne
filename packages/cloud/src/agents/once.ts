// One question to a model and its answer in words, with no tools and nothing kept: what a conversation
// comes to (turns.ts), and what a pipeline asks of an item (decisions.ts). Counted as any call is.
import type { Line, Rank, Turned } from "./line.ts"
import { busyWords, isBusy } from "./line.ts"
import { busyStatus, closedStatus, type ModelCall, type ModelView, turnedAway } from "./model.ts"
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
  /** What stands in for one that failed so, as the person's fallbacks have it (own.ts). */
  readonly standIn: (
    asked: string,
    plan: ReadonlyArray<ModelView>,
    failed: ModelView,
    why: NoAnswer,
    /** It is known from before, and was not asked just now. */
    again: boolean,
  ) => Promise<ModelView | undefined>
}
/** A model that is asked, and with it whatever may stand in for it. */
export interface Choice {
  readonly asked: string
  readonly plan: ReadonlyArray<ModelView>
}

/**
 * Asks until there is an answer. Where one can't answer, what stands in for it is asked, and then the
 * next choice, at once; with none left the first is asked again after a pause, if any of them was only
 * busy (line.ts).
 */
export async function askOnce(
  ways: Ways,
  rank: Rank,
  /** The first to answer does, in this order. */
  choices: ReadonlyArray<Choice>,
  call: Omit<ModelCall, "id" | "body" | "model">,
  /** Already with every secret hidden. */
  body: string,
  stop?: AbortSignal,
): Promise<{ text: string; model: string }> {
  const turned: Turned = { times: 0, since: Date.now() }
  /** Nothing more may be spent on what comes with Throne: that is so for all of it, and for no account. */
  let spent: NoAnswer | undefined
  for (;;) {
    let busy: { line: Line; after: number | undefined } | undefined
    let why: unknown = new NoAnswer("there is no model here to ask", 404)
    /** One may stand in for several: it is asked once a round. */
    const told = new Map<string, NoAnswer>()
    for (const { asked: first, plan } of choices)
      for (let model = plan[0]; model;) {
        let failed: NoAnswer | undefined =
          model.account === undefined && spent ? spent : told.get(model.id)
        const again = failed !== undefined
        if (!failed) {
          const line = ways.line(model)
          const place = await line.place(rank, body.length, stop)
          if (!place) throw new Error("it was stopped")
          try {
            const text = await asked(ways, model, call, body, stop, place.light)
            line.answered()
            return { text, model: model.id }
          } catch (error) {
            if (!(error instanceof NoAnswer)) throw error
            failed = error
          } finally {
            place.leave()
          }
          if (failed.status === closedStatus && model.account === undefined) throw failed
          if (failed.status === 402 && model.account === undefined) spent = failed
          if (isBusy(failed.status)) busy ??= { line, after: failed.after }
        }
        told.set(model.id, failed)
        why = failed
        model = await ways.standIn(first, plan, model, failed, again)
      }
    if (!busy) throw spent ?? why
    if (!(await busy.line.pause(rank, turned, busy.after, stop)))
      throw new NoAnswer(busyWords, busyStatus)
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
