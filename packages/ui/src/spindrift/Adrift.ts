// Waiting, as Spindrift draws it: grains that have not settled into anything
// yet, drifting across the space the answer will fill. For a whole page or a
// dialog that is loading; a list keeps its skeleton rows (ui/Loading.ts).
import { Mount } from "effect/ui"
import type { Html } from "effect/ui/html"
import { Effect, Stream } from "effect"
import { adriftVertex, grainFragment } from "./glsl.ts"
import { addSurface, quality } from "./stage.ts"
import { onThemeChange, readTheme } from "./theme.ts"

const COUNT = 5000

const attach = (canvas: HTMLCanvasElement) => {
  let theme = readTheme(canvas)
  let born = 0
  let held: {
    readonly gl: WebGL2RenderingContext
    readonly generation: number
    readonly vao: WebGLVertexArrayObject | null
    readonly buffer: WebGLBuffer | null
  } | null = null
  const seeds = Float32Array.from({ length: COUNT * 2 }, Math.random)
  const handle = addSurface({
    canvas,
    fps: () => (quality() === "still" ? 0 : 60),
    draw: ({ dpr, generation, gl, height, now, program, width }) => {
      if (born === 0) born = now
      const still = quality() === "still"
      const { program: p, u } = program("adrift", adriftVertex, grainFragment)
      if (held?.generation !== generation) {
        const vao = gl.createVertexArray()
        gl.bindVertexArray(vao)
        const at = gl.getAttribLocation(p, "aSeed")
        const buffer = gl.createBuffer()
        gl.bindBuffer(gl.ARRAY_BUFFER, buffer)
        gl.bufferData(gl.ARRAY_BUFFER, seeds, gl.STATIC_DRAW)
        gl.enableVertexAttribArray(at)
        gl.vertexAttribPointer(at, 2, gl.FLOAT, false, 0, 0)
        held = { gl, generation, vao, buffer }
      }
      const size = dpr > 1 ? 1.15 : 1.35
      gl.useProgram(p)
      gl.enable(gl.BLEND)
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
      gl.uniform2f(u("uRes"), width, height)
      gl.uniform2f(u("uOff"), 0, 0)
      gl.uniform2f(u("uPlot"), width, height)
      gl.uniform1f(u("uP"), still ? 1 : Math.min(1, (now - born) / 1.2))
      gl.uniform1f(u("uT"), still ? 9 : now)
      gl.uniform1f(u("uDpr"), dpr)
      gl.uniform1f(u("uSize"), size)
      gl.uniform1f(u("uRound"), size * dpr > 3 ? 1 : 0)
      gl.uniform3fv(u("uCool"), theme.cool)
      gl.uniform3fv(u("uWarm"), theme.warm)
      gl.uniform3fv(u("uGlow"), theme.dark ? theme.glow : theme.core)
      gl.bindVertexArray(held.vao)
      gl.drawArrays(gl.POINTS, 0, COUNT)
      gl.bindVertexArray(null)
      gl.disable(gl.BLEND)
    },
  })
  const off = onThemeChange(canvas, () => {
    theme = readTheme(canvas)
    handle.invalidate()
  })
  return () => {
    off()
    handle.remove()
    // The context outlives this canvas: give back what it was lent. (A lost one ignores it.)
    held?.gl.deleteVertexArray(held.vao)
    held?.gl.deleteBuffer(held.buffer)
  }
}

/** The grains' drawing loop; a scene acknowledges it with `expectMount(DriftGrains())`. */
export const DriftGrains = Mount.makeStream("DriftGrains", {}, (canvas: HTMLCanvasElement) =>
  Stream.callback<never>(() =>
    Effect.acquireRelease(
      Effect.sync(() => attach(canvas)),
      (release) => Effect.sync(release),
    ),
  ),
)

export const Adrift = <M>(h: Html.H<M>) =>
  h.canvas.class("adrift").attr("aria-hidden", "true").onMount(DriftGrains())
