// The desktop app's own page for machines behind a site (linked.html): the same App as throne's
// page (main.ts), bundled in the app, over the link instead of a connection of its own. Neither
// the site nor a machine serves any of its code.
import "@xterm/xterm/css/xterm.css"
import "../app.css"
import "../fonts.css"
import "./linked.css"
import { Router } from "effect/ui"
import { BrowserHost, BrowserRouter } from "effect/ui/html"
import { Effect, Layer } from "effect"
import { App } from "../App.ts"
import { linksToBrowser } from "../desktop.ts"
import { followMedia } from "../embed/media.ts"
import { bridgedEventSource, bridgedFetch, bridgedWebSocket } from "../embed/shims.ts"
import { AppRoute } from "../routes.ts"
import { atmosphere } from "../spindrift/atmosphere.ts"
import { modalLog } from "../shell/modalLog.ts"
import { followKeyboard } from "../ui/keyboard.ts"
import { longPressMenus } from "../ui/longPress.ts"
import { focusUnderOutsidePress } from "../ui/pressThrough.ts"
import { choose, cover, letAnotherIn, letAssistantIn, tapToOpen } from "./gate.ts"
import type { Host } from "./host.ts"
import { setLinkControls } from "./marker.ts"
import { Link } from "./wire.ts"

/** Throne's own faces and backdrops are the app's; the rest of its addresses are the machine's. */
const bundled = /^\/(?:fonts|wallpapers)\//

/** The machine this tab has open, for when it is loaded anew. */
const openKey = "throne-open-machine"

const mount = () => {
  const props = Router.currentRoute(AppRoute).pipe(
    Effect.map((route) => ({ route, now: Date.now() })),
  )
  const Main = BrowserHost.mount(App, props, document.getElementById("app")!).pipe(
    Layer.provide(BrowserRouter.layerHash({ routes: AppRoute })),
    Layer.provide(modalLog()),
  )
  focusUnderOutsidePress()
  followKeyboard()
  longPressMenus()
  linksToBrowser()
  Layer.launch(Main).pipe(Effect.runFork)
}

/** A file of the machine's, saved: its address is nothing a browser could go to. */
const followDownloads = () =>
  document.addEventListener(
    "click",
    (event) => {
      const anchor = (event.target as Element | null)?.closest?.("a[href]")
      if (!(anchor instanceof HTMLAnchorElement)) return
      const url = new URL(anchor.href)
      if (url.host !== location.host || !url.pathname.startsWith("/api/")) return
      event.preventDefault()
      event.stopPropagation()
      void fetch(url).then(async (answer) => {
        if (!answer.ok) return
        const save = document.createElement("a")
        save.href = URL.createObjectURL(await answer.blob())
        save.download = anchor.download || url.searchParams.get("path")?.split("/").at(-1) || "file"
        save.click()
        setTimeout(() => URL.revokeObjectURL(save.href), 60_000)
      })
    },
    true,
  )

/** Shows a machine's throne in this page, once the person has chosen and opened one. */
export const start = async (host: Host) => {
  ;(globalThis as { __throneLinked?: boolean }).__throneLinked = true
  Reflect.deleteProperty(window, "PushManager")
  atmosphere()
  // Where an assistant's sign-in sends the browser, to be let into a machine from here.
  const request = host.assistants && new URL(location.href).searchParams.get("request")
  if (request) return void (await letAssistantIn(host, request))
  const machine = await choose(host, sessionStorage.getItem(openKey))
  sessionStorage.setItem(openKey, machine.id)
  let opened = false
  const leave = () => {
    sessionStorage.removeItem(openKey)
    history.replaceState(null, "", location.pathname)
    location.reload()
  }
  const { prove } = host
  const link: Link = new Link(
    host.sessions(machine.id),
    (state) => {
      if (state.at === "open" && !opened) {
        opened = true
        if (!location.hash.startsWith("#/")) history.replaceState(null, "", "#/now")
        mount()
      }
      cover(state, machine, host, { opened, unlock: () => link.unlock(), leave })
    },
    Date.now,
    prove && ((asked) => tapToOpen(machine, () => prove(asked), leave)),
    host.tickets && {
      first: machine.ticket ?? (await host.tickets.take(machine.id).catch(() => undefined)),
      keep: (ticket) => void host.tickets!.keep(machine.id, ticket).catch(() => undefined),
      drop: () => void host.tickets!.drop(machine.id).catch(() => undefined),
    },
  )
  setLinkControls({
    name: host.name,
    invite: () => prove && letAnotherIn(link, prove),
    lock: () => link.lock(),
    times: () => link.times,
    setTimes: (times) => link.setTimes(times, prove),
    leave,
  })
  const bridge = {
    request: (request: Request) => link.request(request),
    open: (path: string, hear: Parameters<Link["listen"]>[1]) => link.listen(path, hear),
  }
  const native = window.fetch.bind(window)
  const asked = bridgedFetch(bridge, native)
  window.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input, location.href)
    // The way to the app itself (ipc://localhost), which has this page's host.
    if (url.protocol !== location.protocol) return native(input, init)
    if (url.host === location.host && bundled.test(url.pathname))
      return native(`${import.meta.env.BASE_URL}${url.pathname.slice(1)}${url.search}`, init)
    return asked(input, init)
  }) as typeof fetch
  window.EventSource = bridgedEventSource(bridge, window.EventSource)
  window.WebSocket = bridgedWebSocket(bridge, window.WebSocket)
  followMedia(() => "", "This page runs on the machine's own throne only.")
  followDownloads()
  for (const kind of ["pointerdown", "keydown", "wheel"] as const)
    window.addEventListener(kind, (event) => event.isTrusted && link.touch(), {
      capture: true,
      passive: true,
    })
  link.unlock()
}
