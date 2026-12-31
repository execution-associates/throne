import type { TerminalControl, TerminalNotice } from "@throne/protocol"

type Frame = Extract<TerminalControl, { type: "mic" | "audio" }>
type Notice = Extract<TerminalNotice, { type: "mic" }>
type Send = (notice: Notice) => boolean
export interface MicViewer {
  typed(): void
  receive(frame: Frame): void
  detach(): void
}
interface Recording {
  viewer: MicViewer
  receive(frame: Frame): void
  stop(reason: string): void
}

const bytesPerSecond = 16_000 * 2
const maxFrame = 64 * 1024
/** Sound a stalled network may hand over at once, and what the recorder may leave unread. */
const mostBehind = 10 * bytesPerSecond
const unavailable = (reason: string) => new Response(reason, { status: 503 })

/** Only attached, interactive viewers participate. A recording never changes hands. */
export class Microphones {
  private readonly viewers = new Map<string, Map<MicViewer, Send>>()
  private readonly recording = new Map<string, Recording>()

  constructor(
    private readonly answerMs = 3000,
    private readonly permissionMs = 60_000,
    private readonly now = () => performance.now(),
  ) {}

  attach(terminal: string, send: Send): MicViewer {
    let attached = true
    const current = () => this.recording.get(terminal)
    const viewer: MicViewer = {
      typed: () => {
        if (!attached) return
        // Insertion order gives us the last typist still here, even within one millisecond.
        const viewers = this.viewers.get(terminal) ?? new Map<MicViewer, Send>()
        viewers.delete(viewer)
        viewers.set(viewer, send)
        this.viewers.set(terminal, viewers)
      },
      receive: (frame) => {
        const active = current()
        if (active?.viewer === viewer) active.receive(frame)
      },
      detach: () => {
        attached = false
        const viewers = this.viewers.get(terminal)
        viewers?.delete(viewer)
        if (!viewers?.size) this.viewers.delete(terminal)
        const active = current()
        if (active?.viewer === viewer) active.stop("viewer disconnected")
      },
    }
    return viewer
  }

  async begin(terminal: string, signal: AbortSignal): Promise<Response> {
    if (signal.aborted) return unavailable("recorder disconnected")
    this.recording.get(terminal)?.stop("replaced")
    const chosen = Array.from(this.viewers.get(terminal) ?? []).at(-1)
    if (!chosen) return unavailable("no active terminal viewer")
    const [viewer, send] = chosen
    const id = crypto.randomUUID()
    const notify = (on: boolean) => {
      try {
        return send({ type: "mic", id, on })
      } catch {
        return false
      }
    }
    const { promise, resolve } = Promise.withResolvers<Response>()
    let output: ReadableStreamDefaultController<Uint8Array> | undefined
    let live = false
    let silence: ReturnType<typeof setInterval> | undefined
    let timer = setTimeout(() => stop("no microphone response"), this.answerMs)
    const abort = () => stop("recorder disconnected")
    const stop = (reason: string) => {
      if (this.recording.get(terminal) !== recording) return
      this.recording.delete(terminal)
      clearTimeout(timer)
      clearInterval(silence)
      signal.removeEventListener("abort", abort)
      if (output) output.close()
      else resolve(unavailable(reason))
      notify(false)
    }
    const enqueue = (bytes: Uint8Array) => {
      if (!output || (output.desiredSize ?? 0) < bytes.length) return stop("recorder too slow")
      output.enqueue(bytes)
    }
    // Two seconds of credit lets the browser flush its warm microphone, and it grows
    // with the time a stalled network owes, whose sound then comes at once. Charge a
    // minimum per frame too so tiny packets cannot fill the queue with objects.
    let credit = maxFrame
    let last = this.now()
    const receive = (frame: Frame) => {
      if (frame.id !== id) return
      if (frame.type === "audio") {
        if (!live) return
        const { pcm } = frame
        if (typeof pcm !== "string" || !pcm || pcm.length > Math.ceil(maxFrame / 3) * 4)
          return stop("invalid audio frame")
        const bytes = Buffer.from(pcm, "base64")
        if (bytes.length > maxFrame || bytes.length % 2 || bytes.toString("base64") !== pcm)
          return stop("invalid audio frame")
        const now = this.now()
        credit =
          Math.min(mostBehind, credit + ((now - last) * bytesPerSecond) / 1000) -
          Math.max(128, bytes.length)
        last = now
        if (credit < 0) return stop("audio too fast")
        enqueue(bytes)
        return
      }
      if (frame.state === "ended") return stop("microphone stopped")
      if (frame.state === "refused")
        return stop(
          typeof frame.reason === "string" ? frame.reason.slice(0, 512) : "microphone refused",
        )
      if (live || (frame.state !== "live" && frame.state !== "asking")) return
      if (!output) {
        clearTimeout(timer)
        const body = new ReadableStream<Uint8Array>(
          {
            start(controller) {
              output = controller
            },
            cancel() {
              output = undefined
              abort()
            },
          },
          {
            highWaterMark: mostBehind,
            size: (chunk) => Math.max(128, chunk?.length ?? 0),
          },
        )
        resolve(
          new Response(body, {
            headers: { "content-type": "application/octet-stream", "cache-control": "no-store" },
          }),
        )
        if (frame.state === "asking") {
          timer = setTimeout(() => stop("microphone permission timed out"), this.permissionMs)
          silence = setInterval(() => enqueue(new Uint8Array(bytesPerSecond / 25)), 40)
        }
      }
      if (frame.state === "live") {
        clearTimeout(timer)
        clearInterval(silence)
        live = true
      }
    }
    const recording = { viewer, receive, stop }
    this.recording.set(terminal, recording)
    signal.addEventListener("abort", abort, { once: true })
    if (!notify(true)) stop("could not reach viewer")
    return promise
  }
}
