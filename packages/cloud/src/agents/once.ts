// One question to a model and its answer in words, with no tools and nothing kept: what a conversation
// comes to (turns.ts), and what a pipeline asks of an item (decisions.ts). Counted as any call is.
import type { AgentHost } from "./host.ts"
import type { ModelCall } from "./model.ts"
import { SseReader } from "./sse.ts"
import { inTime } from "./time.ts"

/** What an answer may be, and how long it may take. */
const mostText = 200_000
const mostMs = 240_000

export class NoAnswer extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message)
  }
}

export async function askOnce(
  net: Pick<AgentHost, "ask" | "left">,
  call: Omit<ModelCall, "id" | "body">,
  /** Already with every secret hidden. */
  body: string,
  stop?: AbortSignal,
): Promise<string> {
  const id = crypto.randomUUID()
  const read = async (): Promise<string> => {
    const answer = await net.ask({ id, ...call, body })
    if (!answer.ok || !answer.body) {
      const said = (await answer.json().catch(() => undefined)) as { error?: unknown } | undefined
      throw new NoAnswer(
        typeof said?.error === "string" ? said.error : "the model did not answer",
        answer.status,
      )
    }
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
          error?: { message?: unknown }
        }
        if (one.type === "error")
          throw new NoAnswer(String(one.error?.message ?? "the model stopped"), 502)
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
