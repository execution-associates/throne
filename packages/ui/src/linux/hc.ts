// herdr-core's framed protocol in a browser, over any two-way stream of bytes: JSON-RPC on channel 0,
// attach and event streams on the channels it hands out (server/src/hc.ts is the server's own).
// Frame: [channel u32 LE][kind u8][length u32 LE][payload].
export const Kind = { Data: 0, Credit: 1, Close: 2, Resize: 3, Focus: 4 } as const

export interface StreamHandler {
  readonly onData: (bytes: Uint8Array) => void
  readonly onClose: (reason: string) => void
}
export class HcError extends Error {
  constructor(
    message: string,
    readonly kind: string | undefined,
  ) {
    super(message)
  }
}

/** Anything longer is no frame of its own: what speaks is a program in the person's Linux. */
const mostFrame = 16 << 20
const text = new TextEncoder()
const words = new TextDecoder()
const json = (bytes: Uint8Array): any => {
  try {
    return JSON.parse(words.decode(bytes))
  } catch {
    return undefined
  }
}

export class Hc {
  private next = 1
  private readonly pending = new Map<
    number,
    { done: (value: any) => void; fail: (error: Error) => void }
  >()
  private readonly streams = new Map<number, StreamHandler>()
  /** What came on a channel before the answer that names it was read. */
  private readonly early = new Map<number, Array<readonly [number, Uint8Array]>>()
  private held: Uint8Array = new Uint8Array(0)
  /** Whether it has said hello, which is a line and not a frame. */
  private framed = false
  private over = false
  private greet!: { done: (core: string) => void; fail: (error: Error) => void }
  /** Its core's id, once it has said hello. */
  readonly hello = new Promise<string>((done, fail) => (this.greet = { done, fail }))

  constructor(
    private readonly write: (bytes: Uint8Array) => void,
    private readonly ended: () => void,
  ) {
    this.hello.catch(() => undefined)
    write(
      text.encode(
        `${JSON.stringify({ jsonrpc: "2.0", id: 0, method: "hello", params: { framed: true, generation: 1 } })}\n`,
      ),
    )
  }

  call<A = unknown>(method: string, params: object = {}): Promise<A> {
    if (this.over) return Promise.reject(new HcError("the shell has stopped", "unavailable"))
    const id = this.next++
    return new Promise<A>((done, fail) => {
      this.pending.set(id, { done, fail })
      this.send(0, Kind.Data, text.encode(JSON.stringify({ jsonrpc: "2.0", id, method, params })))
    })
  }
  open(channel: number, handler: StreamHandler): void {
    this.streams.set(channel, handler)
    const waiting = this.early.get(channel) ?? []
    this.early.delete(channel)
    for (const [kind, payload] of waiting) this.dispatch(channel, kind, payload)
  }
  send(channel: number, kind: number, payload: Uint8Array): void {
    if (this.over) return
    const frame = new Uint8Array(9 + payload.length)
    const head = new DataView(frame.buffer)
    head.setUint32(0, channel, true)
    head.setUint8(4, kind)
    head.setUint32(5, payload.length, true)
    frame.set(payload, 9)
    this.write(frame)
  }
  credit(channel: number, bytes: number): void {
    const payload = new Uint8Array(4)
    new DataView(payload.buffer).setUint32(0, bytes, true)
    this.send(channel, Kind.Credit, payload)
  }
  resize(channel: number, cols: number, rows: number): void {
    const payload = new Uint8Array(4)
    new DataView(payload.buffer).setUint16(0, cols, true)
    new DataView(payload.buffer).setUint16(2, rows, true)
    this.send(channel, Kind.Resize, payload)
  }
  close(channel: number): void {
    this.streams.delete(channel)
    this.send(channel, Kind.Close, new Uint8Array(0))
  }

  feed(chunk: Uint8Array): void {
    if (this.over) return
    if (this.held.length === 0) this.held = chunk
    else {
      const all = new Uint8Array(this.held.length + chunk.length)
      all.set(this.held)
      all.set(chunk, this.held.length)
      this.held = all
    }
    if (!this.framed) {
      const line = this.held.indexOf(10)
      if (line < 0) return
      const hello = json(this.held.subarray(0, line))
      if (typeof hello?.result?.core?.id !== "string") return this.end()
      this.framed = true
      this.held = this.held.subarray(line + 1)
      this.greet.done(hello.result.core.id)
    }
    while (this.held.length >= 9) {
      const head = new DataView(this.held.buffer, this.held.byteOffset)
      const length = head.getUint32(5, true)
      if (length > mostFrame) return this.end()
      if (this.held.length < 9 + length) return
      const channel = head.getUint32(0, true)
      const kind = head.getUint8(4)
      const payload = this.held.subarray(9, 9 + length)
      this.held = this.held.subarray(9 + length)
      this.dispatch(channel, kind, payload)
    }
  }
  private dispatch(channel: number, kind: number, payload: Uint8Array): void {
    if (channel === 0) {
      const said = kind === Kind.Data ? json(payload) : undefined
      const one = this.pending.get(said?.id)
      if (!one) return
      this.pending.delete(said.id)
      if (said.error)
        one.fail(new HcError(String(said.error.message ?? "it failed"), said.error.data?.kind))
      else one.done(said.result)
      return
    }
    const handler = this.streams.get(channel)
    if (!handler) {
      const waiting = this.early.get(channel) ?? []
      waiting.push([kind, payload.slice()])
      this.early.set(channel, waiting)
      return
    }
    if (kind === Kind.Data) handler.onData(payload)
    else if (kind === Kind.Close) {
      this.streams.delete(channel)
      handler.onClose(String(json(payload)?.reason ?? "closed"))
    }
  }
  /** It speaks no more. */
  end(): void {
    if (this.over) return
    this.over = true
    const gone = new HcError("the shell has stopped", "unavailable")
    this.greet.fail(gone)
    for (const one of this.pending.values()) one.fail(gone)
    this.pending.clear()
    for (const one of this.streams.values()) one.onClose("disconnected")
    this.streams.clear()
    this.ended()
  }
}
