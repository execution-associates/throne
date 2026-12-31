// The app, on whichever machine is in front. The page's own `fetch`, `EventSource` and `WebSocket`
// go to that machine, so the app asks as it does on a page of one Throne. Another machine comes to
// the front by ending the app whole and starting it anew over that machine's way: nothing the app
// held of the one can reach the other, and the ways themselves stay open.
import { Router } from "effect/ui"
import { BrowserHost, BrowserRouter } from "effect/ui/html"
import { Effect, Fiber, Layer } from "effect"
import { App } from "../App.ts"
import { placeOn } from "../domain/machineId.ts"
import { hostedRoute } from "../linked/address.ts"
import { AppRoute } from "../routes.ts"
import { sendHeld } from "../shell/held.ts"
import { dropModalReports, modalLog } from "../shell/modalLog.ts"
import { setSwitch } from "./commands.ts"
import { setHearOutcome } from "./known.ts"
import { type Machines, setMachines, setSteady } from "./machines.ts"
import { type Seat, takeSeat } from "./seat.ts"

/** Starts the app on the machine in front, and again on each that comes there. */
export const runFront = (
  all: Machines,
  options: {
    readonly path?: (id: string) => string
    /** Told as another machine comes to the front. */
    readonly came?: (id: string) => void
  } = {},
) => {
  const native = {
    fetch: window.fetch.bind(window),
    EventSource: window.EventSource,
    WebSocket: window.WebSocket,
  }
  setMachines(all)
  const first = all.front()!.id
  let sitting: Seat | undefined
  const sit = (machine: string) => {
    sitting = takeSeat(all, machine, first, native)
    window.fetch = sitting.fetch
    window.EventSource = sitting.EventSource
    window.WebSocket = sitting.WebSocket
    setSteady({ machine, fetch: sitting.steady, over: sitting.over })
  }

  // A place is a machine's: `/agent/t1` is on each of them. So every step of the browser's history
  // says whose it is, and Back over a change of machine changes the machine too.
  const own = (state: unknown) => ({
    ...(state !== null && typeof state === "object" ? state : {}),
    throneMachine: all.front()?.id,
  })
  const whose = (state: unknown): string | undefined =>
    (state as { readonly throneMachine?: string } | null)?.throneMachine
  for (const name of ["pushState", "replaceState"] as const) {
    const plain = history[name].bind(history)
    history[name] = (state, unused, url) => plain(own(state), unused, url)
  }
  const here = () => location.hash.replace(/^#/, "")
  /** The machine that is to be in front once everything asked for is done. */
  let heading = first
  // Before the app's own, which would look for the place on the machine in front.
  window.addEventListener(
    "popstate",
    (event) => {
      // A browser-created hash entry can have no state. Its machine is still in the path.
      const route = options.path && hostedRoute(location.pathname)
      if (route === null) {
        event.stopImmediatePropagation()
        return location.reload()
      }
      const id =
        whose(event.state) ??
        (route?.slug
          ? all.list().find((one) => options.path?.(one.id) === location.pathname)?.id
          : undefined)
      if (id === undefined || id === heading) return
      event.stopImmediatePropagation()
      // One that can't be reached now, or is gone: Now of the machine in front, never its namesake.
      if (all.get(id)?.reach.at === "open") void bring(id, here())
      else void bring(heading, "/now")
    },
    { capture: true },
  )

  // One for the page: it follows the page's own events, whichever machine is in front.
  const log = modalLog()
  let app: Fiber.Fiber<unknown, unknown> | undefined
  const begin = () => {
    sit(all.front()!.id)
    const root = document.getElementById("app")!
    const props = Router.currentRoute(AppRoute).pipe(
      Effect.map((route) => ({ route, now: Date.now() })),
    )
    app = Effect.runFork(
      Layer.launch(
        BrowserHost.mount(App, props, root).pipe(
          Layer.provide(BrowserRouter.layerHash({ routes: AppRoute })),
          Layer.provide(log),
        ),
      ),
    )
  }
  let turn = Promise.resolve()
  const bring = (id: string, to: string, step = false) => {
    if (all.get(id)?.reach.at === "open") heading = id
    turn = turn
      .then(async () => {
        // Gone meanwhile: what is in front stays.
        if (all.get(id)?.reach.at !== "open") return void (heading = all.front()!.id)
        const change = (() => {
          try {
            // The old page is held as a picture until the new one is drawn: the sidebar, which both show
            // alike, never goes, and what is beside it comes in as grain (surfaces.css).
            return document.startViewTransition?.({
              update: () => go(id, to, step),
              types: ["machine"],
            })
          } catch {
            // A browser that knows transitions, but none with a type.
            return undefined
          }
        })()
        if (!change) return go(id, to, step)
        change.ready.catch(() => undefined)
        change.finished.catch(() => undefined)
        await change.updateCallbackDone
      })
      .catch(() => {
        // The app before is over and the next didn't start: the page begins anew, on this machine.
        if (!app) location.reload()
      })
    return turn
  }
  /** Until the app has drawn itself, or a second: nothing is painted meanwhile, so no frame tells. */
  const drawn = async () => {
    const root = document.getElementById("app")!
    for (const over = Date.now() + 1000; Date.now() < over;) {
      await new Promise((resolve) => setTimeout(resolve, 0))
      if (root.querySelector(".app .main")) return
    }
  }
  const go = async (id: string, to: string, step: boolean) => {
    // What waited for its Undo is done now, on its own machine: there is no Undo on the next.
    sendHeld()
    const before = app
    app = undefined
    sitting?.end()
    setHearOutcome(undefined)
    dropModalReports()
    if (before) await Effect.runPromise(Fiber.interrupt(before))
    document.getElementById("app")!.replaceChildren()
    all.bringForward(id)
    options.came?.(id)
    const path = options.path?.(id) ?? ""
    const place = placeOn(id, to.replace(/^#/, ""))
    history[step ? "pushState" : "replaceState"](null, "", `${path}#${place}`)
    begin()
    await drawn()
  }
  // Loaded anew at a place of a machine that isn't the one this begins with.
  const was = whose(history.state)
  if (was !== undefined && was !== all.front()?.id) history.replaceState(null, "", "#/now")
  // Nor is it one whose address names a machine, the one in front or another: loaded anew while that
  // was on its way to the front, say, or by a link that was copied.
  const place = here()
  if (place !== "" && placeOn(first, place) !== place)
    history.replaceState(history.state, "", `#${placeOn(first, place)}`)
  if (options.path) history.replaceState(history.state, "", location.href)
  setSwitch((id, to, step) => void bring(id, to, step))
  begin()
  return { bring, native }
}
