// The living ground behind the app, after Spindrift's (src/spindrift/fx/Field.ts
// at 8e430d7): one canvas under everything, drawn in the theme's colours. It
// grows in as throne opens, then only drifts: `fps` frames a second, or not at
// all, when it is one settled picture that costs nothing.
import { Mount } from "effect/ui"
import type { Html } from "effect/ui/html"
import { Effect, Schema, Stream } from "effect"
import { drift, pigment } from "./glsl.ts"
import { addSurface, fullscreen, quality } from "./stage.ts"
import { css, onThemeChange, readTheme } from "./theme.ts"

const FieldArgs = Schema.Struct({
  /** How often the settled field moves; 0 holds it still. */
  fps: Schema.Number,
  /** How grainy it is, 0 to 1 (Appearance's Texture). */
  grain: Schema.Number,
})
type FieldArgs = typeof FieldArgs.Type

const shaders = { pigment, drift }
/** Seconds the field takes to grow in, drawn at the screen's own rate. */
const ENTER = 2.2
const phone = "(max-width: 859.98px)"

const attachField = (canvas: HTMLCanvasElement, initial: FieldArgs) => {
  let args = initial
  let theme = readTheme(canvas)
  let born = 0
  let clock = 0
  let last = 0
  const small = matchMedia(phone)
  const still = () => quality() === "still" || args.fps === 0 || small.matches

  const handle = addSurface({
    canvas,
    fps: () => (still() ? 0 : last - born < ENTER ? 60 : args.fps),
    // Its grain is coarser than a pixel, so it is drawn at three quarters and scaled.
    scale: () => 0.75,
    fallback: () => {
      canvas.style.background = `radial-gradient(90% 70% at 60% 100%, ${css(theme.warm)}, ${css(theme.cool)} 45%, ${css(theme.paper)} 85%)`
    },
    draw: ({ dpr, gl, height, now, program, width }) => {
      const kind = theme.field
      const held = still()
      if (born === 0) born = now
      clock += last === 0 ? 0 : Math.min(0.1, now - last)
      last = now
      const { program: p, u } = program(`field-${kind}`, fullscreen, shaders[kind])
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
      gl.uniform1f(u("uCell"), kind === "drift" ? 2 : 1)
      gl.uniform1f(u("uAngle"), 0)
      gl.uniform1i(u("uShape"), 0)
      gl.uniform3f(u("uPtr"), 0, 0, 0)
      gl.drawArrays(gl.TRIANGLES, 0, 3)
      canvas.dataset.painted = ""
    },
  })
  const again = () => handle.invalidate()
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

/** The field under the whole window, with the scrim that keeps text on it readable. */
export const Field = <M>(h: Html.H<M>, scrim: string, args: FieldArgs) =>
  h.div
    .key("backdrop-field")
    .class("field-ground")
    .attr("aria-hidden", "true")
    .children(
      h.canvas.class("field-canvas").onMount(PaintField(args)),
      h.div.style({ backgroundColor: scrim }),
    )
