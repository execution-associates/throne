// Everything one open page asks of its machine, over one sealed channel: requests, live streams
// and sockets, each a numbered stream of messages. A message may be larger than one frame and is
// sent in parts. A stream's sender stops when the other end has not taken what it was sent, so a
// slow page holds back its own streams and nobody's memory.
import { type Bytes, concat, text, utf8 } from "./bytes.ts"
import { bytesPerSecond, frameCost, plainLimit } from "./wire.ts"

const said = 1
const data = 2
const lastPart = 1
const isText = 2
const isEnd = 4
const head = 6
/** Payload bytes to reserve before receiving this frame. */
export const partSize = (plain: Uint8Array): number =>
  plain.byteLength >= head && plain[0] === data && !(plain[5]! & isEnd)
    ? plain.byteLength - head
    : 0
const partBytes = Math.min(48 * 1024, plainLimit - head)

/** What one stream may have on its way before it waits. */
export const windowBytes = 512 * 1024
/** The most one message of a stream may be: a terminal's kept pictures come as one. */
export const messageLimit = 64 * 1024 * 1024
/** Serialized requests and answers processed by the shared MCP relay. */
export const assistantMessageLimit = 4 * 1024 * 1024

export type Control = { readonly t: string } & Readonly<Record<string, unknown>>
export interface Message {
  readonly text: boolean
  readonly bytes: Bytes
}

interface Sending {
  readonly bytes: Uint8Array
  at: number
  readonly text: boolean
  readonly taken: (() => void) | undefined
  /** The stream's end, said after everything before it. */
  readonly end?: boolean
}

/** One stream's outgoing half. */
class Out {
  readonly queue: Sending[] = []
  waiting = 0
  untaken = 0
  /** Told when what they count is taken: the byte each message ends at. */
  readonly owed: Array<{ end: number; taken: () => void }> = []
  sent = 0
  taken = 0
}

export interface MuxHandlers {
  /** One JSON message about the channel or a stream. */
  readonly control: (message: Control) => void
  readonly message: (stream: number, message: Message) => void
  /** The other end has said all it will on a stream, with a socket's code for why. */
  readonly over: (stream: number, code: number) => void
  /** Charge each fragment before retaining it. The caller releases its own reservation. */
  readonly acceptPart?: (stream: number, bytes: number) => boolean
  readonly busy?: (stream: number) => void
  /** Drop just this request when the caller can return a size error. */
  readonly oversized?: (stream: number) => void
  /** The other end broke the protocol: the channel is to be closed. */
  readonly broken: (why: string) => void
}

export class Mux {
  private readonly out = new Map<number, Out>()
  private readonly parts = new Map<number, { parts: Uint8Array[]; size: number }>()
  /** Streams this end listens to: parts for any other are dropped. */
  private readonly heard = new Set<number>()
  private readonly owedAcks = new Map<number, number>()
  private readonly ready: Uint8Array[] = []
  private allowance = bytesPerSecond
  private filled = Date.now()
  private timer: ReturnType<typeof setTimeout> | undefined
  private over = false

  constructor(
    private readonly put: (plain: Uint8Array) => void,
    private readonly on: MuxHandlers,
    private readonly maxMessageBytes = messageLimit,
  ) {}

  /** Listens to a stream, before the other end can speak on it. */
  hear(stream: number) {
    this.heard.add(stream)
  }

  control(message: Control) {
    const bytes = utf8(JSON.stringify(message))
    if (bytes.byteLength + 1 > plainLimit) throw new Error("too much for one message")
    this.queue(concat(Uint8Array.of(said), bytes))
  }

  /** `taken` is called once the other end has the whole of it. */
  send(stream: number, message: string | Uint8Array, taken?: () => void) {
    if (this.over) return
    const words = typeof message === "string"
    const bytes = words ? utf8(message) : message
    const out = this.out.get(stream) ?? new Out()
    this.out.set(stream, out)
    out.queue.push({ bytes, at: 0, text: words, taken })
    out.waiting += bytes.byteLength
    this.pump(stream, out)
  }

  /** Ends a stream once what it was given has gone. */
  finish(stream: number, code = 1000) {
    if (this.over) return
    const out = this.out.get(stream) ?? new Out()
    this.out.set(stream, out)
    const bytes = new Uint8Array(2)
    new DataView(bytes.buffer).setUint16(0, code)
    out.queue.push({ bytes, at: 0, text: false, taken: undefined, end: true })
    this.pump(stream, out)
  }

  /** What a stream was given that the other end has not taken. */
  behind(stream: number): number {
    const out = this.out.get(stream)
    return out ? out.waiting + out.untaken : 0
  }

  /** Lets a stream go, both ways: nothing more of it is sent or heard. */
  drop(stream: number) {
    this.out.delete(stream)
    this.parts.delete(stream)
    this.owedAcks.delete(stream)
    this.heard.delete(stream)
  }

  end() {
    this.over = true
    clearTimeout(this.timer)
    this.out.clear()
    this.parts.clear()
    this.heard.clear()
    this.ready.length = 0
  }

  private pump(stream: number, out: Out) {
    while (out.untaken < windowBytes) {
      const [one] = out.queue
      if (!one) return
      const part = one.bytes.subarray(one.at, one.at + partBytes)
      one.at += part.byteLength
      const last = one.at >= one.bytes.byteLength
      const frame = new Uint8Array(head + part.byteLength)
      frame[0] = data
      new DataView(frame.buffer).setUint32(1, stream)
      frame[5] = (last ? lastPart : 0) | (one.text ? isText : 0) | (one.end ? isEnd : 0)
      frame.set(part, head)
      if (one.end) {
        this.out.delete(stream)
        this.queue(frame)
        return
      }
      out.waiting -= part.byteLength
      out.untaken += part.byteLength
      out.sent += part.byteLength
      if (last) {
        out.queue.shift()
        if (one.taken) {
          if (out.sent === out.taken) queueMicrotask(one.taken)
          else out.owed.push({ end: out.sent, taken: one.taken })
        }
      }
      this.queue(frame)
    }
  }

  private queue(plain: Uint8Array) {
    if (this.over) return
    this.ready.push(plain)
    this.drain()
  }

  /** Sends what is ready, no faster than an end may: the relay cuts off one that goes past it. */
  private drain() {
    if (this.timer !== undefined) return
    const now = Date.now()
    this.allowance = Math.min(
      bytesPerSecond,
      this.allowance + ((now - this.filled) / 1000) * bytesPerSecond,
    )
    this.filled = now
    while (this.ready.length > 0) {
      if (this.allowance <= 0) {
        this.timer = setTimeout(() => {
          this.timer = undefined
          this.drain()
        }, 20)
        return
      }
      const plain = this.ready.shift()!
      this.allowance -= plain.byteLength + frameCost
      this.put(plain)
    }
  }

  receive(plain: Uint8Array) {
    if (this.over) return
    if (plain[0] === said) {
      let message: Control
      try {
        message = JSON.parse(text(plain.subarray(1))) as Control
        if (typeof message !== "object" || message === null || typeof message.t !== "string")
          throw new Error("no kind")
      } catch {
        return this.on.broken("not a message")
      }
      if (message.t === "took") return this.took(Number(message.id), Number(message.bytes))
      return this.on.control(message)
    }
    if (plain[0] !== data || plain.byteLength < head) return this.on.broken("not a message")
    const stream = new DataView(plain.buffer, plain.byteOffset, plain.byteLength).getUint32(1)
    const flags = plain[5]!
    const part = plain.subarray(head)
    // A stream this end let go of: what was still on its way.
    if (!this.heard.has(stream)) return
    if ((flags & isEnd) !== 0) {
      if (part.byteLength !== 2) return this.on.broken("not an end")
      const code = new DataView(part.buffer, part.byteOffset, 2).getUint16(0)
      this.parts.delete(stream)
      this.owedAcks.delete(stream)
      this.heard.delete(stream)
      return this.on.over(stream, code)
    }
    const kept = this.parts.get(stream) ?? { parts: [], size: 0 }
    if (kept.size + part.byteLength > this.maxMessageBytes) {
      this.drop(stream)
      if (this.on.oversized) return this.on.oversized(stream)
      return this.on.broken("a message is too large")
    }
    if (this.on.acceptPart && !this.on.acceptPart(stream, part.byteLength)) {
      this.drop(stream)
      if (this.on.busy) return this.on.busy(stream)
      return this.on.broken("message budget exhausted")
    }
    kept.parts.push(part)
    kept.size += part.byteLength
    this.acknowledge(stream, part.byteLength)
    if ((flags & lastPart) === 0) {
      this.parts.set(stream, kept)
      return
    }
    this.parts.delete(stream)
    this.on.message(stream, { text: (flags & isText) !== 0, bytes: concat(...kept.parts) })
  }

  /** Told in quarters of a window, and what is left a moment later. */
  private acknowledge(stream: number, bytes: number) {
    if (bytes === 0) return
    const owed = (this.owedAcks.get(stream) ?? 0) + bytes
    this.owedAcks.set(stream, owed)
    const tell = () => {
      const now = this.owedAcks.get(stream)
      if (now === undefined || now === 0 || this.over) return
      this.owedAcks.set(stream, 0)
      this.control({ t: "took", id: stream, bytes: now })
    }
    if (owed >= windowBytes / 4) tell()
    else if (owed === bytes) setTimeout(tell, 10)
  }

  private took(stream: number, bytes: number) {
    const out = this.out.get(stream)
    if (!out) return
    if (!Number.isSafeInteger(bytes) || bytes < 0 || bytes > out.untaken)
      return this.on.broken("took more than it was sent")
    out.untaken -= bytes
    out.taken += bytes
    while (out.owed[0] && out.owed[0].end <= out.taken) out.owed.shift()!.taken()
    this.pump(stream, out)
  }
}
