// The tide in the window's header and footer (glsl.ts `tide`), behind what they say:
// after Spindrift's raster field, in the theme's colours. A bar holds a bare canvas
// (`Tide`), and the backdrop's field (Field.ts), one for the whole window, draws every
// one on screen, so a view with a header has nothing to start or stop.
import type { Html } from "effect/ui/html"
import { tide } from "./glsl.ts"
import { addSurface, fullscreen, type Handle, quality } from "./stage.ts"
import { onThemeChange, readTheme } from "./theme.ts"

/** Seconds it takes to come in. */
const ENTER = 1.6
/** A glyph's cell, in CSS pixels: about five rows to a bar. */
const CELL = 8

const attachTide = (canvas: HTMLCanvasElement, rate: () => number): Handle => {
  let theme = readTheme(canvas)
  let born = 0
  const still = () => quality() === "still" || rate() === 0
  const handle = addSurface({
    canvas,
    fps: () => (still() ? 0 : rate()),
    draw: ({ dpr, gl, height, now, program, width }) => {
      if (born === 0) born = now
      const { program: p, u } = program("tide", fullscreen, tide)
      const { left, bottom } = canvas.getBoundingClientRect()
      gl.useProgram(p)
      gl.disable(gl.BLEND)
      gl.uniform2f(u("uRes"), Math.round(width * dpr), Math.round(height * dpr))
      gl.uniform2f(u("uAt"), left, innerHeight - bottom)
      gl.uniform1f(u("uDpr"), dpr)
      // The page's clock, so every bar is at the same moment of the same sea.
      gl.uniform1f(u("uT"), still() ? 14 : now * 0.6)
      gl.uniform1f(u("uEnter"), still() ? 1 : Math.min(1, (now - born) / ENTER))
      gl.uniform3fv(u("uCool"), theme.cool)
      gl.uniform3fv(u("uWarm"), theme.warm)
      // On paper, strong means dark.
      gl.uniform3fv(u("uGlow"), theme.dark ? theme.glow : theme.warm)
      gl.uniform1f(u("uDensity"), 1)
      gl.uniform1f(u("uGrain"), 0.35)
      gl.uniform1f(u("uCell"), CELL)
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

/** Draws the tide in every bar under `root` as bars come and go, `rate()` frames a second. */
export const attachTides = (root: Element, rate: () => number): Handle => {
  const bars = root.getElementsByClassName("tide")
  const drawn = new Map<Element, Handle>()
  const match = () => {
    for (const [canvas, handle] of drawn)
      if (!root.contains(canvas)) {
        handle.remove()
        drawn.delete(canvas)
      }
    for (const canvas of bars)
      if (!drawn.has(canvas)) drawn.set(canvas, attachTide(canvas as HTMLCanvasElement, rate))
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

/** The tide behind a bar's contents: the bar is `isolate`, so it stays between them and its ground. */
export const Tide = <M>(h: Html.H<M>) =>
  h.canvas.key("tide").class("tide").attr("aria-hidden", "true")
