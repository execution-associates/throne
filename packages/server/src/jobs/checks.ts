// Where a machine runs its jobs' own checks of who calls: a thread that is kept, as the first call of a
// service may have to be answered in a few seconds, and is ended if a check keeps it.
import type { FromCheck, ToCheck } from "./check-worker.ts"
import webhookModule from "./sdk/webhook.ts" with { type: "text" }
import { Busy, type CheckCall, checkMs, type Ran } from "./hook-check.ts"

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
/** What a check may import of throne's: always this throne's own, whenever the job was saved. */
let library: string | undefined
const libraryNow = (): string =>
  (library ??= new Bun.Transpiler({ loader: "ts" }).transformSync(
    webhookModule as unknown as string,
  ))
const one = (call: Call): Promise<Ran> => {
  clearTimeout(resting)
  const worker = (thread ??= new Worker(workerUrl))
  const id = ++n
  const began = performance.now()
  return new Promise<Ran>((done) => {
    const no = (error: string) => {
      end()
      done({ error, ms: performance.now() - began })
    }
    const timer = setTimeout(() => no(`the check took over ${checkMs} ms`), patienceMs)
    const heard = ({ data }: MessageEvent<FromCheck>) => {
      if (data.id !== id) return
      over()
      done(data)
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
    worker.postMessage({ ...call, id, library: libraryNow() } satisfies ToCheck)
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
const inTurn = (key: string, call: Call): Promise<Ran> => {
  const queue = queues.get(key) ?? []
  if (queue.length >= mostWaiting.one || waiting >= mostWaiting.all)
    return Promise.reject(new Busy("too many callers at once"))
  return new Promise<Ran>((done, fail) => {
    queue.push(() => one(call).then(done, fail))
    queues.set(key, queue)
    waiting++
    void go()
  })
}

/** What a check says, as JSON (`judged`), and how long it took. `of`: which webhook's turn it is. */
export const runCheck = (call: CheckCall, of = ""): Promise<Ran> => inTurn(of, call)
/** Loads a check as a save does: refused with why where it can't be. */
export const loadCheck = async (code: string): Promise<void> => {
  const ran = await inTurn("a save", { code, load: true })
  if ("error" in ran) throw new Error(ran.error)
}
