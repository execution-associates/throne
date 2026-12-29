import { afterEach, describe, expect, it, vi } from "vitest"
import {
  comboLabel,
  comboOf,
  defaultKeys,
  keysFor,
  rowsFor,
  takenBy,
  withShortcut,
} from "./shortcuts.ts"

const on = (platform: string) =>
  vi.spyOn(navigator, "platform", "get").mockReturnValue(platform as never)

const press = (key: string, held: Partial<Record<"ctrlKey" | "metaKey" | "shiftKey", true>>) =>
  comboOf({ key, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...held })

afterEach(() => vi.restoreAllMocks())

describe("shortcuts", () => {
  it("a Mac's are ⌘, Ctrl left to its text fields", () => {
    on("MacIntel")
    expect(defaultKeys("sidebar")).toBe("mod+b")
    expect(rowsFor("mod+b")).toEqual([
      { key: "b", ctrl: false, meta: true, alt: false, shift: false },
    ])
    expect(press("e", { metaKey: true })).toBe("mod+e")
    expect(press("e", { ctrlKey: true })).toBe("ctrl+e")
  })

  it("elsewhere they are Ctrl", () => {
    on("Linux x86_64")
    expect(rowsFor("mod+k")).toMatchObject([{ key: "k", ctrl: true, meta: false }])
  })

  it("a key the person chose beats a later default of the same key", () => {
    on("Linux x86_64")
    const chosen = { now: "mod+shift+p" }
    expect(keysFor("scratch-agent", chosen)).toBe("")
    expect(keysFor("now", chosen)).toBe("mod+shift+p")
    expect(keysFor("git-agent", chosen)).toBe("mod+shift+o")
  })

  it("a recorded + fires on the key that was pressed", () => {
    on("Linux x86_64")
    const combo = press("+", { ctrlKey: true, shiftKey: true })!
    expect(rowsFor(combo).map((row) => row.key)).toEqual(["+"])
    expect(comboLabel(combo)).toBe("⌘⇧+")
  })

  it("removing a key keeps another that has its default", () => {
    const chosen = { sidebar: "mod+i", terminal: "mod+shift+e" }
    const removed = withShortcut("terminal", "", chosen)
    expect(removed.next).toEqual({ sidebar: "mod+i", terminal: "" })
    expect(removed.taken).toEqual([])
    expect(withShortcut("terminal", null, { terminal: "" }).next).toEqual({})
  })

  it("a key kept for a shortcut there is not takes no key from another", () => {
    expect(keysFor("sidebar", { gone: "mod+b" })).toBe("mod+b")
  })

  it("a key that New task had taken goes back to its own shortcut", () => {
    const old = { "new-task": "mod+b", sidebar: "", now: "" }
    expect(keysFor("sidebar", old)).toBe("mod+b")
    expect(keysFor("now", old)).toBe("")
    expect(takenBy("terminal", { ...old, terminal: "mod+b" }).map((one) => one.id)).toEqual([
      "sidebar",
    ])
    // Taken away on purpose afterwards, it stays away.
    const { next } = withShortcut("sidebar", "", old)
    expect(next).toEqual({ now: "", sidebar: "" })
    expect(keysFor("sidebar", next)).toBe("")
  })

  it("finds a key taken on either platform", () => {
    on("Linux x86_64")
    // ⌃K recorded on a Mac is the palette's Ctrl+K elsewhere.
    expect(takenBy("now", { now: "ctrl+k" }).map((one) => one.id)).toEqual(["palette"])
  })
})
