// The bridge from throne's theme to the shaders, after Spindrift's
// (src/spindrift/fx/theme.ts at 8e430d7). Every colour an effect reads is a
// registered <color> custom property (spindrift.css) that `themeVars` sets on
// .app, so a theme restyles the shaders exactly as it restyles a button.

export type Rgb = readonly [number, number, number]

export interface FxTheme {
  readonly paper: Rgb
  readonly core: Rgb
  readonly cool: Rgb
  readonly warm: Rgb
  readonly glow: Rgb
  readonly dark: boolean
}

let probe: CanvasRenderingContext2D | null = null
const cache = new Map<string, Rgb>()

const parseColor = (css: string): Rgb => {
  const hit = cache.get(css)
  if (hit) return hit
  probe ??= Object.assign(document.createElement("canvas"), { width: 1, height: 1 }).getContext(
    "2d",
    { willReadFrequently: true },
  )
  if (!probe) return [0.5, 0.5, 0.5]
  probe.clearRect(0, 0, 1, 1)
  probe.fillStyle = "#808080"
  probe.fillStyle = css
  probe.fillRect(0, 0, 1, 1)
  const [r = 0, g = 0, b = 0] = probe.getImageData(0, 0, 1, 1).data
  const rgb: Rgb = [r / 255, g / 255, b / 255]
  cache.set(css, rgb)
  return rgb
}

export const css = ([r, g, b]: Rgb) =>
  `rgb(${Math.round(r * 255)} ${Math.round(g * 255)} ${Math.round(b * 255)})`

/** The shaders' colours, from whatever holds them by name. */
export const themeOf = (value: (name: string) => string): FxTheme => {
  const c = (name: string) => parseColor(value(name).trim())
  const paper = c("--fx-paper")
  const dark = paper[0] * 0.3 + paper[1] * 0.6 + paper[2] * 0.1 < 0.45
  return {
    paper,
    core: c("--fx-core"),
    cool: c("--fx-cool"),
    warm: c("--fx-warm"),
    glow: c("--fx-glow"),
    dark,
  }
}

export const readTheme = (node: Element): FxTheme => {
  const style = getComputedStyle(node)
  return themeOf((name) => style.getPropertyValue(name))
}

/**
 * Hears when the theme or the motion setting changes. A theme is the
 * attributes and the inline style of the app's root, so only that one element
 * is watched, never the tree under it.
 */
export const onThemeChange = (node: Element, changed: () => void) => {
  // Two frames, so the attributes' new styles are in.
  const fire = () => void requestAnimationFrame(() => requestAnimationFrame(changed))
  const root = node.closest(".app")
  const watch = new MutationObserver(fire)
  if (root)
    watch.observe(root, {
      attributes: true,
      attributeFilter: ["data-theme", "data-scheme", "style"],
    })
  const reduced = matchMedia("(prefers-reduced-motion: reduce)")
  reduced.addEventListener("change", fire)
  // Outside the app the colours are a stylesheet's, by the system's scheme (look.css).
  const light = matchMedia("(prefers-color-scheme: light)")
  if (!root) light.addEventListener("change", fire)
  return () => {
    watch.disconnect()
    light.removeEventListener("change", fire)
    reduced.removeEventListener("change", fire)
  }
}
