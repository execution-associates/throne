// Answers that do something. Most asks only tell an agent what the person said. An ask of
// throne's own can stand for an act: a yes to it shares a page, say. What the link refuses to do
// (routes.ts) it refuses to approve too, so such an ask takes only its no from the app.
import type { Refusal } from "./routes.ts"

export interface AskAct {
  /** What its yes does is refused for this reason. */
  readonly refusal: Refusal
  /** Whether this ask is one of them. */
  readonly holds: (ask: string) => Promise<boolean>
  /** The answer that does nothing. */
  readonly no: string
}

interface Given {
  readonly ask: string
  readonly choice: unknown
}

/** The answers a request gives, or undefined for one that answers nothing. */
const answersOf = (method: string, url: URL, body: Uint8Array | undefined): Given[] | undefined => {
  const path = /^\/api\/agent-asks\/(?:(answers)|([^/]+)\/answer)$/.exec(url.pathname)
  if (method !== "POST" || !path) return undefined
  let said: unknown
  try {
    said = JSON.parse(new TextDecoder().decode(body))
  } catch {
    // Throne's own route says what is wrong with it, and answers nothing.
    return []
  }
  const given = (said ?? {}) as { choice?: unknown; answers?: unknown }
  if (path[2] !== undefined) return [{ ask: decodeURIComponent(path[2]), choice: given.choice }]
  return Array.isArray(given.answers)
    ? given.answers.map((one: unknown) => {
        const { ask, choice } = (one ?? {}) as { ask?: unknown; choice?: unknown }
        return { ask: String(ask), choice }
      })
    : []
}

/** Why an answer may not be given over the link, or undefined when it may. */
export const refusedAnswer = async (
  method: string,
  url: URL,
  body: Uint8Array | undefined,
  acts: ReadonlyArray<AskAct>,
): Promise<Refusal | undefined> => {
  for (const { ask, choice } of answersOf(method, url, body) ?? [])
    for (const act of acts) if (choice !== act.no && (await act.holds(ask))) return act.refusal
  return undefined
}
