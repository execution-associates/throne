// In the page scripts/look.ts opens: one settled picture of the field, without its grain, drawn at
// three times the size it is kept at so that what is left of the noise evens out.
import { drawField, START } from "../src/spindrift/paint.ts"
import { drawOnce } from "../src/spindrift/stage.ts"
import { themeOf } from "../src/spindrift/theme.ts"

const still = (colours: Record<string, string>, width: number, height: number): string => {
  const large = Object.assign(document.createElement("canvas"), {
    width: width * 3,
    height: height * 3,
  })
  drawOnce(large, (frame) =>
    drawField(
      frame,
      themeOf((name) => colours[name]!),
      {
        time: START,
        enter: 1,
        grain: 0,
        cell: 1,
        pointer: [0, 0, 0],
      },
    ),
  )
  const small = Object.assign(document.createElement("canvas"), { width, height })
  const ctx = small.getContext("2d")!
  ctx.imageSmoothingQuality = "high"
  ctx.drawImage(large, 0, 0, width, height)
  return small.toDataURL("image/webp", 0.82)
}
Object.assign(globalThis, { still })
