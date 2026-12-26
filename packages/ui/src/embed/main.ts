// The UI's entry inside Claude (claude.html): the same App as throne's own page
// (main.ts), over the connector instead of a connection of its own.
import "@xterm/xterm/css/xterm.css"
import "../app.css"
import { Router } from "@effect/ui"
import { BrowserHost, BrowserRouter } from "@effect/ui/html"
import { Effect, Layer } from "effect"
import { App } from "../App.ts"
import { followGlass } from "../glass/follow.ts"
import { AppRoute } from "../routes.ts"
import { followKeyboard } from "../ui/keyboard.ts"
import { longPressMenus } from "../ui/longPress.ts"
import { focusUnderOutsidePress } from "../ui/pressThrough.ts"
import { Bridge, Expired } from "./bridge.ts"
import { driver, reportPlace, viewTools } from "./drive.ts"
import { greet } from "./host.ts"
import { followLinks, outside } from "./links.ts"
import { followMedia } from "./media.ts"
import { bridgedEventSource, bridgedFetch, bridgedWebSocket } from "./shims.ts"

/** Words in place of the page, or over it. */
const say = (text: string) => {
  const note = document.getElementById("say")!
  note.textContent = text
  note.hidden = text === ""
}
const again = "This page has ended. Ask Claude to open throne again."

const faces = [
  ["Regular", "normal", "400"],
  ["Bold", "normal", "700"],
  ["Italic", "italic", "400"],
  ["BoldItalic", "italic", "700"],
] as const

/**
 * The interface's faces, asked for once the page is running: a stylesheet in its head
 * keeps the whole panel white until Google answers, however long that takes.
 */
const webFonts =
  "https://fonts.googleapis.com/css2?family=IBM+Plex+Sans:ital,wght@0,100..700;1,100..700&family=JetBrains+Mono:wght@100..800&family=Space+Grotesk:wght@300..700&family=Space+Mono:wght@400;700&display=swap"
const askForFonts = () => {
  const sheet = document.createElement("link")
  sheet.rel = "stylesheet"
  sheet.href = webFonts
  document.head.append(sheet)
}

/** The terminal's face, each cut fetched when a terminal first asks for it (fonts.css's, elsewhere). */
const followFonts = () => {
  const family = "JetBrainsMono Nerd Font"
  const native = document.fonts.load.bind(document.fonts)
  const asked = new Map<string, Promise<unknown>>()
  document.fonts.load = async (font, text) => {
    if (font.includes(family)) {
      const wanted = faces.filter(
        ([, style, weight]) =>
          style === (/\bitalic\b/.test(font) ? "italic" : "normal") &&
          (weight === "700") === /\b(?:[6-9]00|bold)\b/.test(font),
      )
      for (const [name, style, weight] of wanted) {
        const held =
          asked.get(name) ??
          fetch(`/fonts/JetBrainsMonoNerdFontMono-${name}.woff2?v=3.5.1`)
            .then((answer) => answer.arrayBuffer())
            .then((bytes) => new FontFace(family, bytes, { style, weight }).load())
            .then((face) => document.fonts.add(face))
            .catch(() => asked.delete(name))
        asked.set(name, held)
        await held
      }
    }
    return native(font, text)
  }
}

/** Why the page cannot be driven, as Claude is told it; "" once it can. */
let idle = "Throne's page is still opening. Try again in a few seconds."

const start = async () => {
  let bridge: Bridge | undefined
  const drive = driver(() =>
    bridge ? bridge.names() : Promise.reject(new Error("throne's page is not open yet")),
  )
  askForFonts()
  const opened = await greet({
    tools: viewTools,
    run: (name, args) => drive.run(name, args, idle),
  })
  if (!opened) {
    idle = "This page never got its ticket. Call open_throne again."
    return say("Ask Claude to open throne.")
  }
  const { ticket, path, origin } = opened
  ;(globalThis as { __throneInClaude?: boolean }).__throneInClaude = true
  // No service worker lives in Claude's sandbox: Settings says so, as for any browser without.
  Reflect.deleteProperty(window, "PushManager")
  bridge = new Bridge(ticket, () => {
    idle = "This page has ended. Call open_throne again."
    say(again)
  })
  window.fetch = bridgedFetch(bridge, window.fetch.bind(window)) as typeof fetch
  window.EventSource = bridgedEventSource(bridge) as unknown as typeof EventSource
  window.WebSocket = bridgedWebSocket(bridge, window.WebSocket)
  // The first answer says whether the ticket is still good (a conversation read again days later).
  for (;;) {
    try {
      await fetch("/api/agents/defaults")
      break
    } catch (error) {
      // The bridge has already said that the page has ended.
      if (error instanceof Expired) return
      // A page that embeds this one may not let it call `throne_app`, which only Claude's words tell.
      const why = error instanceof Error && error.message !== "" ? ` (${error.message})` : ""
      say(
        `Throne is not answering${why}. Trying again… If this is an artifact, it must declare both open_throne and throne_app.`,
      )
      await new Promise((resolve) => setTimeout(resolve, 3000))
    }
  }
  followFonts()
  followMedia((at) => outside(at ?? window.location.href, origin))
  followLinks(origin)
  history.replaceState(null, "", `#${path}`)
  say("")

  const id = new URL(path, "https://throne").searchParams.get("ask")
  const props = Router.currentRoute(AppRoute).pipe(
    Effect.map((route) => ({
      route,
      now: Date.now(),
      ...(id ? { openAsk: { id, in: "now" as const } } : {}),
    })),
  )
  const Main = BrowserHost.mount(App, props, document.getElementById("app")!).pipe(
    Layer.provide(BrowserRouter.layerHash({ routes: AppRoute })),
  )
  focusUnderOutsidePress()
  followKeyboard()
  longPressMenus()
  followGlass()
  Layer.launch(Main).pipe(Effect.runFork)
  idle = ""
  reportPlace()
  drive.warm()
}

void start().catch((error: unknown) => {
  idle = `Throne did not open: ${error instanceof Error ? error.message : String(error)}`
  say(idle)
})
