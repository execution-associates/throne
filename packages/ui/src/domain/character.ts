// How strongly a theme's surfaces take texture, and the film grain on them,
// drawn once per change.
import type { Texture } from "./themes.ts"

/** How strong each texture setting draws: Subtle is quiet, Full is throne's own. */
export const STRENGTH: Record<Texture, number> = { off: 0, subtle: 0.3, full: 0.8 }

/** How opaque a reading surface's plate is over the texture and the backdrop. */
export const PLATE = 0.95

/**
 * How opaque the surfaces (rail, bars, panels, the chat) are by default with
 * the backdrop across the whole window: solid, so what is read sits on one
 * plain material; Appearance's Surface opacity lets the backdrop through.
 * Terminals and other work areas have none: their text sits on the dimmed backdrop.
 */
export const SURFACE = 1

/**
 * Over the field, panels, cards and the composer are frosted sheets: how solid by default,
 * a little less on paper, where the ink behind is softer. The sidebar and bars stay solid.
 */
export const FIELD_SURFACE = { light: 0.49, dark: 0.55 } as const

/** How grainy the field is drawn at each texture setting. */
export const FIELD_GRAIN: Record<Texture, number> = { off: 0, subtle: 0.45, full: 0.8 }

const toURL = (canvas: HTMLCanvasElement): Promise<string> =>
  new Promise((resolve) =>
    canvas.toBlob((blob) => resolve(blob ? URL.createObjectURL(blob) : ""), "image/png"),
  )

/** A 256px tile of single-pixel specks: light and dark on a dark ground, dark only on paper. */
export const drawGrain = async (light: boolean, k: number): Promise<string> => {
  if (k === 0) return ""
  const size = 256
  const canvas = document.createElement("canvas")
  canvas.width = size
  canvas.height = size
  const ctx = canvas.getContext("2d")
  if (!ctx) return ""
  const img = ctx.createImageData(size, size)
  const amount = (light ? 0.05 : 0.075) * Math.max(k, 0.4)
  for (let i = 0; i < size * size; i++) {
    const g = (Math.random() - 0.5) * amount
    const v = light ? 0 : g > 0 ? 255 : 0
    img.data[i * 4] = v
    img.data[i * 4 + 1] = v
    img.data[i * 4 + 2] = v
    img.data[i * 4 + 3] = Math.abs(g) * 255
  }
  ctx.putImageData(img, 0, 0)
  return toURL(canvas)
}
