// The look over every theme: its text holds on what it is set on, over the
// brightest ink the field can put behind it, and its shaders get real colours.
import { describe, expect, it } from "vitest"
import {
  builtInThemes,
  contrast,
  FIELD,
  fieldColours,
  legibleMuted,
  mix,
  paletteFrom,
  type ThemeDef,
  wholeDim,
} from "../domain/themes.ts"

const made = (["light", "dark"] as const).flatMap((scheme) =>
  ["#febe75", "#2b6cb0", "#7a3f62"].map((accent): ThemeDef => ({
    ...builtInThemes[0]!,
    id: `${scheme}-${accent}`,
    scheme,
    ...paletteFrom(scheme, accent),
  })),
)
const themes = [...builtInThemes, ...made]

describe("the look", () => {
  it("gives the shaders five solid colours in every theme", () => {
    for (const theme of themes) {
      const colours = fieldColours(theme)
      expect(Object.keys(colours)).toEqual([
        "--fx-paper",
        "--fx-core",
        "--fx-cool",
        "--fx-warm",
        "--fx-glow",
      ])
      for (const one of Object.values(colours)) expect(one).toMatch(/^#[0-9a-f]{6}$/i)
    }
  })

  it("keeps text readable on solid surfaces, and on what is picked", () => {
    for (const theme of themes) {
      const u = theme.ui
      for (const ground of [u.panelBg, u.surfaceDim]) {
        expect(contrast(u.text, ground), `${theme.id} text`).toBeGreaterThanOrEqual(7)
        expect(contrast(legibleMuted(theme), ground), `${theme.id} muted`).toBeGreaterThanOrEqual(
          4.5,
        )
      }
    }
  })

  it("keeps a terminal's text readable over the field's brightest ink", () => {
    for (const theme of themes) {
      const u = theme.ui
      const dim = wholeDim(theme, theme.dim)
      for (const ink of Object.values(fieldColours(theme))) {
        // The scrim, then the wash under text set straight on the field (spindrift.css --wash).
        const under = mix(mix(ink, u.panelBg, dim), u.panelBg, 0.66)
        expect(contrast(u.text, under), `${theme.id} on ${ink}`).toBeGreaterThanOrEqual(7)
        expect(
          contrast(legibleMuted(theme), under),
          `${theme.id} on ${ink}`,
        ).toBeGreaterThanOrEqual(4.5)
      }
    }
  })

  it("is the backdrop of throne's own themes, but for the one worn inside Claude", () => {
    for (const theme of builtInThemes)
      expect(theme.backdrop).toBe(theme.id.startsWith("anthropocentric") ? "none" : FIELD)
  })
})
