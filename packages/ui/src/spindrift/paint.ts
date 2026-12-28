// The painter of the living ground (Field.ts), after Spindrift's (src/spindrift/fx/Field.ts at
// 8e430d7), with nothing of the app's in it: the linked page's gate and the site's own pages draw
// the same field with it (scripts/look.ts takes this file, glsl.ts, stage.ts and theme.ts to them).
import { drift } from "./glsl.ts"
import { addSurface, type Frame, fullscreen, quality } from "./stage.ts"
import { css, type FxTheme, onThemeChange, readTheme } from "./theme.ts"

export interface FieldArgs {
  /** How often the settled field moves; 0 holds it still. */
  readonly fps: number
  /** How grainy it is, 0 to 1 (Appearance's Texture). */
  readonly grain: number
  /** Whether it bends around the pointer while that moves. */
  readonly pointer: boolean
  /** Whether it is there at once, over a still of itself, rather than growing in. */
  readonly settled?: boolean
}

/** The moment of the drift it starts at, and the one a still of it holds. */
export const START = 14

/** One picture of the field. */
export const drawField = (
  { dpr, gl, height, program, width }: Pick<Frame, "dpr" | "gl" | "height" | "program" | "width">,
  theme: FxTheme,
  at: {
    readonly time: number
    readonly enter: number
    readonly grain: number
    readonly cell: number
    readonly pointer: readonly [x: number, y: number, strength: number]
  },
) => {
  const { program: p, u } = program("field", fullscreen, drift)
  gl.useProgram(p)
  gl.disable(gl.BLEND)
  gl.uniform2f(u("uRes"), Math.round(width * dpr), Math.round(height * dpr))
  gl.uniform1f(u("uDpr"), dpr)
  gl.uniform1f(u("uT"), at.time)
  gl.uniform1f(u("uEnter"), at.enter)
  gl.uniform3fv(u("uPaper"), theme.paper)
  gl.uniform3fv(u("uCore"), theme.core)
  gl.uniform3fv(u("uCool"), theme.cool)
  gl.uniform3fv(u("uWarm"), theme.warm)
  gl.uniform3fv(u("uGlow"), theme.glow)
  gl.uniform1f(u("uDark"), theme.dark ? 1 : 0)
  gl.uniform1f(u("uDensity"), 1)
  gl.uniform1f(u("uGrain"), at.grain)
  gl.uniform1f(u("uCell"), at.cell)
  gl.uniform1f(u("uAngle"), 0)
  gl.uniform1i(u("uShape"), 0)
  gl.uniform3f(u("uPtr"), ...at.pointer)
  gl.drawArrays(gl.TRIANGLES, 0, 3)
}

/** How fast it drifts, against Spindrift's own pace: slow enough to forget. */
const PACE = 0.35
/** Seconds the field takes to grow in, drawn at the screen's own rate. */
const ENTER = 2.2
/** Frames a second while the field answers the pointer, and how long after its last move (s). */
const ANSWER = 30
const LINGER = 0.9
export const phone = "(max-width: 859.98px)"

/** Keeps the field drawn on a canvas until it is removed. */
export const attachField = (canvas: HTMLCanvasElement, initial: FieldArgs) => {
  let args = initial
  let theme = readTheme(canvas)
  let born = 0
  let clock = 0
  let last = 0
  // Where the pointer is, followed a little behind, and how strongly the field bends to it.
  const pull = { x: 0, y: 0, toX: 0, toY: 0, on: 0, moved: -Infinity }
  const small = matchMedia(phone)
  const still = () => quality() === "still" || args.fps === 0 || small.matches

  const handle = addSurface({
    canvas,
    fps: () =>
      still()
        ? 0
        : last - born < ENTER && !args.settled
          ? 60
          : pull.on > 0.01 || performance.now() / 1000 - pull.moved < LINGER
            ? ANSWER
            : args.fps,
    // Its grain is coarser than a pixel, so it is drawn at three quarters and scaled.
    scale: () => 0.75,
    fallback: () => {
      canvas.style.background = `radial-gradient(90% 70% at 60% 100%, ${css(theme.warm)}, ${css(theme.cool)} 45%, ${css(theme.paper)} 85%)`
    },
    draw: (frame) => {
      const { dpr, height, now } = frame
      const held = still()
      if (born === 0) born = now
      const since = last === 0 ? 0 : Math.min(0.1, now - last)
      const wants = args.pointer && performance.now() / 1000 - pull.moved < LINGER ? 1 : 0
      pull.on += (wants - pull.on) * (1 - Math.exp(-since * (wants ? 5 : 1.6)))
      if (pull.on < 0.001) pull.on = 0
      const near = 1 - Math.exp(-since * 7)
      pull.x += (pull.toX - pull.x) * near
      pull.y += (pull.toY - pull.y) * near
      clock += last === 0 ? 0 : Math.min(0.1, now - last) * PACE
      last = now
      drawField(frame, theme, {
        time: clock + START,
        enter: held || args.settled ? 1 : 1 - Math.pow(1 - Math.min(1, (now - born) / ENTER), 2.4),
        grain: args.grain,
        cell: 2,
        pointer: [pull.x * dpr, (height - pull.y) * dpr, held ? 0 : pull.on],
      })
      canvas.dataset.painted = ""
    },
  })
  const again = () => handle.invalidate()
  // A finger has no hover: only a mouse or a pen bends the field.
  const move = (event: PointerEvent) => {
    if (event.pointerType === "touch" || !args.pointer || still()) return
    pull.toX = event.clientX
    pull.toY = event.clientY
    // It starts where the pointer is, never sweeping in from where it last was.
    if (pull.on < 0.01) {
      pull.x = event.clientX
      pull.y = event.clientY
    }
    pull.moved = performance.now() / 1000
  }
  window.addEventListener("pointermove", move, { passive: true })
  small.addEventListener("change", again)
  const off = onThemeChange(canvas, () => {
    theme = readTheme(canvas)
    again()
  })
  return {
    update: (next: FieldArgs) => {
      args = next
      again()
    },
    remove: () => {
      off()
      window.removeEventListener("pointermove", move)
      small.removeEventListener("change", again)
      handle.remove()
    },
  }
}
