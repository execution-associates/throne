// One request to throne's own API, answered either way: the JSON it sent, or
// why not, in words fit for a line on screen.

import { aimed, askOn, onMachine } from "./domain/machineId.ts"
import type { Ask } from "./domain/chat.ts"
import { machines, type Steady } from "./machines/machines.ts"

/** The asks another machine answers with, known here by that machine as well. */
const asksOn = (machine: string, answer: Record<string, unknown>) => ({
  ...answer,
  // An agent it started, forked or brought back, which is opened by its address.
  ...(typeof answer.address === "string" ? { address: onMachine(machine, answer.address) } : {}),
  ...(answer.ask ? { ask: askOn(machine, answer.ask as Ask) } : {}),
  ...(Array.isArray(answer.asks)
    ? { asks: answer.asks.map((one) => askOn(machine, one as Ask)) }
    : {}),
})

export type Answer =
  | { readonly ok: true; readonly body: unknown }
  | { readonly ok: false; readonly reason: string; readonly status: number }

export const request = async (
  method: string,
  path: string,
  body?: unknown,
  /** Let the request finish when the page goes (a link opened another app). */
  keepalive = false,
  /** Of a work of several steps: the machine it was begun on. */
  by?: Steady,
): Promise<Answer> => {
  try {
    // What belongs to a machine that is not in front is asked of that machine.
    const to = aimed(path, body)
    const response = await (
      to.machine === undefined
        ? (by?.fetch ?? fetch)
        : (at: string, init: RequestInit) => {
            const all = machines()
            if (!all) throw new Error("no other machine here")
            return all.ask(to.machine!, at, init)
          }
    )(to.path, {
      method,
      ...(keepalive ? { keepalive: true } : {}),
      ...(body === undefined
        ? {}
        : { headers: { "content-type": "application/json" }, body: JSON.stringify(to.body) }),
    })
    const answer = (await response.json().catch(() => ({}))) as Record<string, unknown>
    return response.ok
      ? { ok: true, body: to.machine === undefined ? answer : asksOn(to.machine, answer) }
      : { ok: false, reason: reasonOf(answer, response.status), status: response.status }
  } catch {
    return { ok: false, reason: "throne did not answer", status: 0 }
  }
}

/**
 * Why a request was refused, in the server's own words. Throne says
 * `{error: "…"}`; chat and gate, behind their doors, say
 * `{error: {code, message}}`.
 */
export const reasonOf = (answer: unknown, status: number): string => {
  const error = (answer as { readonly error?: unknown } | null)?.error
  if (typeof error === "string" && error !== "") return error
  const message = (error as { readonly message?: unknown } | null)?.message
  return typeof message === "string" && message !== "" ? message : `HTTP ${status}`
}

/** Whether a refusal means the door is not there at all: the service is not configured. */
export const absent = (answer: Answer): boolean => !answer.ok && answer.status === 404
