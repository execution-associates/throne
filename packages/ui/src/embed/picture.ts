// The panel as a picture, for Claude to see what the person sees. No script can
// photograph its own page, so this paints it again on a canvas, as the glass does for
// what is behind it (glass/vendor/dom-snapshot.ts). It goes back in the tool's
// answer and is kept nowhere.
//
// What a field holds is never painted, and a secret shown on the page
// (`data-secret`) is left out and covered.
import { drawDom } from "../glass/vendor/dom-snapshot.ts"

const hidden = "input[type=password],[data-secret]"
/** The widest a picture is, in pixels: enough to read by, small enough to send. */
const widest = 1280

export const differs =
  "It is painted again from the page, not photographed: text typed in fields, shadows, some icons and effects, and embedded frames are missing or plainer than on the person's screen, and text may wrap a little differently. Secrets are covered on purpose. Do not report those as faults without asking the person."

export const picture = async (): Promise<
  { readonly data: string; readonly width: number; readonly height: number } | undefined
> => {
  const root = document.querySelector(".app") ?? document.body
  const width = window.innerWidth
  const height = window.innerHeight
  if (width < 40 || height < 40) return undefined
  const scale = Math.min(window.devicePixelRatio || 1, widest / width, 2)
  const canvas = document.createElement("canvas")
  canvas.width = Math.round(width * scale)
  canvas.height = Math.round(height * scale)
  const ctx = canvas.getContext("2d")!
  let stale = false
  const paint = () => {
    stale = false
    ctx.setTransform(scale, 0, 0, scale, 0, 0)
    ctx.fillStyle = getComputedStyle(root).backgroundColor
    ctx.fillRect(0, 0, width, height)
    drawDom(ctx, root, {
      origin: { left: 0, top: 0 },
      region: { left: 0, top: 0, right: width, bottom: height },
      skip: (element) => element.matches(hidden),
      onStale: () => {
        stale = true
      },
    })
    ctx.fillStyle = "#808080"
    for (const element of root.querySelectorAll(hidden)) {
      const box = element.getBoundingClientRect()
      ctx.fillRect(box.left, box.top, box.width, box.height)
    }
  }
  paint()
  // Pictures the page shows are read once before they can be painted.
  for (let tries = 0; tries < 6; tries++) {
    await new Promise((resolve) => setTimeout(resolve, 200))
    if (stale) paint()
    else if (tries > 0) break
  }
  const url = canvas.toDataURL("image/jpeg", 0.85)
  return {
    data: url.slice(url.indexOf(",") + 1),
    width: canvas.width,
    height: canvas.height,
  }
}
