import type { TerminalControl, TerminalNotice } from "@throne/protocol"
import { inClaude } from "../embed/marker.ts"
import worklet from "./microphone-worklet.ts?worker&url"

type Request = Extract<TerminalNotice, { type: "mic" }>
type Frame = { pcm: ArrayBuffer; start: number }
type Source = {
  granted: () => Promise<boolean>
  open: (signal: AbortSignal, sound: (frame: Frame) => void, ended: () => void) => Promise<void>
}
type Pane = {
  send: (message: TerminalControl) => void
  buffered: () => number
  show: (status: string) => void
  /** How loud what it records is, from 0 to 1. */
  level?: (level: number) => void
}
type Recording = { pane: Pane; id: string; since: number; live: boolean }

const embedded = "The page containing this terminal blocks the microphone."
const insecure = "Open this page over HTTPS to use the microphone."
/** Speech at an arm's length fills most of the range, a quiet room next to none of it. */
const loudness = (pcm: ArrayBuffer): number => {
  const samples = new Int16Array(pcm, 0, pcm.byteLength >> 1)
  if (samples.length === 0) return 0
  let sum = 0
  for (const one of samples) sum += (one / 32768) ** 2
  return Math.min(1, Math.max(0, Math.sqrt(sum / samples.length) * 4 - 0.03))
}
export const refusal = (error: unknown, framed: boolean) => {
  if (error instanceof Error && (error.message === embedded || error.message === insecure))
    return error.message
  switch (error instanceof Error ? error.name : "") {
    case "SecurityError":
    case "NotAllowedError":
      return framed ? embedded : "Allow microphone access in your browser."
    case "NotFoundError":
    case "OverconstrainedError":
      return "No microphone found."
    default:
      return "Could not start the microphone."
  }
}

const browser: Source = {
  granted: async () =>
    (await navigator.permissions.query({ name: "microphone" })).state === "granted",
  async open(signal, sound, ended) {
    if (inClaude()) throw new Error(embedded)
    if (!navigator.mediaDevices?.getUserMedia) throw new Error(insecure)
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        channelCount: 1,
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    })
    const stop = () => stream.getTracks().forEach((track) => track.stop())
    if (signal.aborted) return stop()
    signal.addEventListener("abort", stop, { once: true })
    const track = stream.getAudioTracks()[0]
    if (!track || track.readyState === "ended") return ended()
    track.addEventListener("ended", ended, { signal })
    const context = new AudioContext()
    signal.addEventListener("abort", () => void context.close(), { once: true })
    // Vite's development worker wrapper expects importScripts, which worklets lack.
    const url = import.meta.env.DEV ? worklet.split("?")[0]! : worklet
    await Promise.all([context.resume(), context.audioWorklet.addModule(url)])
    if (signal.aborted) return
    const node = new AudioWorkletNode(context, "terminal-microphone", {
      channelCount: 1,
      channelCountMode: "explicit",
      numberOfOutputs: 0,
    })
    node.addEventListener("processorerror", ended, { signal })
    node.port.addEventListener(
      "message",
      ({ data }: MessageEvent<Frame>) => {
        // A busy main thread can receive old frames after the key press.
        sound({
          pcm: data.pcm,
          start: performance.now() - (context.currentTime - data.start) * 1000,
        })
      },
      { signal },
    )
    node.port.start()
    signal.addEventListener("abort", () => node.port.close(), { once: true })
    context.createMediaStreamSource(stream).connect(node)
  },
}

/** One physical input per page. Only a pane with its own recent gesture can
 * receive samples. The idle history never includes another recording. */
export function microphone(source: Source = browser, now = () => performance.now()) {
  let capture: AbortController | undefined
  let recording: Recording | undefined
  let early: Pane | undefined
  /** Whose recording left it open: once that pane is gone, so is the microphone. */
  let warmed: Pane | undefined
  let used = false
  let seen = true
  let history: Frame[] = []
  let release: ReturnType<typeof setTimeout> | undefined
  let asking: ReturnType<typeof setTimeout> | undefined
  let generation = 0
  let loud = 0

  function close() {
    clearTimeout(release)
    capture?.abort()
    capture = early = warmed = undefined
    history = []
  }
  function finish(reason?: string, warm = false) {
    const active = recording
    recording = undefined
    clearTimeout(asking)
    if (active) {
      const { pane, id } = active
      pane.send(
        reason
          ? { type: "mic", id, state: "refused", reason }
          : { type: "mic", id, state: "ended" },
      )
      pane.show(reason ?? "")
      pane.level?.(0)
    }
    if (warm && seen && active?.live) {
      warmed = active.pane
      release = setTimeout(close, 60_000)
    } else close()
  }
  function sound(frame: Frame) {
    if (!recording) {
      history.push(frame)
      if (history.length > 75) history.shift()
      return
    }
    const { pane, id, since } = recording
    if (frame.start < since) return
    if (pane.buffered() > 430_000) return finish()
    if (!recording.live) {
      clearTimeout(asking)
      recording.live = used = true
      pane.send({ type: "mic", id, state: "live" })
      pane.show("Recording")
    }
    // It rises at once and falls slowly, as a meter does.
    loud = Math.max(loudness(frame.pcm), loud * 0.85)
    pane.level?.(loud)
    pane.send({ type: "audio", id, pcm: btoa(String.fromCharCode(...new Uint8Array(frame.pcm))) })
  }
  function open() {
    if (capture) return
    capture = new AbortController()
    const { signal } = capture
    void source
      .open(
        signal,
        (frame) => {
          if (!signal.aborted) sound(frame)
        },
        () => {
          if (!signal.aborted) finish()
        },
      )
      .catch((error) => {
        if (!signal.aborted) finish(refusal(error, window.top !== window))
      })
  }

  function attach(client: Pane) {
    let clear: ReturnType<typeof setTimeout> | undefined
    const pane: Pane = {
      ...client,
      show(status) {
        clearTimeout(clear)
        client.show(status)
        if (status && status !== "Recording" && status !== "Starting microphone")
          clear = setTimeout(() => client.show(""), 5000)
      },
    }
    let last = -Infinity
    let start = -Infinity
    let epoch = generation
    let tried = false
    const recent = new Set<string>()
    let lastSpace = false
    function input(event: Event) {
      if (!event.isTrusted) return
      const key = event as KeyboardEvent
      const keyboard = event.type === "keydown"
      if (!keyboard && event.type !== "input" && event.type !== "beforeinput") return
      const text = event as InputEvent
      // A browser paste or drop can also generate trusted input events.
      if (
        !keyboard &&
        text.inputType !== "insertText" &&
        text.inputType !== "insertCompositionText"
      )
        return
      const space = keyboard ? key.key === " " || key.code === "Space" : text.data === " "
      const time = now()
      // A desktop key may also produce beforeinput and input. Keep the
      // initial keydown across those events and all repeats of the hold.
      const continuing = keyboard ? key.repeat && time - last <= 3000 : time - last < 50
      if (!space || !lastSpace || !continuing || epoch !== generation) {
        start = time
        tried = false
      }
      lastSpace = space
      last = time
      epoch = generation
      if (!keyboard || !space || !key.repeat || tried || !used || capture) return
      tried = true
      const press = start
      void source
        .granted()
        .then((granted) => {
          if (!granted || capture || epoch !== generation || press !== start || now() - last > 3000)
            return
          early = pane
          open()
          release = setTimeout(close, 4000)
        })
        .catch(() => undefined)
    }
    function notice({ id, on }: Request) {
      if (!on) {
        if (recording?.pane === pane && recording.id === id) finish(undefined, true)
        return
      }
      if (recent.has(id)) return
      recent.add(id)
      if (recent.size > 64) recent.delete(recent.values().next().value!)
      if (recording || epoch !== generation || now() - last > 3000) {
        const reason = recording
          ? "The microphone is in use."
          : "Press a key in this terminal to use the microphone."
        pane.send({ type: "mic", id, state: "refused", reason })
        if (recording?.pane !== pane) pane.show(reason)
        return
      }
      early = warmed = undefined
      clearTimeout(release)
      recording = { pane, id, live: false, since: Math.max(start, now() - 1500) }
      pane.show("Starting microphone")
      asking = setTimeout(() => pane.send({ type: "mic", id, state: "asking" }), 300)
      open()
      const buffered = history
      history = []
      for (const frame of buffered) {
        if (!recording) break
        sound(frame)
      }
    }
    function reset() {
      last = start = -Infinity
      recent.clear()
      if (recording?.pane === pane || early === pane) finish()
      else if (warmed === pane) close()
      clearTimeout(clear)
      client.show("")
    }
    /**
     * A button that holds Space was pressed: it stands for the key, and the microphone opens in
     * the press itself, before Claude Code asks for it.
     */
    function press() {
      start = last = now()
      epoch = generation
      lastSpace = tried = true
      if (capture || recording) return
      early = pane
      open()
      clearTimeout(release)
      release = setTimeout(close, 4000)
    }
    /** That button is still down. */
    function held() {
      if (epoch === generation) last = now()
    }
    return { input, press, held, notice, reset }
  }
  return {
    attach,
    /** Nobody sees the page: a microphone that only waits is let go, a recording goes on. */
    visible(now: boolean) {
      seen = now
      if (!seen && !recording) close()
    },
    pagehide() {
      generation++
      finish()
    },
  }
}

export const pageMicrophone = microphone()
if (typeof window !== "undefined") {
  window.addEventListener("pagehide", pageMicrophone.pagehide)
  document.addEventListener("visibilitychange", () => {
    pageMicrophone.visible(!document.hidden)
  })
}
