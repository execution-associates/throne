// The page's side of the Linux in this browser (worker.ts), with herdr-core in it. It is loaded when
// somebody first opens a terminal.
//
// It runs on one processor. The page needn't be isolated from other origins for that: only several
// processors and shared memory would ask for it, and it would cost the page its sign-in windows and
// the frames of agents' pages.
import { Hc } from "./hc.ts"
import { unreadable } from "./says.ts"
import type { Asked, Begin, Heard } from "./worker.ts"

export interface Linux {
  /** Its herdr-core, connected; another one when that one was ended. */
  readonly hc: () => Promise<Hc>
  readonly exited: Promise<string>
  /** Everything written so far is on the browser's disk after this. */
  readonly settle: () => Promise<unknown>
  /** Ends it as it stands, now: nothing of it is left but its sealed disk. */
  readonly end: () => void
}

export const cannot =
  "This browser can't run the shell. It needs a current Chrome or Edge (137), Firefox (153) or Safari (27)."

export async function startLinux(options: Begin): Promise<Linux> {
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
    else if ("failed" in data) begun.reject(new Error(data.failed))
    else if ("over" in data) over.resolve(data.over)
    else {
      settling.get(data.settled)?.()
      settling.delete(data.settled)
    }
  })
  worker.addEventListener("error", (event) => {
    event.preventDefault()
    begun.reject(new Error(event.message || "the shell could not be started"))
  })
  void over.promise.then(() => begun.reject(new Error("Linux has stopped.")))
  ask({ begin: { ...options, files: new URL(options.files, location.href).href } })
  try {
    await begun.promise
  } catch (error) {
    worker.terminate()
    throw error
  }

  let alive = true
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
    await hc.hello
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
    settle: () =>
      new Promise<void>((done) => {
        settling.set(++settles, done)
        ask({ settle: settles })
      }),
    end: () => over.resolve("ended"),
  }
}
