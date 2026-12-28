// The look over every theme: its text holds on what it is set on, over the
// brightest ink the field can put behind it, and its shaders get real colours.
import { describe, expect, it } from "vitest"
import { readFileSync } from "node:fs"
import { defaultThemes, dress, grounds, lookSheet } from "../domain/dress.ts"
import { FIELD_SURFACE } from "../domain/character.ts"
import {
  builtInThemes,
  contrast,
  FIELD,
  FIELD_SOAK,
  FIELD_WASH,
  FOOTER_LIFT,
  FOOTER_TIDE,
  fieldColours,
  fieldDim,
  legibleMuted,
  mix,
  paletteFrom,
  type ThemeDef,
  SIDE_TIDE,
  TIDE,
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

  it("keeps muted text readable over the field: in a chat or a terminal, and on a panel", () => {
    for (const theme of themes) {
      const u = theme.ui
      const dim = fieldDim(theme, theme.dim)
      const colours = fieldColours(theme)
      const solid = FIELD_SURFACE[theme.scheme]
      for (const ink of Object.values(colours)) {
        const page = mix(ink, u.panelBg, dim)
        const washed = mix(page, u.panelBg, FIELD_WASH)
        const says = `${theme.id} on ${ink}`
        expect(contrast(u.text, washed), says).toBeGreaterThanOrEqual(4.5)
        expect(contrast(legibleMuted(theme), washed), says).toBeGreaterThanOrEqual(3)
        for (const soaked of [colours["--fx-warm"]!, colours["--fx-cool"]!]) {
          const panel = mix(mix(page, u.panelBg, solid), soaked, FIELD_SOAK)
          expect(contrast(u.text, panel), says).toBeGreaterThanOrEqual(4.5)
          expect(
            contrast(legibleMuted(theme), panel),
            `${says}, a panel's corner`,
          ).toBeGreaterThanOrEqual(3)
        }
      }
    }
  })

  it("reads at AA in every word a page outside the app sets over the field", () => {
    for (const theme of Object.values(defaultThemes)) {
      const worn = dress(theme)
      for (const words of ["--text", "--muted", "--bad-words", "--good-words"])
        for (const ground of grounds(theme))
          expect(
            contrast(worn[words]!, ground),
            `${theme.id} ${words} on ${ground}`,
          ).toBeGreaterThanOrEqual(4.5)
    }
  })

  it("has the sheet the site and the linked page start with in step (bun run look)", () => {
    expect(readFileSync(`${import.meta.dirname}/look.css`, "utf8")).toBe(lookSheet())
  })

  it("keeps the header's and the footer's text readable over the tide's every ink", () => {
    for (const theme of themes)
      for (const ink of Object.values(fieldColours(theme))) {
        const under = mix(theme.ui.surfaceDim, ink, TIDE)
        const says = `${theme.id} on ${ink}`
        expect(contrast(theme.ui.text, under), says).toBeGreaterThanOrEqual(4.5)
        expect(contrast(legibleMuted(theme), under), says).toBeGreaterThanOrEqual(3)
        const foot = mix(theme.ui.surfaceDim, ink, TIDE * FOOTER_TIDE)
        for (const status of [theme.ui.red, theme.ui.yellow])
          expect(
            contrast(mix(theme.ui.text, status, FOOTER_LIFT), foot),
            `${says}, ${status} in the footer`,
          ).toBeGreaterThanOrEqual(3.5)
      }
  })

  it("keeps the sidebar's text readable over its glyphs, where they are solid", () => {
    for (const theme of themes) {
      const colours = fieldColours(theme)
      const [cool, warm, glow] = [
        colours["--fx-cool"]!,
        colours["--fx-warm"]!,
        colours["--fx-glow"]!,
      ]
      // On paper a glyph is never in the pale glow (Tide.ts).
      for (const glyph of theme.scheme === "light" ? [cool, warm] : [cool, warm, glow])
        for (const soaked of [cool, warm]) {
          const ground = mix(theme.ui.surfaceDim, soaked, FIELD_SOAK)
          const under = mix(ground, glyph, TIDE * SIDE_TIDE)
          expect(contrast(theme.ui.text, under), theme.id).toBeGreaterThanOrEqual(4.5)
          expect(contrast(legibleMuted(theme), under), theme.id).toBeGreaterThanOrEqual(3)
        }
    }
  })

  it("is the backdrop of throne's own themes, but for the one worn inside Claude", () => {
    for (const theme of builtInThemes)
      expect(theme.backdrop).toBe(theme.id.startsWith("anthropocentric") ? "none" : FIELD)
  })
})
