// A close or park waits a few seconds for its Undo (App's `hold`). Leaving or
// reloading the page in that window would drop it, and the terminal would come
// back. So the actions still waiting are kept here, and when the page goes
// they are sent at once with `keepalive`, which a browser lets finish after
// the page is gone. Undo still works while the page stays.
import { Stream } from "effect"
import { aimed } from "../domain/machineId.ts"
import { machines, steady } from "../machines/machines.ts"
import type { Held } from "../model.ts"

let waiting: ReadonlyArray<Held> = []

const send = (action: Held) => {
  try {
    const to = aimed(
      action.kind === "close" ? "/api/terminals/close" : "/api/terminals/park",
      action.kind === "close"
        ? { terminal: action.terminal, folder: "delete" }
        : { terminal: action.terminal },
    )
    const init = {
      method: "POST",
      keepalive: true,
      headers: { "content-type": "application/json" },
      body: JSON.stringify(to.body),
    }
    void (
      to.machine === undefined
        ? steady().fetch(to.path, init)
        : machines()!.ask(to.machine, to.path, init)
    ).catch(() => undefined)
  } catch {
    // Nothing to tell anyone: the page is going.
  }
}

/** Does at once what still waits, as the page goes or another machine comes to the front. */
export const sendHeld = () => {
  const now = waiting
  waiting = []
  now.forEach(send)
}

if (typeof window !== "undefined") window.addEventListener("pagehide", sendHeld)

/** The App's held actions as they stand, for the page's leaving; the stream emits nothing. */
export const keepHeld = (held: Readonly<Record<string, Held>>) =>
  Stream.suspend(() => {
    waiting = Object.values(held)
    return Stream.never
  })
