// The water in the window's frame. The sidebar has glyphs (glsl.ts `glyphs`), after
// Spindrift's raster. The tide is in the window's header and footer, behind what they say, as on EXA's website:
// the field's own current (glsl.ts `drift`), rolling level instead of slanting. Its
// canvas is far taller than the bar, which shows a slice of it, so the swells keep their
// size. A bar holds a bare canvas (`Tide`), and one mount at the
// app's root (`PaintWater`) draws every one on screen, so a view with a header has nothing
// to start or stop.
import { Mount } from "effect/ui"
import type { Html } from "effect/ui/html"
import { Effect, Schema, Stream } from "effect"
import { phone } from "./Field.ts"
import { drift, glyphs } from "./glsl.ts"
import { addSurface, fullscreen, type Handle, quality } from "./stage.ts"
import { onThemeChange, readTheme } from "./theme.ts"

/** How fast it rolls, as the field drifts. */
const PACE = 0.35
/** Seconds it takes to come in, once: a view opened later finds it already there. */
const ENTER = 2.2
let born = 0

const attachOne = (canvas: HTMLCanvasElement, rate: () => number): Handle => {
  let theme = readTheme(canvas)
  const still = () => quality() === "still" || rate() === 0
  const side = canvas.classList.contains("side-water")
  const handle = addSurface({
    canvas,
    fps: () => (still() ? 0 : rate()),
    scale: () => (side ? 1 : 0.75),
    draw: ({ dpr, gl, height, now, program, width }) => {
      if (born === 0) born = now
      const { program: p, u } = side
        ? program("glyphs", fullscreen, glyphs)
        : program("field", fullscreen, drift)
      gl.useProgram(p)
      gl.disable(gl.BLEND)
      gl.uniform2f(u("uRes"), Math.round(width * dpr), Math.round(height * dpr))
      gl.uniform1f(u("uDpr"), dpr)
      // The page's clock, so the next view's header goes on where this one's was.
      gl.uniform1f(u("uT"), still() ? 14 : now * PACE + 14)
      gl.uniform1f(u("uEnter"), still() ? 1 : Math.min(1, (now - born) / ENTER))
      gl.uniform3fv(u("uPaper"), theme.paper)
      gl.uniform3fv(u("uCore"), theme.core)
      gl.uniform3fv(u("uCool"), theme.cool)
      gl.uniform3fv(u("uWarm"), theme.warm)
      // A glyph on paper is never in the pale glow: there, strong means dark.
      gl.uniform3fv(u("uGlow"), side && !theme.dark ? theme.warm : theme.glow)
      gl.uniform1f(u("uDark"), theme.dark ? 1 : 0)
      gl.uniform1f(u("uDensity"), 1)
      gl.uniform1f(u("uGrain"), side ? 0.35 : 0.7)
      gl.uniform1f(u("uCell"), side ? 8 : 2)
      gl.uniform1f(u("uAngle"), 0)
      gl.uniform1i(u("uShape"), 2)
      gl.uniform3f(u("uPtr"), 0, 0, 0)
      gl.drawArrays(gl.TRIANGLES, 0, 3)
      canvas.dataset.painted = ""
    },
  })
  const off = onThemeChange(canvas, () => {
    theme = readTheme(canvas)
    handle.invalidate()
  })
  return {
    invalidate: handle.invalidate,
    remove: () => {
      off()
      handle.remove()
    },
  }
}

/** Draws the water in the sidebar and every bar under `root` as bars come and go, `rate()` frames a second. */
const attachWater = (root: Element, rate: () => number): Handle => {
  const bars = root.getElementsByClassName("water")
  const drawn = new Map<Element, Handle>()
  const match = () => {
    for (const [canvas, handle] of drawn)
      if (!root.contains(canvas)) {
        handle.remove()
        drawn.delete(canvas)
      }
    for (const canvas of bars)
      if (!drawn.has(canvas)) drawn.set(canvas, attachOne(canvas as HTMLCanvasElement, rate))
  }
  const watch = new MutationObserver(match)
  watch.observe(root, { childList: true, subtree: true })
  match()
  return {
    invalidate: () => drawn.forEach((handle) => handle.invalidate()),
    remove: () => {
      watch.disconnect()
      drawn.forEach((handle) => handle.remove())
      drawn.clear()
    },
  }
}

/** Draws the water in the sidebar and every bar, `fps` frames a second; 0, and a phone, hold it still. */
export const PaintWater = Mount.makeStream(
  "PaintWater",
  { args: { fps: Schema.Number } },
  (node: HTMLElement, args, changes) =>
    Stream.callback<never>(() =>
      Effect.gen(function* () {
        const root = node.closest(".app")
        if (!root) return
        let fps = args.fps
        const small = matchMedia(phone)
        const tides = yield* Effect.acquireRelease(
          Effect.sync(() => attachWater(root, () => (small.matches ? 0 : fps))),
          (tides) => Effect.sync(() => tides.remove()),
        )
        yield* Stream.runForEach(changes, (next) =>
          Effect.sync(() => {
            fps = next.fps
            tides.invalidate()
          }),
        ).pipe(Effect.forkScoped)
      }),
    ),
)

/** The tide behind a bar's contents: the bar is `isolate`, so it stays between them and its ground. */
export const Tide = <M>(h: Html.H<M>) =>
  h.div
    .key("tide")
    .class("tide")
    .attr("aria-hidden", "true")
    .children(h.canvas.class("water tide-water"))

/** The sidebar's glyphs, behind its rows. */
export const SideWater = <M>(h: Html.H<M>) =>
  h.canvas.key("side-water").class("water side-water").attr("aria-hidden", "true")
