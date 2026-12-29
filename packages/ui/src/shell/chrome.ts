// The browser's own chrome in the active theme's colour: the page root's
// background (what shows above the app, under an iPhone's status bar when
// throne is on the home screen, and past the ends of an overscroll) and the
// `theme-color` a browser tints its bar with. The theme's colours are set on
// `.app`, which the root cannot read, so this mirrors them up.
import { Mount } from "effect/ui"
import { Effect, Schema, Stream } from "effect"
import { request } from "../client.ts"
import { inClaude } from "../embed/marker.ts"
import { remembered, remember } from "../storage.ts"

/** This browser's stable id across reloads, so one screen's scheme change repaints only its agents. */
const screenKey = "throne.screen"
const kept = remembered(screenKey)
export const screenId =
  kept ??
  [...crypto.getRandomValues(new Uint32Array(4))]
    .map((n) => n.toString(16).padStart(8, "0"))
    .join("")
if (kept === null) remember(screenKey, screenId)

const paint = (color: string, scheme: string) => {
  const root = document.documentElement
  root.style.backgroundColor = color
  // `only`: a browser set to darken light pages leaves a light theme its own colours.
  root.style.colorScheme = scheme === "light" ? "only light" : scheme
  document.body.style.backgroundColor = color
  // The server's page carries one theme-color per scheme (server chrome.ts);
  // the theme on screen now is the one to show, whatever the scheme.
  const metas = [...document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')]
  if (metas.length === 0) {
    const meta = document.createElement("meta")
    meta.name = "theme-color"
    document.head.append(meta)
    metas.push(meta)
  }
  for (const meta of metas) {
    meta.removeAttribute("media")
    meta.content = color
  }
}

/**
 * Tells throne the scheme this screen shows, when it changes and when the
 * screen comes back to the front: Claude Code's theme follows the last one
 * reported (server claude-theme.ts). Best effort; a missed one is sent again.
 */
let shown: string | undefined
let soon: ReturnType<typeof setTimeout> | undefined
let said: Promise<unknown> = Promise.resolve()
const report = (scheme: string) => {
  if (scheme !== "light" && scheme !== "dark") return
  // Claude's light or dark is not the person's for their own agents' terminals.
  if (inClaude()) return
  shown = scheme
  // A page that opens is one and then the other within a moment. The last is what is told, and
  // never beside one before it: throne would keep whichever it was done with last.
  clearTimeout(soon)
  soon = setTimeout(() => {
    said = said.then(() =>
      request("POST", "/api/appearance/scheme", { scheme, screen: screenId }).catch(
        () => undefined,
      ),
    )
  }, 50)
}
const again = () => {
  if (document.visibilityState === "visible" && shown !== undefined) report(shown)
}

export const PaintChrome = Mount.makeStream(
  "PaintChrome",
  { args: { color: Schema.String, scheme: Schema.String } },
  (_node: HTMLElement, _args, changes) =>
    Stream.callback<never>(
      Effect.fnUntraced(function* () {
        // `changes` starts with the current args, then each new theme.
        yield* Stream.runForEach(changes, ({ color, scheme }) =>
          Effect.sync(() => {
            paint(color, scheme)
            if (scheme !== shown) report(scheme)
          }),
        ).pipe(Effect.forkScoped)
        yield* Effect.acquireRelease(
          Effect.sync(() => {
            window.addEventListener("focus", again)
            document.addEventListener("visibilitychange", again)
          }),
          () =>
            Effect.sync(() => {
              window.removeEventListener("focus", again)
              document.removeEventListener("visibilitychange", again)
            }),
        )
      }),
    ),
)
