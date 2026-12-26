import { expect, it } from "vitest"
import { contrast } from "../domain/themes.ts"
import { claudeTheme, dressed, followLook, hostColour, wear } from "./look.ts"

it("reads Claude's colours for a scheme, and only solid ones", () => {
  const pair = "light-dark(rgba(107, 107, 107, 1), rgba(164, 164, 164, 1))"
  expect(hostColour(pair, "light")).toBe("#6b6b6b")
  expect(hostColour(pair, "dark")).toBe("#a4a4a4")
  expect(hostColour("rgb(1 2 3)", "dark")).toBe("#010203")
  for (const none of ["light-dark(rgba(1, 1, 1, 0.4), rgba(2, 2, 2, 0.4))", "red", "", undefined])
    expect(hostColour(none, "light")).toBeUndefined()
})

it("takes Claude's colours and face, but none that would not read", () => {
  const theme = dressed("dark", {
    "--color-text-info": "light-dark(rgba(50, 102, 173, 1), rgba(128, 170, 221, 1))",
    "--color-text-danger": "rgba(40, 20, 20, 1)",
    "--color-background-secondary": "rgba(250, 250, 250, 1)",
    "--font-sans": "claude-face, sans-serif",
  })
  const own = dressed("dark", {})
  expect(theme.ui.blue).toBe("#80aadd")
  expect(theme.ui.red).toBe(own.ui.red)
  expect(theme.ui.surface0).toBe(own.ui.surface0)
  expect(theme.fonts.sans).toBe("claude-face, sans-serif")
  for (const on of ["light", "dark"] as const) {
    const { ui } = dressed(on, {})
    for (const ink of [
      ui.accent,
      ui.red,
      ui.yellow,
      ui.teal,
      ui.blue,
      ui.mauve,
      ui.peach,
      ui.subtext0,
    ])
      expect(contrast(ink, ui.surface0), `${on} ${ink}`).toBeGreaterThanOrEqual(4.5)
  }
})

it("turns with Claude, for whatever asks the browser", () => {
  followLook()
  const query = window.matchMedia("(prefers-color-scheme: dark)")
  const heard: boolean[] = []
  query.addEventListener("change", ({ matches }) => heard.push(matches))
  wear({ theme: "dark" })
  wear({ theme: "light" })
  wear({ styles: { variables: {} } })
  expect(heard.slice(-1)).toEqual([false])
  expect(query.matches).toBe(false)
  expect(claudeTheme("dark").id).toBe("anthropocentric")
  wear({ theme: "dark" })
  expect(claudeTheme("light").id).toBe("anthropocentric-dark")
  expect(document.documentElement.style.colorScheme).toBe("dark")
})
