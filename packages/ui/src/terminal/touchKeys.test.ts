import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from "vitest"
import { createTerminal } from "./createTerminal.ts"
import {
  dockKeys,
  noModifiers,
  offerDock,
  offerTerminal,
  pressOn,
  spent,
  type TerminalReach,
  terminalAt,
  turned,
} from "./touchKeys.ts"

test("a modifier is held for one key, then locked, then let go", () => {
  expect(turned("off")).toBe("once")
  expect(turned("once")).toBe("locked")
  expect(turned("locked")).toBe("off")
  expect(spent("once")).toBe("off")
  expect(spent("locked")).toBe("locked")
})

test("only keys that are safe to press twice repeat", () => {
  const repeating = Object.entries(dockKeys).flatMap(([id, key]) => ("repeats" in key ? [id] : []))
  expect(repeating.toSorted()).toEqual(
    ["backspace", "down", "left", "pagedown", "pageup", "right", "up"].toSorted(),
  )
})

describe("a dock key as xterm writes it for the program", () => {
  // happy-dom draws nothing, so it measures no glyph.
  beforeAll(() => {
    vi.stubGlobal(
      "OffscreenCanvas",
      class {
        getContext() {
          return { measureText: () => ({ width: 8 }) }
        }
      },
    )
  })
  afterAll(() => {
    vi.unstubAllGlobals()
  })
  const open: Array<() => void> = []
  afterEach(() => {
    for (const close of open.splice(0)) close()
  })
  const terminal = async (modes: string) => {
    const term = createTerminal({
      cols: 40,
      rows: 5,
      vtExtensions: { kittyKeyboard: true },
      macOptionIsMeta: true,
    })
    const host = document.body.appendChild(document.createElement("div"))
    term.open(host)
    open.push(() => {
      term.dispose()
      host.remove()
    })
    let sent = ""
    term.onData((data) => {
      sent += data
    })
    await new Promise<void>((resolve) => term.write(modes, resolve))
    return (key: string, held: Partial<typeof noModifiers> = {}) => {
      sent = ""
      pressOn(term.textarea!, key, { ...noModifiers, ...held })
      return sent
    }
  }

  test("in a shell", async () => {
    const press = await terminal("")
    expect(press("Escape")).toBe("\x1b")
    expect(press("Tab")).toBe("\t")
    expect(press("Tab", { shift: true })).toBe("\x1b[Z")
    expect(press("Enter")).toBe("\r")
    expect(press("Backspace")).toBe("\x7f")
    expect(press("ArrowUp")).toBe("\x1b[A")
    expect(press("ArrowLeft", { ctrl: true })).toBe("\x1b[1;5D")
    expect(press("c", { ctrl: true })).toBe("\x03")
    expect(press("b", { alt: true })).toBe("\x1bb")
  })

  test("in a program that takes application cursor keys", async () => {
    const press = await terminal("\x1b[?1h")
    expect(press("ArrowUp")).toBe("\x1bOA")
    expect(press("Home")).toBe("\x1bOH")
  })

  test("in one that asked for the kitty keyboard", async () => {
    const press = await terminal("\x1b[>1u")
    expect(press("Escape")).toBe("\x1b[27u")
    expect(press("Tab", { shift: true })).toBe("\x1b[9;2u")
    expect(press("c", { ctrl: true })).toBe("\x1b[99;5u")
    expect(press("ArrowUp")).toBe("\x1b[A")
  })

  test("leaves the focus in the field someone is writing in", () => {
    const term = createTerminal({ cols: 40, rows: 5 })
    const host = document.body.appendChild(document.createElement("div"))
    const writing = document.body.appendChild(document.createElement("textarea"))
    open.push(() => {
      term.dispose()
      host.remove()
      writing.remove()
    })
    term.open(host)
    writing.focus()
    pressOn(term.textarea!, "Enter", noModifiers)
    expect(document.activeElement).toBe(writing)
    // And the terminal can still be given it.
    term.focus()
    expect(document.activeElement).toBe(term.textarea)
  })

  test("stays with the terminal: the page's shortcuts never hear it", async () => {
    const press = await terminal("")
    let heard = 0
    const hear = () => {
      heard += 1
    }
    document.addEventListener("keydown", hear)
    press("Escape")
    document.removeEventListener("keydown", hear)
    expect(heard).toBe(0)
  })
})

test("a dock and its terminal find each other whichever comes first", () => {
  const docked: Array<boolean> = []
  const reach: TerminalReach = {
    press: () => true,
    talk: () => undefined,
    submit: () => true,
    typing: () => undefined,
    hold: () => undefined,
    text: () => "",
    docked: (on) => docked.push(on),
  }
  const ears = {
    spent: () => undefined,
    talking: () => undefined,
    level: () => undefined,
    typing: () => undefined,
  }
  const undock = offerDock("t1", ears)
  const withdraw = offerTerminal("t1", reach)
  expect(docked).toEqual([true])
  undock()
  expect(docked).toEqual([true, false])
  offerDock("t1", ears)()
  expect(docked).toEqual([true, false, true, false])
  withdraw()
  expect(terminalAt("t1")).toBeUndefined()
})
