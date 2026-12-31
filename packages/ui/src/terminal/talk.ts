// Claude Code's voice input, held from a button: Space goes to its terminal as from a
// key held down, and what it hears is written at its prompt. A phone's dock does it on
// the terminal on screen (TouchDock.ts), a Chat on one behind it (agent/ChatVoice.ts).

/** Claude Code's `voice.mode`: Space held while speaking, or pressed to start and again to stop. */
export type TalkMode = "hold" | "tap"

/** How often a key held on a keyboard repeats. */
const spaceEveryMs = 40
/** Stopped by itself after this long without a sound, a held one is not taken up again. */
const quietMs = 20_000
/** This long, and nothing asked for the microphone: the program there has no voice input. */
const unheardMs = 2500
export const unheard =
  "Claude Code isn't listening. Check /voice there, or restart an agent from before it was turned on."
/** What was said is still being written at the prompt this long after. */
export const writingMs = 1500

/** Two pieces of one message, in the order they were written or said. */
export const joined = (first: string, then: string): string =>
  first.trim() === "" ? then : then.trim() === "" ? first : `${first.trimEnd()} ${then.trimStart()}`

let ended = -Infinity
/** What was last said is likely still being written. */
export const writing = (): boolean => performance.now() < ended + writingMs
/** Once what was last said is likely at its prompt: true when that was only just now. */
export const written = async (): Promise<boolean> => {
  const left = ended + writingMs - performance.now()
  if (left <= 0) return false
  await new Promise((done) => setTimeout(done, left))
  return true
}

/** The button's hold on Space, over whichever stream `space` writes to. */
export const talker = (options: {
  /** Types one Space; false when there is no stream to take it. */
  readonly space: () => boolean
  /** The button is still what the microphone was opened for. */
  readonly held: () => void
  readonly changed: (on: boolean) => void
  readonly unheard: () => void
  /** Ends the recording itself: started by one Space, it would go on without the button. */
  readonly cut: () => void
}) => {
  let timer: ReturnType<typeof setInterval> | undefined
  let mode: TalkMode = "hold"
  /** Claude Code asked for the microphone since. */
  let listening = false
  /** It has, at any time since the press. */
  let heard = false
  /** Since when it is awaited. */
  let since = 0
  /** When it last heard anything. */
  let loudAt = 0
  const end = (over: boolean) => {
    if (timer === undefined) return
    clearInterval(timer)
    timer = undefined
    if (heard) ended = performance.now()
    if (!over && mode === "tap") options.cut()
    options.changed(false)
  }
  const hush = () => end(false)
  return {
    /**
     * `may` is asked before each Space: one that comes to a dialog would answer it.
     * False when it could not begin.
     */
    start(how: TalkMode, may: () => boolean): boolean {
      hush()
      if (!may() || !options.space()) return false
      mode = how
      listening = heard = false
      since = loudAt = performance.now()
      timer = setInterval(() => {
        if (document.hidden || !may()) return hush()
        if (!listening && performance.now() - since > unheardMs) {
          hush()
          return options.unheard()
        }
        options.held()
        if (mode === "hold" && !options.space()) hush()
      }, spaceEveryMs)
      options.changed(true)
      return true
    },
    stop() {
      end(timer !== undefined && mode === "tap" && options.space())
    },
    hush,
    /**
     * A `mic` notice: it records, or has stopped. Held, it stops when Spaces come late, as over a
     * slow connection, and takes it for the key let go: the button is still on, so it goes on, and
     * the microphone has kept what was said meanwhile. After a long silence it was forgotten.
     */
    notice(on: boolean) {
      if (on) listening = heard = true
      else if (listening && (mode === "tap" || performance.now() - loudAt > quietMs)) end(true)
      else if (listening) {
        listening = false
        since = performance.now()
      }
    },
    /** How loud it is, from 0 to 1. */
    level(level: number) {
      if (level > 0.1) loudAt = performance.now()
    },
    /** What the microphone says of itself: refused, Space would only be typed. */
    said(status: string) {
      if (status && status !== "Recording" && status !== "Starting microphone") end(true)
    },
  }
}

/** How loud it is, from 0 to 1, as the ring around the button (app.css). */
export const showLevel = (button: HTMLElement | null, level: number): void =>
  button?.style.setProperty("--level", level.toFixed(2))

/** A press of the button shorter than this is a tap. */
const tapMs = 400

/**
 * The presses of a `[data-talk]` button in `node`: held, it talks until it is let go;
 * tapped, until it is tapped again. It takes no focus, so no keyboard comes or goes.
 */
export const talkPresses = (
  node: HTMLElement,
  talk: { readonly on: () => boolean; readonly turn: (on: boolean) => void },
): (() => void) => {
  let since: number | undefined
  const ours = (event: Event) =>
    event.isTrusted &&
    event.target instanceof Element &&
    event.target.closest("button:enabled")?.hasAttribute("data-talk") === true
  const onDown = (event: PointerEvent) => {
    if (!ours(event) || event.button !== 0) return
    if (talk.on()) return talk.turn(false)
    since = performance.now()
    talk.turn(true)
  }
  const letGo = (event: Event) => {
    if (since === undefined) return
    const tapped = event.type === "pointerup" && performance.now() - since < tapMs
    since = undefined
    if (!tapped) talk.turn(false)
  }
  // Pressed by no finger: a screen reader's press, the keyboard's.
  const onClick = (event: MouseEvent) => {
    if (ours(event) && event.detail === 0) talk.turn(!talk.on())
  }
  // A press takes no focus, and a long one opens no menu.
  const keep = (event: Event) => {
    if (ours(event)) event.preventDefault()
  }
  const ends = ["pointerup", "pointercancel", "blur"] as const
  node.addEventListener("pointerdown", onDown)
  node.addEventListener("click", onClick)
  node.addEventListener("mousedown", keep)
  node.addEventListener("contextmenu", keep)
  for (const kind of ends) window.addEventListener(kind, letGo)
  return () => {
    node.removeEventListener("pointerdown", onDown)
    node.removeEventListener("click", onClick)
    node.removeEventListener("mousedown", keep)
    node.removeEventListener("contextmenu", keep)
    for (const kind of ends) window.removeEventListener(kind, letGo)
  }
}
