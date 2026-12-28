// The living ground behind the app, after Spindrift's (src/spindrift/fx/Field.ts
// at 8e430d7): one canvas under everything, drawn in the theme's colours. It
// grows in as throne opens, then only drifts: `fps` frames a second, or not at
// all, when it is one settled picture that costs nothing.
import { Mount } from "effect/ui"
import type { Html } from "effect/ui/html"
import { Effect, Schema, Stream } from "effect"
import { drift } from "./glsl.ts"
import { addSurface, fullscreen, quality } from "./stage.ts"
import { css, onThemeChange, readTheme } from "./theme.ts"

const FieldArgs = Schema.Struct({
  /** How often the settled field moves; 0 holds it still. */
  fps: Schema.Number,
  /** How grainy it is, 0 to 1 (Appearance's Texture). */
  grain: Schema.Number,
  /** Whether it bends around the pointer while that moves. */
  pointer: Schema.Boolean,
})
type FieldArgs = typeof FieldArgs.Type

/** How fast it drifts, against Spindrift's own pace: slow enough to forget. */
const PACE = 0.35
/** Seconds the field takes to grow in, drawn at the screen's own rate. */
const ENTER = 2.2
/** Frames a second while the field answers the pointer, and how long after its last move (s). */
const ANSWER = 30
const LINGER = 0.9
export const phone = "(max-width: 859.98px)"

const attachField = (canvas: HTMLCanvasElement, initial: FieldArgs) => {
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
        : last - born < ENTER
          ? 60
          : pull.on > 0.01 || performance.now() / 1000 - pull.moved < LINGER
            ? ANSWER
            : args.fps,
    // Its grain is coarser than a pixel, so it is drawn at three quarters and scaled.
    scale: () => 0.75,
    fallback: () => {
      canvas.style.background = `radial-gradient(90% 70% at 60% 100%, ${css(theme.warm)}, ${css(theme.cool)} 45%, ${css(theme.paper)} 85%)`
    },
    draw: ({ dpr, gl, height, now, program, width }) => {
      const held = still()
      // One opened over the page is there at once, not grown in again.
      if (born === 0) born = "settled" in canvas.dataset ? now - ENTER : now
      const since = last === 0 ? 0 : Math.min(0.1, now - last)
      const wants = args.pointer && performance.now() / 1000 - pull.moved < LINGER ? 1 : 0
      pull.on += (wants - pull.on) * (1 - Math.exp(-since * (wants ? 5 : 1.6)))
      if (pull.on < 0.001) pull.on = 0
      const near = 1 - Math.exp(-since * 7)
      pull.x += (pull.toX - pull.x) * near
      pull.y += (pull.toY - pull.y) * near
      clock += last === 0 ? 0 : Math.min(0.1, now - last) * PACE
      last = now
      const { program: p, u } = program("field", fullscreen, drift)
      gl.useProgram(p)
      gl.disable(gl.BLEND)
      gl.uniform2f(u("uRes"), Math.round(width * dpr), Math.round(height * dpr))
      gl.uniform1f(u("uDpr"), dpr)
      gl.uniform1f(u("uT"), clock + 14)
      gl.uniform1f(u("uEnter"), held ? 1 : 1 - Math.pow(1 - Math.min(1, (now - born) / ENTER), 2.4))
      gl.uniform3fv(u("uPaper"), theme.paper)
      gl.uniform3fv(u("uCore"), theme.core)
      gl.uniform3fv(u("uCool"), theme.cool)
      gl.uniform3fv(u("uWarm"), theme.warm)
      gl.uniform3fv(u("uGlow"), theme.glow)
      gl.uniform1f(u("uDark"), theme.dark ? 1 : 0)
      gl.uniform1f(u("uDensity"), 1)
      gl.uniform1f(u("uGrain"), args.grain)
      gl.uniform1f(u("uCell"), 2)
      gl.uniform1f(u("uAngle"), 0)
      gl.uniform1i(u("uShape"), 0)
      gl.uniform3f(u("uPtr"), pull.x * dpr, (height - pull.y) * dpr, held ? 0 : pull.on)
      gl.drawArrays(gl.TRIANGLES, 0, 3)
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

/** Draws the field; a scene acknowledges it with `expectMount`. */
export const PaintField = Mount.makeStream(
  "PaintField",
  { args: FieldArgs.fields },
  (node: HTMLCanvasElement, args, changes) =>
    Stream.callback<never>(() =>
      Effect.gen(function* () {
        const field = yield* Effect.acquireRelease(
          Effect.sync(() => attachField(node, args)),
          (field) => Effect.sync(() => field.remove()),
        )
        yield* Stream.runForEach(changes, (next) => Effect.sync(() => field.update(next))).pipe(
          Effect.forkScoped,
        )
      }),
    ),
)

/**
 * The field under the whole window, with the scrim that keeps text on it readable;
 * `settled` for one more of it, under what opens over the page (a peek).
 */
export const Field = <M>(h: Html.H<M>, scrim: string, args: FieldArgs, settled = false) =>
  h.div
    .key("backdrop-field")
    .class("field-ground")
    .attr("aria-hidden", "true")
    .children(
      h.canvas
        .class("field-canvas")
        .attr("data-settled", settled ? "" : undefined)
        .onMount(PaintField(args)),
      h.div.style({ backgroundColor: scrim }),
    )
