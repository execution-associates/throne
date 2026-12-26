// How throne looks inside Claude: always its theme made for there, Anthropocentric, in
// the version, faces and colours Claude sends (its MCP Apps host context), and never the
// theme the person chose for throne's own page. Claude says so as the panel opens and
// again whenever it changes. What it does not send, or sends unreadably, is the theme's own.
import { anthropocentric, contrast, type ThemeDef } from "../domain/themes.ts"

export interface HostContext {
  readonly theme?: string
  readonly styles?: {
    readonly variables?: Readonly<Record<string, string | undefined>>
    readonly css?: { readonly fonts?: string }
  }
}
type Scheme = ThemeDef["scheme"]

let scheme: Scheme | undefined
let variables: Readonly<Record<string, string | undefined>> = {}
let worn: Partial<Record<Scheme, ThemeDef>> = {}
const watching = new Set<() => void>()

/** One of Claude's colours on a scheme, `light-dark(rgba(…), rgba(…))`, when it is solid. */
export const hostColour = (value: string | undefined, on: Scheme): string | undefined => {
  const both = [
    ...(value ?? "").matchAll(/rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)(?:[\s,/]+([\d.]+))?\s*\)/g),
  ]
  const one =
    both.length === 2 && value!.includes("light-dark(") ? both[on === "light" ? 0 : 1] : both[0]
  if (!one || (one[4] !== undefined && Number(one[4]) < 1)) return undefined
  const [r, g, b] = [one[1], one[2], one[3]].map(Number) as [number, number, number]
  return r > 255 || g > 255 || b > 255
    ? undefined
    : `#${[r, g, b].map((part) => part.toString(16).padStart(2, "0")).join("")}`
}

/** The theme's roles Claude has a colour for, on each scheme, with the contrast each needs on the page. */
const roles: ReadonlyArray<
  readonly [keyof ThemeDef["ui"], light: string, dark: string, needs: number]
> = [
  ["surface0", "background-tertiary", "background-secondary", 0],
  ["surface1", "background-secondary", "background-primary", 0],
  ["text", "text-primary", "text-primary", 7],
  ["subtext0", "text-tertiary", "text-tertiary", 4.5],
  ["blue", "text-info", "text-info", 4.5],
  ["red", "border-danger", "text-danger", 4.5],
  ["yellow", "border-warning", "text-warning", 4.5],
  ["teal", "border-success", "text-success", 4.5],
  ["green", "border-success", "text-success", 4.5],
]

/** The theme for a scheme as Claude's own colours and faces have it. */
export const dressed = (
  on: Scheme,
  from: Readonly<Record<string, string | undefined>>,
): ThemeDef => {
  const theme = anthropocentric[on]
  const ui = { ...theme.ui }
  for (const [role, light, dark, needs] of roles) {
    const colour = hostColour(from[`--color-${on === "light" ? light : dark}`], on)
    // A surface stays one that its text reads on; an ink, one that reads on the page.
    if (!colour) continue
    if (needs === 0 ? contrast(theme.ui.text, colour) >= 7 : contrast(colour, ui.panelBg) >= needs)
      ui[role] = colour
  }
  const sans = from["--font-sans"] ?? theme.fonts.sans
  const mono = from["--font-mono"] ?? theme.fonts.mono
  return { ...theme, ui, fonts: { sans, mono, label: sans, display: sans } }
}

/** The theme on screen inside Claude. `device`: the scheme to go by until Claude names one. */
export const claudeTheme = (device: Scheme): ThemeDef => {
  const on = scheme ?? device
  return (worn[on] ??= dressed(on, variables))
}

const systemDark = "(prefers-color-scheme: dark)"
const native = window.matchMedia.bind(window)

/** Whether Claude is dark, for whatever asks the browser: the App, its glass, its orb. */
const hostQuery = () => {
  const target = new EventTarget() as EventTarget & Record<string, unknown>
  const device = native(systemDark)
  const dark = () => (scheme === undefined ? device.matches : scheme === "dark")
  Object.defineProperty(target, "matches", { get: dark })
  let was = dark()
  const tell = () => {
    if (dark() === was) return
    was = dark()
    target.dispatchEvent(new MediaQueryListEvent("change", { matches: was, media: systemDark }))
  }
  watching.add(tell)
  device.addEventListener("change", tell)
  return Object.assign(target, { media: systemDark, onchange: null }) as unknown as MediaQueryList
}

/** The panel's ground, and the words shown before throne is: no other theme's shows through. */
const ground = () => {
  const { ui, scheme: on, fonts } = claudeTheme(native(systemDark).matches ? "dark" : "light")
  const root = document.documentElement
  root.style.colorScheme = on
  root.style.backgroundColor = ui.panelBg
  root.style.color = ui.text
  root.style.fontFamily = fonts.sans
}

/** Takes what Claude says of its look: all of it at first, then what changed. */
export const wear = (context: HostContext | undefined): void => {
  if (context?.theme === "light" || context?.theme === "dark") scheme = context.theme
  if (context?.styles?.variables) {
    variables = { ...variables, ...context.styles.variables }
    worn = {}
  }
  const faces = context?.styles?.css?.fonts
  if (faces) {
    // Claude's own faces, from its own address, which it lets the panel load.
    let sheet = document.getElementById("claude-faces")
    if (!sheet) {
      sheet = document.createElement("style")
      sheet.id = "claude-faces"
      document.head.append(sheet)
    }
    sheet.textContent = faces
  }
  ground()
  for (const tell of watching) tell()
}

/** From here on the page's light or dark is Claude's. */
export const followLook = (): void => {
  const query = hostQuery()
  window.matchMedia = (asked) => (asked === systemDark ? query : native(asked))
  ground()
}
