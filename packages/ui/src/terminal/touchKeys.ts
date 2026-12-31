// What a phone's dock (TouchDock.ts) does to the terminal above it: presses its
// keys, sends it text, switches the on-screen keyboard to it and reads its text.
// A key goes in as a key press on xterm's own field, so xterm writes it as the
// program in the terminal asked for keys just then (application cursor keys, the
// kitty keyboard), and it goes out on the stream that is already open.

import type { TalkMode } from "./talk.ts"

/** A modifier on the dock: off, held for the next key, or held until it is turned off. */
export type Held = "off" | "once" | "locked"

/** A tap holds it for one key, another locks it, a third lets it go. */
export const turned = (held: Held): Held =>
  held === "off" ? "once" : held === "once" ? "locked" : "off"

/** What is left of it after a key. */
export const spent = (held: Held): Held => (held === "once" ? "off" : held)

export interface Modifiers {
  readonly ctrl: boolean
  readonly alt: boolean
  readonly shift: boolean
}

export const noModifiers: Modifiers = { ctrl: false, alt: false, shift: false }

/** The dock's modifiers as they stand. */
export interface Holding {
  readonly ctrl: Held
  readonly alt: Held
  readonly shift: Held
}

export const nothingHeld: Holding = { ctrl: "off", alt: "off", shift: "off" }

/** What a key is pressed with. */
export const heldBy = (holding: Holding): Modifiers => ({
  ctrl: holding.ctrl !== "off",
  alt: holding.alt !== "off",
  shift: holding.shift !== "off",
})

/** What is still held after a key. */
export const afterKey = (holding: Holding): Holding => ({
  ctrl: spent(holding.ctrl),
  alt: spent(holding.alt),
  shift: spent(holding.shift),
})

/** One key of the dock. */
export interface DockKey {
  readonly label: string
  /** Its name where the label is a sign. */
  readonly name?: string
  readonly key: string
  readonly ctrl?: true
  readonly shift?: true
  /** Pressed again and again while it is held down. Never one that sends, stops or cancels. */
  readonly repeats?: true
}

export const dockKeys = {
  esc: { label: "Esc", name: "Escape", key: "Escape" },
  tab: { label: "Tab", key: "Tab" },
  left: { label: "←", name: "Left", key: "ArrowLeft", repeats: true },
  up: { label: "↑", name: "Up", key: "ArrowUp", repeats: true },
  down: { label: "↓", name: "Down", key: "ArrowDown", repeats: true },
  right: { label: "→", name: "Right", key: "ArrowRight", repeats: true },
  interrupt: { label: "^C", name: "Control C", key: "c", ctrl: true },
  enter: { label: "Enter", key: "Enter" },
  backtab: { label: "S-Tab", name: "Shift Tab", key: "Tab", shift: true },
  home: { label: "Home", key: "Home" },
  end: { label: "End", key: "End" },
  pageup: { label: "PgUp", name: "Page up", key: "PageUp", repeats: true },
  pagedown: { label: "PgDn", name: "Page down", key: "PageDown", repeats: true },
  eof: { label: "^D", name: "Control D", key: "d", ctrl: true },
  suspend: { label: "^Z", name: "Control Z", key: "z", ctrl: true },
  clear: { label: "^L", name: "Control L", key: "l", ctrl: true },
  history: { label: "^R", name: "Control R", key: "r", ctrl: true },
  backspace: { label: "Bksp", name: "Backspace", key: "Backspace", repeats: true },
} as const satisfies Readonly<Record<string, DockKey>>

export type DockKeyId = keyof typeof dockKeys

export const isDockKey = (id: string | undefined): id is DockKeyId =>
  id !== undefined && Object.hasOwn(dockKeys, id)

/** The number xterm knows a key by. */
const keyCodes: Readonly<Record<string, number>> = {
  Backspace: 8,
  Tab: 9,
  Enter: 13,
  Escape: 27,
  " ": 32,
  PageUp: 33,
  PageDown: 34,
  End: 35,
  Home: 36,
  ArrowLeft: 37,
  ArrowUp: 38,
  ArrowRight: 39,
  ArrowDown: 40,
  ";": 186,
  "=": 187,
  ",": 188,
  "-": 189,
  ".": 190,
  "/": 191,
  "`": 192,
  "[": 219,
  "\\": 220,
  "]": 221,
  "'": 222,
}

/**
 * Presses a key on xterm's field and lets it go. It does not bubble: throne's own
 * shortcuts are for the keyboard, and Esc here is the program's alone.
 */
export const pressOn = (field: HTMLElement, key: string, held: Modifiers): void => {
  const letter = /^[a-z]$/i.test(key)
  const keyCode = keyCodes[key] ?? key.toUpperCase().charCodeAt(0)
  // xterm takes the focus at every key let go, which would pull it out of the dock's text field mid-word.
  field.focus = () => {}
  try {
    for (const type of ["keydown", "keyup"]) {
      const event = new KeyboardEvent(type, {
        key,
        code: letter ? `Key${key.toUpperCase()}` : /^\d$/.test(key) ? `Digit${key}` : key,
        ctrlKey: held.ctrl,
        altKey: held.alt,
        shiftKey: held.shift,
        cancelable: true,
      })
      // Not every browser takes the number from the options.
      if (event.keyCode !== keyCode) Object.defineProperty(event, "keyCode", { value: keyCode })
      field.dispatchEvent(event)
    }
  } finally {
    // The element's own again, from its prototype.
    Reflect.deleteProperty(field, "focus")
  }
}

/** What a terminal on the page lets its dock do. The first two say whether its stream took it. */
export interface TerminalReach {
  readonly press: (key: string, held: Modifiers) => boolean
  /** Pastes the text, then presses Enter; false when it could not go. */
  readonly submit: (text: string) => boolean
  /** Claude Code's voice input, by Space (talk.ts), or an end of it. */
  readonly talk: (on: boolean, mode: TalkMode, may: () => boolean) => void
  /** The on-screen keyboard types into it, or goes. Only inside a tap does a phone show it. */
  readonly typing: (on: boolean) => void
  /** Held for what the keyboard types into it next. */
  readonly hold: (holding: Holding) => void
  /** Its history and its screen, a wrapped line as one. */
  readonly text: () => string
  /** A dock is under it, or no longer: with one, a tap on the terminal raises no keyboard. */
  readonly docked: (on: boolean) => void
}

/** What a terminal tells its dock. */
export interface DockEars {
  /** A typed character took what was held. */
  readonly spent: () => void
  readonly talking: (on: boolean) => void
  /** How loud what is said to it is, from 0 to 1. */
  readonly level: (level: number) => void
  readonly typing: (on: boolean) => void
}

const terminals = new Map<string, TerminalReach>()
const docks = new Map<string, DockEars>()

/** A terminal is on the page, by its address; the answer takes it off again. */
export const offerTerminal = (address: string, reach: TerminalReach): (() => void) => {
  terminals.set(address, reach)
  if (docks.has(address)) reach.docked(true)
  return () => {
    if (terminals.get(address) === reach) terminals.delete(address)
  }
}

/** A dock is under a terminal, which may come before or after it. */
export const offerDock = (address: string, ears: DockEars): (() => void) => {
  docks.set(address, ears)
  terminals.get(address)?.docked(true)
  return () => {
    if (docks.get(address) !== ears) return
    docks.delete(address)
    terminals.get(address)?.docked(false)
  }
}

export const terminalAt = (address: string): TerminalReach | undefined => terminals.get(address)
export const dockAt = (address: string | undefined): DockEars | undefined =>
  address === undefined ? undefined : docks.get(address)
