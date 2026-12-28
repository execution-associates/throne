// From Spindrift (github.com/execution-associates/spindrift, src/spindrift/fx/stage.ts at 8e430d7), less its preview quality.
// One WebGL2 context per document, shared by every effect on the page.
//
// Browsers cap live contexts (about 16 per tab, frames included), so an
// effect never owns one. It owns a plain 2D canvas; the stage draws it with
// the shared context and copies the pixels over. Three things follow:
//
// - a page can hold any number of effects;
// - a lost or released context leaves the last picture on screen;
// - nothing runs off screen, and an idle page holds no GPU context at all.

export type Quality = "full" | "still"

/** A frame that takes longer than this (ms), a few times running, is too slow to go on with. */
const SLOW = 24
let slow = false
let late = 0

// Read on first use: importing a component must work on a server and in tests.
let reduced: MediaQueryList | undefined

/**
 * `full`: everything moves. `still`: one settled picture, for prefers-reduced-motion and
 * for a machine that draws too slowly to spare the page the time (no GPU: a virtual
 * machine, a remote desktop).
 */
export const quality = (): Quality => {
  reduced ??= matchMedia("(prefers-reduced-motion: reduce)")
  if (reduced.matches || slow) return "still"
  return "full"
}

export interface Frame {
  readonly gl: WebGL2RenderingContext
  /** CSS pixels. */
  readonly width: number
  readonly height: number
  readonly dpr: number
  /** Seconds on the stage clock. */
  readonly now: number
  readonly generation: number
  program(name: string, vertex: string, fragment: string): Program
}

export interface Program {
  readonly program: WebGLProgram
  u(name: string): WebGLUniformLocation | null
}

export interface Surface {
  readonly canvas: HTMLCanvasElement
  /** Frames per second; 0 paints only when invalidated. */
  fps(): number
  /** Resolution multiplier on top of the device pixel ratio. */
  scale?(): number
  draw(frame: Frame): void
  /** Runs when no WebGL2 is available. */
  fallback?(): void
}

interface Entry {
  readonly surface: Surface
  readonly ctx: CanvasRenderingContext2D | null
  visible: boolean
  dirty: boolean
  last: number
  width: number
  height: number
}

export interface Handle {
  invalidate(): void
  remove(): void
}

const FULLSCREEN = `#version 300 es
void main(){ vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2); gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0); }`
export const fullscreen = FULLSCREEN

const entries = new Map<Element, Entry>()
let gl: WebGL2RenderingContext | null = null
let glCanvas: HTMLCanvasElement | null = null
let programs = new Map<string, Program>()
let generation = 0
let unavailable = false
let raf = 0
let idleSince = 0
let release = 0

const acquire = () => {
  if (gl && !gl.isContextLost()) return gl
  if (unavailable) return null
  glCanvas = document.createElement("canvas")
  glCanvas.width = glCanvas.height = 16
  gl = glCanvas.getContext("webgl2", {
    alpha: true,
    antialias: false,
    depth: false,
    stencil: false,
    premultipliedAlpha: true,
    preserveDrawingBuffer: false,
    powerPreference: "low-power",
  })
  programs = new Map()
  generation++
  if (!gl) {
    unavailable = true
    entries.forEach((e) => e.surface.fallback?.())
    return null
  }
  gl.getExtension("OES_standard_derivatives")
  glCanvas.addEventListener("webglcontextlost", (event) => {
    // The browser reclaimed it (too many frames alive). Pictures stay up;
    // the next visible frame asks for a fresh one.
    event.preventDefault()
    gl = null
    kick()
  })
  return gl
}

const dispose = () => {
  gl?.getExtension("WEBGL_lose_context")?.loseContext()
  gl = null
  glCanvas = null
  programs = new Map()
}

const compile = (g: WebGL2RenderingContext, type: number, source: string) => {
  const shader = g.createShader(type)!
  g.shaderSource(shader, source)
  g.compileShader(shader)
  if (!g.getShaderParameter(shader, g.COMPILE_STATUS) && !g.isContextLost()) {
    console.error("[spindrift]", g.getShaderInfoLog(shader))
  }
  return shader
}

const programFor =
  (g: WebGL2RenderingContext) =>
  (name: string, vertex: string, fragment: string): Program => {
    const hit = programs.get(name)
    if (hit) return hit
    const program = g.createProgram()!
    g.attachShader(program, compile(g, g.VERTEX_SHADER, vertex))
    g.attachShader(program, compile(g, g.FRAGMENT_SHADER, fragment))
    g.linkProgram(program)
    if (!g.getProgramParameter(program, g.LINK_STATUS) && !g.isContextLost()) {
      console.error(`[spindrift] ${name}:`, g.getProgramInfoLog(program))
    }
    const locations = new Map<string, WebGLUniformLocation | null>()
    const made: Program = {
      program,
      u: (key) => {
        if (!locations.has(key)) locations.set(key, g.getUniformLocation(program, key))
        return locations.get(key)!
      },
    }
    programs.set(name, made)
    return made
  }

const paint = (entry: Entry, now: number) => {
  const began = performance.now()
  const g = acquire()
  if (!g || !glCanvas || !entry.ctx) {
    // Every request to draw needs an answer, not only the first.
    if (unavailable) entry.surface.fallback?.()
    return
  }
  const dpr = Math.min(2, devicePixelRatio || 1) * (entry.surface.scale?.() ?? 1)
  const w = Math.max(1, Math.round(entry.width * dpr))
  const h = Math.max(1, Math.round(entry.height * dpr))
  // Grow only: resizing a drawing buffer is the expensive part.
  if (glCanvas.width < w) glCanvas.width = w
  if (glCanvas.height < h) glCanvas.height = h
  const { canvas } = entry.surface
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w
    canvas.height = h
  }
  g.viewport(0, 0, w, h)
  g.enable(g.SCISSOR_TEST)
  g.scissor(0, 0, w, h)
  g.clearColor(0, 0, 0, 0)
  g.clear(g.COLOR_BUFFER_BIT)
  entry.surface.draw({
    gl: g,
    width: entry.width,
    height: entry.height,
    dpr,
    now,
    generation,
    program: programFor(g),
  })
  if (g.isContextLost()) {
    entry.dirty = true
    return
  }
  entry.ctx.clearRect(0, 0, w, h)
  entry.ctx.drawImage(glCanvas, 0, glCanvas.height - h, w, h, 0, 0, w, h)
  // The first few include the shaders' compiling, so it takes several in a row.
  late = performance.now() - began > SLOW ? late + 1 : 0
  if (late >= 4 && !slow) {
    slow = true
    document.documentElement.dataset.fxHeld = ""
    entries.forEach((one) => {
      one.dirty = true
    })
  }
}

/** One picture on a context of its own, for a script that keeps it (scripts/look.ts). */
export const drawOnce = (
  canvas: HTMLCanvasElement,
  draw: (frame: Pick<Frame, "dpr" | "gl" | "height" | "program" | "width">) => void,
) => {
  const g = canvas.getContext("webgl2", { preserveDrawingBuffer: true })!
  programs = new Map()
  g.viewport(0, 0, canvas.width, canvas.height)
  draw({ gl: g, width: canvas.width, height: canvas.height, dpr: 1, program: programFor(g) })
}

const tick = (ms: number) => {
  raf = 0
  const now = ms / 1000
  let busy = false
  entries.forEach((entry) => {
    if (!entry.visible || entry.width === 0 || entry.height === 0) return
    const fps = entry.surface.fps()
    if (fps > 0) busy = true
    const due = fps > 0 && now - entry.last >= 1 / fps - 0.004
    if (entry.dirty || due) {
      entry.dirty = false
      entry.last = now
      paint(entry, now)
      if (entry.dirty) busy = true
    }
  })
  if (busy) {
    idleSince = 0
    raf = requestAnimationFrame(tick)
  } else {
    // Any repaint starts the wait again: a still page redrawn once must let go too.
    idleSince = now
    clearTimeout(release)
    // Give the context back once nothing has moved for a while.
    release = window.setTimeout(() => {
      if (raf === 0 && idleSince !== 0) dispose()
    }, 2500)
  }
}

const kick = () => {
  if (raf === 0) raf = requestAnimationFrame(tick)
}

const watchVisible = () =>
  new IntersectionObserver(
    (list) => {
      for (const { isIntersecting, target } of list) {
        const entry = entries.get(target)
        if (!entry) continue
        if (isIntersecting && !entry.visible) entry.dirty = true
        entry.visible = isIntersecting
      }
      kick()
    },
    { rootMargin: "40px" },
  )

const watchSize = () =>
  new ResizeObserver((list) => {
    for (const { contentRect, target } of list) {
      const entry = entries.get(target)
      if (!entry || (entry.width === contentRect.width && entry.height === contentRect.height))
        continue
      entry.width = contentRect.width
      entry.height = contentRect.height
      entry.dirty = true
    }
    kick()
  })

let seen: IntersectionObserver | undefined
let sized: ResizeObserver | undefined

export const addSurface = (surface: Surface): Handle => {
  seen ??= watchVisible()
  sized ??= watchSize()
  const entry: Entry = {
    surface,
    ctx: surface.canvas.getContext("2d"),
    visible: false,
    dirty: true,
    last: 0,
    width: 0,
    height: 0,
  }
  entries.set(surface.canvas, entry)
  seen.observe(surface.canvas)
  sized.observe(surface.canvas)
  if (unavailable) surface.fallback?.()
  return {
    invalidate: () => {
      entry.dirty = true
      kick()
    },
    remove: () => {
      seen?.unobserve(surface.canvas)
      sized?.unobserve(surface.canvas)
      entries.delete(surface.canvas)
    },
  }
}
