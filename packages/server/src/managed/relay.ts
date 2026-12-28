// The machine's one socket to the relay: it dials out, says who it is with its token, and keeps
// at it. The relay is a stranger that carries frames. It may drop, delay, repeat or make up any
// of them, and may lie about who is on the other end; what that comes to is in session.ts.
import {
  deadMs,
  frameClose,
  frameData,
  frameOpen,
  packFrame,
  ping,
  pingMs,
  pong,
  readFrame,
} from "@throne/link"
import { markFor } from "./mark.ts"

export interface RelayHandlers {
  readonly open: (channel: number) => void
  readonly data: (channel: number, payload: Uint8Array) => void
  readonly close: (channel: number) => void
  /** Connected, or not any more: everything on it is gone. */
  readonly state: (connected: boolean) => void
}

const socketAddress = (site: string, path: string) =>
  `${site.replace(/^http/, "ws")}/api/link/${path}`

/** A socket to the relay, with a bearer token where one is needed. Bun sends headers; a browser cannot. */
export const dial = (site: string, path: string, token?: string, mark?: string): WebSocket => {
  const headers = {
    ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
    ...(mark === undefined ? {} : { "x-throne-machine": mark }),
  }
  const options = { headers }
  const socket = new WebSocket(socketAddress(site, path), options as unknown as string[])
  socket.binaryType = "arraybuffer"
  return socket
}

export class RelayLink {
  private socket: WebSocket | undefined
  private timer: ReturnType<typeof setTimeout> | undefined
  private beat: ReturnType<typeof setInterval> | undefined
  private tries = 0
  private stopped = false
  private heard = 0
  private pausing = 0
  private lose: (() => void) | undefined
  private readonly mark: string | undefined
  connected = false

  constructor(
    private readonly site: string,
    private readonly path: string,
    private readonly token: string | undefined,
    private readonly on: RelayHandlers,
  ) {
    // A pairing is nobody's yet, and says nothing of the machine.
    this.mark = token === undefined ? undefined : markFor(site)
    this.connect()
  }

  private connect() {
    const socket = (this.socket = dial(this.site, this.path, this.token, this.mark))
    const opening = setTimeout(() => lost(), 15_000)
    const lost = () => {
      clearTimeout(opening)
      if (this.socket !== socket) return
      this.socket = undefined
      clearInterval(this.beat)
      try {
        socket.close()
      } catch {}
      const was = this.connected
      this.connected = false
      if (was) this.on.state(false)
      if (this.stopped) return
      // Soon at first, then each half minute or so: never in step with other machines.
      const wait = this.pausing || Math.min(30_000, 500 * 2 ** Math.min(this.tries++, 10))
      this.pausing = 0
      this.timer = setTimeout(() => this.connect(), wait * (0.5 + Math.random() / 2))
    }
    this.lose = lost
    socket.addEventListener("open", () => {
      if (this.socket !== socket) return
      clearTimeout(opening)
      this.tries = 0
      this.heard = Date.now()
      this.connected = true
      this.on.state(true)
      this.beat = setInterval(() => {
        if (Date.now() - this.heard > deadMs) return lost()
        socket.send(ping)
      }, pingMs)
    })
    socket.addEventListener("message", ({ data }) => {
      if (this.socket !== socket) return
      this.heard = Date.now()
      if (typeof data === "string") return void (data === pong)
      const frame = readFrame(new Uint8Array(data as ArrayBuffer))
      if (!frame) return
      if (frame.kind === frameOpen) this.on.open(frame.channel)
      else if (frame.kind === frameData) this.on.data(frame.channel, frame.payload)
      else if (frame.kind === frameClose) this.on.close(frame.channel)
    })
    socket.addEventListener("close", lost)
    socket.addEventListener("error", lost)
  }

  send(channel: number, payload: Uint8Array) {
    if (this.connected) this.socket?.send(packFrame(channel, frameData, payload))
  }

  close(channel: number, code: number) {
    if (!this.connected) return
    const reason = new Uint8Array(2)
    new DataView(reason.buffer).setUint16(0, code)
    this.socket?.send(packFrame(channel, frameClose, reason))
  }

  /** Leaves the relay alone for a while, and then tries again. */
  pause(ms: number) {
    const { socket } = this
    if (this.stopped || !socket) return
    this.pausing = ms
    this.lose?.()
  }

  /** Tries now, where it would have waited: somebody at the machine has just changed who may come. */
  now() {
    if (this.stopped || this.socket) return
    clearTimeout(this.timer)
    this.tries = 0
    this.connect()
  }

  stop() {
    this.stopped = true
    clearTimeout(this.timer)
    clearInterval(this.beat)
    const { socket } = this
    this.socket = undefined
    this.connected = false
    try {
      socket?.close()
    } catch {}
  }
}
