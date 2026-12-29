// Where a machine runs its jobs' own checks of who calls: a thread that is kept, as the first call of a
// service may have to be answered in a few seconds, and is ended if a check keeps it.
import type { FromCheck, ToCheck } from "./check-worker.ts"
import { Busy, type CheckCall, checkMs } from "./hook-check.ts"

// As the thread of code mode (gateway/codemode-sandbox.ts): beside this module, but in a compiled throne.
const workerUrl = new URL(
  Bun.isStandaloneExecutable ? "./jobs/check-worker.ts" : "./check-worker.ts",
  import.meta.url,
)
/** How many may wait for their turn, of one webhook and of all: more than that are strangers knocking. */
const mostWaiting = { one: 10, all: 100 }
/** Past what a check may compute: the time to begin the thread as well. */
const patienceMs = checkMs + 2500
const idleMs = 60_000

let thread: Worker | undefined
let resting: ReturnType<typeof setTimeout> | undefined
let n = 0

const end = () => {
  clearTimeout(resting)
  thread?.terminate()
  thread = undefined
}
type Call = CheckCall | { readonly code: string; readonly load: true }
const one = (call: Call): Promise<string> => {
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

const queues = new Map<string, Array<() => Promise<unknown>>>()
let waiting = 0
let going = false
/** One after the other, and each webhook in its turn: one that many knock at holds up no other. */
const go = async () => {
  if (going) return
  going = true
  for (;;) {
    const [next] = queues
    if (!next) break
    const [key, queue] = next
    const work = queue.shift()!
    queues.delete(key)
    if (queue.length > 0) queues.set(key, queue)
    waiting--
    await work().catch(() => undefined)
  }
  going = false
}
const inTurn = (key: string, call: Call): Promise<string> => {
  const queue = queues.get(key) ?? []
  if (queue.length >= mostWaiting.one || waiting >= mostWaiting.all)
    return Promise.reject(new Busy("too many callers at once"))
  return new Promise<string>((done, fail) => {
    queue.push(() => one(call).then(done, fail))
    queues.set(key, queue)
    waiting++
    void go()
  })
}

/** What a check says, as JSON (`judged`). `of`: whose turn it is, a webhook's or some of its callers'. */
export const runCheck = (call: CheckCall, of = ""): Promise<string> => inTurn(of, call)
/** Loads a check as a save does: refused with why where it can't be. */
export const loadCheck = async (code: string): Promise<void> =>
  void (await inTurn("a save", { code, load: true }))
