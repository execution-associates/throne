// The page's side of the Linux in this browser (worker.ts), with herdr-core in it. It is loaded when
// somebody first opens a terminal.
//
// It runs on one processor. The page needn't be isolated from other origins for that: only several
// processors and shared memory would ask for it, and it would cost the page its sign-in windows and
// the frames of agents' pages.
import { Hc } from "./hc.ts"
import { cannot, unopened, unreadable } from "./says.ts"
import type { Asked, Begin, Heard } from "./worker.ts"

export interface Linux {
  /** Its herdr-core, connected; another one when that one was ended. */
  readonly hc: () => Promise<Hc>
  readonly exited: Promise<string>
  /** It was broken and is as new, but for the home folder. */
  readonly mended: boolean
  /** Everything written so far is on the browser's disk after this. */
  readonly settle: () => Promise<unknown>
  /** Ends it as it stands, now: nothing of it is left but its sealed disk. */
  readonly end: () => void
}

/** A slow line has twelve megabytes to bring, once. After this long nothing comes any more. */
const beginMs = 4 * 60_000
/** How long a Linux that runs may take to answer. */
const answerMs = 60_000

/** The disk is free once the worker that had it is gone, which nobody says. */
const freeMs = 1000
class Mended extends Error {}

export async function startLinux(options: Begin): Promise<Linux> {
  try {
    return await started(options, false)
  } catch (error) {
    if (!(error instanceof Mended)) throw error
    await new Promise((done) => setTimeout(done, freeMs))
    return started({ ...options, anew: false }, true)
  }
}
async function started(options: Begin, mended: boolean): Promise<Linux> {
  const worker = new Worker(new URL("./worker.ts", import.meta.url), {
    type: "module",
    name: "shell",
  })
  const ask = (asked: Asked, given: Transferable[] = []) => worker.postMessage(asked, given)
  const begun = Promise.withResolvers<void>()
  const over = Promise.withResolvers<string>()
  const settling = new Map<number, () => void>()
  let settles = 0
  worker.addEventListener("message", ({ data }: MessageEvent<Heard>) => {
    if ("begun" in data) begun.resolve()
    else if ("cannot" in data) begun.reject(new Error(cannot))
    else if ("unreadable" in data) begun.reject(new Error(unreadable))
    else if ("unopened" in data) begun.reject(new Error(unopened))
    // Once: one that is broken again at once would go on so.
    else if ("mended" in data)
      begun.reject(mended ? new Error("its own files are broken") : new Mended())
    else if ("failed" in data) begun.reject(new Error(data.failed))
    else if ("over" in data) over.resolve(data.over)
    else {
      settling.get(data.settled)?.()
      settling.delete(data.settled)
    }
  })
  worker.addEventListener("error", (event) => {
    event.preventDefault()
    begun.reject(new Error(event.message || "its program failed"))
    if (!alive) return
    // It may have been the end of Linux, which then says nothing more: whoever waits for it hears so.
    console.debug(`shell: its worker failed: ${event.message}`)
    const silent = setTimeout(() => over.resolve("failed"), answerMs)
    void settle().then(() => clearTimeout(silent))
  })
  void over.promise.then(() => begun.reject(new Error("Linux has stopped.")))
  let alive = false
  const settle = () =>
    Promise.race([
      new Promise<void>((done) => {
        settling.set(++settles, done)
        ask({ settle: settles })
      }),
      // One that has stopped says nothing more, and whoever waits has an answer to give.
      over.promise,
    ])
  ask({ begin: { ...options, files: new URL(options.files, location.href).href } })
  const late = setTimeout(() => begun.reject(new Error("it took too long")), beginMs)
  try {
    await begun.promise
  } catch (error) {
    worker.terminate()
    throw error
  } finally {
    clearTimeout(late)
  }

  alive = true
  let connected: Promise<Hc> | undefined
  const connect = async (): Promise<Hc> => {
    const { port1: port, port2 } = new MessageChannel()
    ask({ connect: port2 }, [port2])
    const hc = new Hc(
      (bytes) => port.postMessage(bytes),
      () => {
        connected = undefined
        port.postMessage(null)
      },
    )
    port.onmessage = ({ data }: MessageEvent<Uint8Array | null>) =>
      data === null ? hc.end() : hc.feed(data)
    const silent = setTimeout(() => hc.end(), answerMs)
    await hc.hello.finally(() => clearTimeout(silent))
    return hc
  }
  const exited = over.promise.then((kind) => {
    alive = false
    worker.terminate()
    void connected?.then((hc) => hc.end()).catch(() => undefined)
    return kind
  })
  return {
    hc: () => {
      if (!alive) return Promise.reject(new Error("Linux has stopped."))
      const now = (connected ??= connect())
      now.catch(() => (connected = undefined))
      return now
    },
    exited,
    mended,
    settle,
    end: () => over.resolve("ended"),
  }
}
