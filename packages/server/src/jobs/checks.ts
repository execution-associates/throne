// Where a machine runs its jobs' own checks of who calls: a thread that is kept, as the first call of a
// service may have to be answered in a few seconds, and is ended if a check keeps it.
import type { FromCheck, ToCheck } from "./check-worker.ts"
import { Busy, type CheckCall, checkMs } from "./hook-check.ts"

// As the thread of code mode (gateway/codemode-sandbox.ts): beside this module, but in a compiled throne.
const workerUrl = new URL(
  Bun.isStandaloneExecutable ? "./jobs/check-worker.ts" : "./check-worker.ts",
  import.meta.url,
)
/** How many may wait for their turn: more than that are strangers knocking. */
const mostWaiting = 50
/** Past what a check may compute: the time to begin the thread as well. */
const patienceMs = checkMs + 2500
const idleMs = 60_000

let thread: Worker | undefined
let resting: ReturnType<typeof setTimeout> | undefined
let turn: Promise<unknown> = Promise.resolve()
let waiting = 0
let n = 0

const end = () => {
  clearTimeout(resting)
  thread?.terminate()
  thread = undefined
}
const one = (call: CheckCall): Promise<string> => {
  clearTimeout(resting)
  const worker = (thread ??= new Worker(workerUrl))
  const id = ++n
  return new Promise<string>((done, fail) => {
    const no = (error: string) => {
      end()
      fail(new Error(error))
    }
    const timer = setTimeout(() => no(`the check took over ${checkMs} ms`), patienceMs)
    const heard = ({ data }: MessageEvent<FromCheck>) => {
      if (data.id !== id) return
      over()
      if ("said" in data) done(data.said)
      else fail(new Error(data.error))
    }
    const lost = () => {
      over()
      no("the check's thread ended")
    }
    const over = () => {
      clearTimeout(timer)
      worker.removeEventListener("message", heard)
      worker.removeEventListener("error", lost)
      resting = setTimeout(end, idleMs)
      resting.unref?.()
    }
    worker.addEventListener("message", heard)
    worker.addEventListener("error", lost)
    worker.postMessage({ ...call, id } satisfies ToCheck)
  })
}

/** What a check says, as JSON (`judged`). */
export function runCheck(call: CheckCall): Promise<string> {
  if (waiting >= mostWaiting) return Promise.reject(new Busy("too many callers at once"))
  waiting++
  const mine = turn.then(() => one(call))
  turn = mine.catch(() => undefined).finally(() => void waiting--)
  return mine
}
