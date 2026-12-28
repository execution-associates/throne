// Throne as it is dressed for somebody who has set nothing: its two default themes over the field.
// The linked page's gate wears it, and the site's own pages do through look.css, which
// scripts/look.ts makes from here.
import { FIELD_SURFACE } from "./character.ts"
import {
  contrast,
  outro,
  FIELD_SOAK,
  FIELD_WASH,
  fieldColours,
  fieldDim,
  legibleMuted,
  mix,
  intro,
  type ThemeDef,
  themeVars,
} from "./themes.ts"

export const defaultThemes = { dark: outro, light: intro } as const

/** Everything a word can be set on: the dimmed field in each of its inks, and a panel over it. */
export const grounds = (theme: ThemeDef): ReadonlyArray<string> => {
  const colours = fieldColours(theme)
  const page = theme.ui.panelBg
  return Object.values(colours).flatMap((ink) => {
    const bare = mix(ink, page, fieldDim(theme, theme.dim))
    const panel = mix(bare, page, FIELD_SURFACE[theme.scheme])
    return [
      bare,
      panel,
      ...["--fx-warm", "--fx-cool"].map((soak) => mix(panel, colours[soak]!, FIELD_SOAK)),
    ]
  })
}

/** A colour of the theme's as words over the field: moved toward its text until it reads at 4.5:1. */
export const heldWords = (theme: ThemeDef, colour: string): string => {
  const under = grounds(theme)
  for (let t = 0; t < 1; t += 0.05) {
    const words = mix(colour, theme.ui.text, t)
    if (under.every((one) => contrast(words, one) >= 4.5)) return words
  }
  return theme.ui.text
}

export const dress = (theme: ThemeDef): Record<string, string> => {
  const dim = Math.round(fieldDim(theme, theme.dim) * 100)
  return {
    ...themeVars(theme),
    "--plate-a": `${Math.round(FIELD_SURFACE[theme.scheme] * 100)}%`,
    "--wash-a": `${Math.round(FIELD_WASH * 100)}%`,
    "--soak-a": `${Math.round(FIELD_SOAK * 100)}%`,
    "--scrim": `color-mix(in srgb, ${theme.ui.panelBg} ${dim}%, transparent)`,
    "--muted": heldWords(theme, legibleMuted(theme)),
    "--bad-words": heldWords(theme, theme.ui.red),
    "--good-words": heldWords(theme, theme.ui.teal),
  }
}

/** What a page that is not the app takes of it: no terminal's colours, no face it does not load. */
const kept = [
  "ink",
  "ink-deep",
  "panel",
  "fg",
  "text",
  "muted",
  "peach",
  "coral",
  "good",
  "warn",
  "bad-words",
  "good-words",
  "fx-ink",
  "fx-paper",
  "fx-core",
  "fx-cool",
  "fx-warm",
  "fx-glow",
  "scrim",
  "plate-a",
  "wash-a",
  "soak-a",
  "weight",
  "sans",
  "label",
  "r-control",
  "r-surface",
  "lines",
  "ring",
] as const

const rule = (scheme: "dark" | "light") => {
  const vars = dress(defaultThemes[scheme])
  return [
    `color-scheme: ${scheme === "light" ? "only light" : "dark"};`,
    ...kept.map((name) => `--t-${name}: ${vars[`--${name}`]};`),
  ]
}
const block = (selector: string, lines: ReadonlyArray<string>, indent = "") =>
  [`${indent}${selector} {`, ...lines.map((line) => `${indent}  ${line}`), `${indent}}`].join("\n")

/** look.css: the dress as custom properties, by the system's scheme or one named on the page. */
export const lookSheet =
  (): string => `/* Throne's default look, light and dark, for a page that is not the app: the linked page before
   its script runs, and the site's own pages. Made from the themes by \`bun run look\`
   (packages/ui/scripts/look.ts); never edited. */
${block(':root[data-look="throne"]', rule("dark"))}
@media (prefers-color-scheme: light) {
${block(':root[data-look="throne"]:not([data-theme="dark"])', rule("light"), "  ")}
}
${block(':root[data-look="throne"][data-theme="light"]', rule("light"))}
`
