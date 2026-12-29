// The machine that an app was started on, as all that the app asks goes there.
import { aimed } from "../domain/machineId.ts"
import { bridgedEventSource, bridgedFetch, bridgedWebSocket } from "../embed/shims.ts"
import type { Machines, Way } from "./machines.ts"

/** Throne's own faces and backdrops are the page's; the rest of its addresses are the machine's. */
const bundled = /^\/(?:fonts|wallpapers|shell|extension)\//

/** What is the person's and no machine's. */
const look = /^\/api\/(?:appearance|themes)(?:[/?]|$)/

/**
 * One app's own `fetch`, `EventSource` and `WebSocket`: to the machine it was started on, for as
 * long as anything of it lives. Nothing of it can reach the machine that comes after.
 */
export const takeSeat = (
  all: Machines,
  machine: string,
  /** The page's first machine. */
  first: string,
  native: {
    readonly fetch: typeof fetch
    readonly EventSource: typeof EventSource | undefined
    readonly WebSocket: typeof WebSocket
  },
) => {
  let over = false
  const { way } = all.get(machine)!
  const wayOf = (path: string): { readonly way: Way; readonly path: string } => {
    // The look is the person's, not a machine's: the page's first machine keeps it for all of them.
    const home = all.get(first)
    if (look.test(path) && home) {
      // Never another machine's in its place: that one's own look would be read, or written over.
      if (home.reach.at !== "open") throw new Error(`${home.name} keeps the look, and is away.`)
      return { way: home.way, path }
    }
    // A path that names something of another machine's goes there, in that machine's words (a peek).
    const to = aimed(path, undefined)
    if (to.machine === undefined) return { way, path }
    const other = all.get(to.machine)
    if (!other) throw new Error("That machine is no longer in this page.")
    return { way: other.way, path: to.path }
  }
  const bridge: Way = {
    request: (request) => {
      const { pathname, search } = new URL(request.url)
      const to = wayOf(pathname + search)
      return to.way.request(
        to.path === pathname + search
          ? request
          : new Request(new URL(to.path, location.href), request),
      )
    },
    open: (path, hear) => {
      try {
        const to = wayOf(path)
        return to.way.open(to.path, hear)
      } catch {
        // As a stream that was lost, which is tried again: never a fault of whoever opens it.
        const late = setTimeout(() => hear({ type: "close", code: 1006 }), 0)
        return { send: () => undefined, close: () => clearTimeout(late) }
      }
    },
  }
  const asked = bridgedFetch(bridge, native.fetch)
  const steady = ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input, location.href)
    // The way to the desktop app itself (ipc://localhost) has this page's host too.
    if (url.protocol !== location.protocol) return native.fetch(input, init)
    if (url.host === location.host && bundled.test(url.pathname))
      return native.fetch(`${import.meta.env.BASE_URL}${url.pathname.slice(1)}${url.search}`, init)
    return asked(input, init)
  }) as typeof fetch
  /** What comes for an app that is over is told to nobody: its next step would be the next machine's. */
  const held = async <A>(work: Promise<A>): Promise<A> => {
    const settled = await work.then(
      (value) => () => value,
      (error: unknown) => () => {
        throw error
      },
    )
    return over ? new Promise<A>(() => undefined) : settled()
  }
  return {
    steady,
    fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : input, location.href)
      // What isn't the machine's belongs to the page, which goes on: the desktop app's own calls
      // (ipc://localhost), over which every machine's link runs.
      if (url.protocol !== location.protocol || url.host !== location.host)
        return native.fetch(input, init)
      const answer = await held(steady(input, init))
      for (const read of ["json", "text", "blob", "arrayBuffer", "bytes", "formData"] as const) {
        const plain = (answer[read] as (() => Promise<unknown>) | undefined)?.bind(answer)
        if (plain) Object.defineProperty(answer, read, { value: () => held(plain()) })
      }
      return answer
    }) as typeof fetch,
    EventSource: bridgedEventSource(bridge, native.EventSource),
    WebSocket: bridgedWebSocket(bridge, native.WebSocket),
    end: () => void (over = true),
    over: () => over,
  }
}

export type Seat = ReturnType<typeof takeSeat>
