// The internet of the Linux in this browser, as unkernel asks for it: each TCP line of a program's over
// one WebSocket to the machine's relay (cloud/src/shell/relay.ts, which has the frames). It says there
// how much of each line the programs have read, so that nothing piles up on the way.
const kinds = { open: 1, data: 2, taken: 3, close: 4, mark: 5 }
const refused = new Set([0x42, 0x48, 0x49])
const mostFrame = 1 << 16
/** Under way of one line, until the far side took it (relay.ts, `toFar`). */
const toFar = 1 << 17
/** What a frame counts beside what is in it (`frameCost`). */
const frameCost = 128
/** Said once so much was taken, and not for every piece. */
const tellLine = 1 << 16
/** After it was refused it is not asked at once again. */
const againMs = 3000

export interface NetEvents {
  onConnect(): void
  onData(data: Uint8Array): void
  onDrain(): void
  onClose(error: Error | null): void
}
interface Line {
  readonly events: NetEvents
  there: boolean
  out: Uint8Array[]
  outBytes: number
  /** Sent, and not taken by the far side yet. */
  underWay: number
  paused: boolean
  /** Came while the program wasn't reading. */
  held: Uint8Array[]
  /** Why it is over, for after what is held. */
  over?: { readonly error: Error | null }
  read: number
}
const frame = (type: number, id: number, payload: Uint8Array = new Uint8Array(0)) => {
  const out = new Uint8Array(5 + payload.length)
  out[0] = type
  new DataView(out.buffer).setUint32(1, id, true)
  out.set(payload, 5)
  return out
}
const u32 = (n: number) => {
  const out = new Uint8Array(4)
  new DataView(out.buffer).setUint32(0, n, true)
  return out
}
/** Names have no address here; each gets one of a range that is nobody's, 198.18.0.0/15. */
const first = (198 << 24) | (18 << 16)
const many = 1 << 17

export function backend(url: string) {
  let socket: Promise<WebSocket> | undefined
  let failed = -Infinity
  let next = 1
  const lines = new Map<number, Line>()
  const names = new Map<string, string>()
  const byAddress = new Map<string, string>()
  let named = 0

  const open = (): Promise<WebSocket> => {
    if (socket) return socket
    if (performance.now() - failed < againMs)
      return Promise.reject(new Error("the shell's internet is not there"))
    socket = new Promise<WebSocket>((done, fail) => {
      const made = new WebSocket(url)
      made.binaryType = "arraybuffer"
      made.onopen = () => done(made)
      made.onmessage = ({ data }) => heard(made, new Uint8Array(data as ArrayBuffer))
      made.onclose = () => {
        socket = undefined
        failed = performance.now()
        const error = new Error("the shell's internet is not there")
        fail(error)
        for (const [id, line] of lines) finish(id, line, error)
      }
    })
    return socket
  }
  const say = (type: number, id: number, payload?: Uint8Array) =>
    void socket?.then((one) => one.send(frame(type, id, payload))).catch(() => undefined)

  /** Over, once the program has read what came before. */
  const finish = (id: number, line: Line, error: Error | null) => {
    line.over ??= { error }
    if (line.held.length > 0) return
    if (lines.delete(id)) line.events.onClose(line.over.error)
  }
  const pass = (id: number, line: Line, bytes: Uint8Array) => {
    line.events.onData(bytes)
    line.read += bytes.length
    if (line.read < tellLine || line.over) return
    say(kinds.taken, id, u32(line.read))
    line.read = 0
  }
  const pump = (id: number, line: Line) => {
    if (!line.there || line.over) return
    const before = line.outBytes
    while (line.outBytes > 0 && line.underWay + frameCost < toFar) {
      const most = Math.min(mostFrame, toFar - line.underWay - frameCost)
      const packet = new Uint8Array(Math.min(most, line.outBytes))
      let at = 0
      while (at < packet.length) {
        const [piece] = line.out
        const part = piece!.subarray(0, packet.length - at)
        packet.set(part, at)
        at += part.length
        if (part.length === piece!.length) line.out.shift()
        else line.out[0] = piece!.subarray(part.length)
      }
      line.outBytes -= packet.length
      line.underWay += packet.length + frameCost
      say(kinds.data, id, packet)
    }
    if (line.outBytes < before) line.events.onDrain()
  }

  const heard = (_from: WebSocket, packet: Uint8Array) => {
    const id = new DataView(packet.buffer).getUint32(1, true)
    const payload = packet.subarray(5)
    // Said back: this page has all that came before, whoever is to read it.
    if (packet[0] === kinds.mark) return say(kinds.mark, 0, payload)
    const line = lines.get(id)
    if (!line) return
    if (packet[0] === kinds.open) {
      line.there = true
      line.events.onConnect()
      pump(id, line)
    } else if (packet[0] === kinds.data) {
      if (line.paused) line.held.push(payload)
      else pass(id, line, payload)
    } else if (packet[0] === kinds.taken) {
      line.underWay -= new DataView(packet.buffer).getUint32(5, true) + frameCost
      pump(id, line)
    } else if (packet[0] === kinds.close) {
      const why = payload[0] ?? 0
      finish(
        id,
        line,
        why === 2
          ? null
          : Object.assign(
              new Error("the line was ended"),
              refused.has(why) ? { code: "ECONNREFUSED" } : {},
            ),
      )
    }
  }

  return {
    connect({ host, port }: { host: string; port: number }, events: NetEvents) {
      const id = next++
      const line: Line = {
        events,
        there: false,
        out: [],
        outBytes: 0,
        underWay: 0,
        paused: false,
        held: [],
        read: 0,
      }
      lines.set(id, line)
      const name = new TextEncoder().encode(byAddress.get(host) ?? host)
      const asked = new Uint8Array(2 + name.length)
      new DataView(asked.buffer).setUint16(0, port, true)
      asked.set(name, 2)
      open().then(
        () => {
          if (lines.has(id)) say(kinds.open, id, asked)
        },
        (error: Error) => finish(id, line, error),
      )
      return {
        write(bytes: Uint8Array) {
          if (line.over || bytes.length === 0) return
          line.out.push(bytes.slice())
          line.outBytes += bytes.length
          pump(id, line)
        },
        // The far side is told as the line is closed; what it still says until then is heard.
        end() {},
        destroy() {
          if (!lines.delete(id)) return
          line.held = []
          if (!line.over) say(kinds.close, id, new Uint8Array([2]))
        },
        pause() {
          line.paused = true
        },
        resume() {
          line.paused = false
          while (!line.paused && line.held.length > 0 && lines.has(id))
            pass(id, line, line.held.shift()!)
          if (line.over && line.held.length === 0) finish(id, line, line.over.error)
        },
        get buffered() {
          return line.outBytes
        },
      }
    },
    lookup(name: string): Promise<string[]> {
      if (/^\d{1,3}(\.\d{1,3}){3}$/.test(name)) return Promise.resolve([name])
      let address = names.get(name)
      if (!address) {
        named = (named % (many - 2)) + 1
        const n = first + named
        address = [24, 16, 8, 0].map((by) => (n >>> by) & 255).join(".")
        const before = byAddress.get(address)
        if (before) names.delete(before)
        names.set(name, address)
        byAddress.set(address, name)
      }
      return Promise.resolve([address])
    },
    close() {
      void socket?.then((one) => one.close()).catch(() => undefined)
    },
  }
}
