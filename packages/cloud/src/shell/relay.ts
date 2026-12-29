// How the Linux in the browser reaches the internet: many TCP lines over one WebSocket of its page's,
// which the door answers (the other end is ui/src/linux/net.ts). The web and SSH alone, by public names
// alone, and as much as the machine's limits give it. What passes is not looked at, kept or logged: an
// HTTPS line is sealed between the program and whom it speaks to.
//
// Any program in that Linux speaks here, so nothing it says is trusted. It gets no further than anyone
// on the internet would: no cookie or token goes along, a name is looked up here and the line goes to
// the address that was looked at, and neither the site nor its pages' origin is among them.
//
// Frames: [type u8][line u32 LE][payload].
//   open   there: [port u16 LE][name], and back, empty, once the line is there
//   data   either way, 64 KB at most
//   taken  [bytes u32 LE] of that line that whoever heard them is done with
//   close  [why u8]
//   mark   [word], of line 0: the page says it back, and so has read all that was sent before it
// Neither side has more under way than the other has room for: accounts share this isolate's memory,
// and a slow line, or a program that doesn't read, is to fill none of it. What the page says of itself
// is believed only where it can't be otherwise: a word that is made up here is known to its reader
// alone. A frame costs something whatever is in it, here and in what the machine may carry in a day.
import { connect } from "cloudflare:sockets"
import { randomBytes } from "node:crypto"
import ipaddr from "ipaddr.js"
import { relayDoor } from "../address.ts"
import { inTime } from "../agents/time.ts"
import type { Env } from "../guard.ts"
import { isPublic } from "../public.ts"
import type { Asked, Told } from "./link.ts"

export const kinds = { open: 1, data: 2, taken: 3, close: 4, mark: 5 }
/** Why a line is refused or ended. */
export const reasons = {
  ended: 2,
  invalid: 0x41,
  unreachable: 0x42,
  blocked: 0x48,
  throttled: 0x49,
}
export const mostFrame = 1 << 16
/** Under way to the page: of one line, until its program has read it, and of all, until the page has it. */
const toProgram = 1 << 19
const toPage = 1 << 21
/** What a frame takes beside what is in it. */
export const frameCost = 128
/** After so much to the page comes a mark. */
const markEvery = 1 << 16
/** A page that has so much to come and reads none of it is left: answers to it have to go somewhere. */
const mostToPage = toPage + (1 << 20)
/** From the page, of one line and with what its frames cost, until the far side took it. */
export const toFar = 1 << 17
/** Lines that one relay looks after, those included that are still asked about. */
const mostHere = 64
/** How long the far side has to answer at all. */
const dialMs = 15_000
const ports = new Set([22, 80, 443])
/** The guard hears what was carried after this much, or this long. */
const tellBytes = 1 << 20
const tellMs = 15_000

export const netOf = (env: Pick<Env, "SHELL_NET">): boolean => env.SHELL_NET === "on"

interface Line {
  readonly opened: Promise<unknown>
  readonly readable: ReadableStream<Uint8Array>
  readonly writable: WritableStream<Uint8Array>
  close(): Promise<void>
}
/** The two things that reach outside. A test, which asks nobody there, puts its own in their place. */
export const outside = {
  /** The addresses that a name has, by a resolver that no private name is known to. */
  addresses: async (name: string): Promise<ReadonlyArray<string>> => {
    const answer = await fetch(
      `https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(name)}&type=A`,
      { headers: { accept: "application/dns-json" }, signal: AbortSignal.timeout(5000) },
    )
    if (!answer.ok) return []
    const { Answer = [] } = (await answer.json()) as {
      Answer?: ReadonlyArray<{ type: number; data: string }>
    }
    return Answer.filter((one) => one.type === 1).map((one) => one.data)
  },
  dial: (address: string, port: number): Line =>
    connect({ hostname: address, port }, { allowHalfOpen: true, secureTransport: "off" }) as never,
}

/** Names that stand for whatever address is written in them: they would count as names, and are none. */
const written = /(^|\.)(nip\.io|sslip\.io|xip\.io|traefik\.me|backname\.io|ip\.addr\.tools)$/
/** Where a line to this name goes, or undefined for one that is not to be had. */
export async function reach(
  name: string,
  port: number,
  own: ReadonlyArray<string>,
): Promise<string | undefined> {
  const host = name.toLowerCase().replace(/\.$/, "")
  if (!ports.has(port) || host.length > 253 || !/^[a-z0-9_-]+(\.[a-z0-9_-]+)+$/.test(host))
    return undefined
  // A name, not an address in any way of writing one: a machine that has only that is no public one.
  if (ipaddr.isValid(host) || /^[\d.]+$|(^|\.)0x/.test(host) || written.test(host)) return undefined
  const url = URL.parse(`https://${host}/`)
  if (!url || !isPublic(url) || own.includes(url.hostname)) return undefined
  const all = await outside.addresses(host).catch(() => [])
  // One address among them that is not public is enough: whoever wrote it means to get inside.
  const fine = (one: string) => ipaddr.isValid(one) && ipaddr.process(one).range() === "unicast"
  return all.length > 0 && all.every(fine) ? all[0] : undefined
}

export const frame = (type: number, id: number, payload: Uint8Array = new Uint8Array(0)) => {
  const out = new Uint8Array(5 + payload.length)
  out[0] = type
  new DataView(out.buffer).setUint32(1, id, true)
  out.set(payload, 5)
  return out
}

/** At the door: the page's socket, for as long as the guard keeps the line that it is counted by. */
export async function relay(
  request: Request,
  guard: { fetch(request: Request): Promise<Response> },
  env: Pick<Env, "SHELL" | "SHELL_NET" | "SITE" | "PAGES">,
): Promise<Response> {
  if (!env.SHELL || !netOf(env)) return new Response("not found", { status: 404 })
  if (request.headers.get("upgrade")?.toLowerCase() !== "websocket")
    return new Response("expected a websocket", { status: 400 })
  const got = await guard.fetch(
    new Request(`${relayDoor}/ws/relay${new URL(request.url).search}`, {
      headers: { upgrade: "websocket" },
    }),
  )
  const counted = (got as { webSocket?: WebSocket }).webSocket
  if (!counted) return got
  ;(counted as WebSocket & { accept(): void }).accept()
  const own = [env.SITE, env.PAGES ?? env.SITE].map((one) => new URL(one).hostname)
  return serve(counted, own)
}

function serve(counted: WebSocket, own: ReadonlyArray<string>): Response {
  const { 0: client, 1: server } = new WebSocketPair()
  server.accept()
  server.binaryType = "arraybuffer"
  interface Open {
    writer?: WritableStreamDefaultWriter<Uint8Array>
    close: () => void
    /** What the page sent and the far side hasn't taken. */
    readonly queue: Uint8Array[]
    waiting: number
    writing: boolean
    /** What was sent to the page and its program hasn't read. */
    unread: number
  }
  const open = new Map<number, Open>()

  let carried = 0
  let over = false
  const ask = (asked: Asked) => {
    try {
      counted.send(JSON.stringify(asked))
    } catch {
      stop()
    }
  }
  const tell = () => {
    if (carried === 0) return
    const bytes = carried
    carried = 0
    ask({ bytes })
  }
  const count = (bytes: number) => {
    carried += bytes
    if (carried >= tellBytes) tell()
  }
  const telling = setInterval(tell, tellMs)
  /** What the guard was asked and hasn't answered, by the number of the question. */
  const asking = new Map<number, (why: string | undefined) => void>()
  let questions = 0
  /** Why not, or undefined where it may. */
  const may = (ssh: boolean, address?: string) =>
    new Promise<string | undefined>((done) => {
      const n = ++questions
      asking.set(n, done)
      ask({ n, ssh, ...(address === undefined ? {} : { address }) })
    })
  counted.addEventListener("message", ({ data }) => {
    const { n, why } = JSON.parse(String(data)) as Told
    asking.get(n)?.(why)
    asking.delete(n)
  })

  const stop = () => {
    if (over) return
    over = true
    tell()
    clearInterval(telling)
    for (const line of open.values()) line.close()
    open.clear()
    for (const done of asking.values()) done("over")
    asking.clear()
    wake()
    for (const one of [server, counted])
      try {
        one.close(1000, "over")
      } catch {
        // It is closed.
      }
  }

  /** Sent to the page, how much of that it has read, by its marks, and those who wait for it to be more. */
  let sent = 0
  let had = 0
  let marked = 0
  let marks: Array<{ readonly word: string; readonly sent: number }> = []
  const underWay = () => sent - had
  let waiting: Array<() => void> = []
  const wake = () => {
    const all = waiting
    waiting = []
    for (const one of all) one()
  }

  const send = (bytes: Uint8Array<ArrayBuffer>) => {
    try {
      server.send(bytes)
    } catch {
      return stop()
    }
    sent += bytes.length + frameCost
    // The runtime's own word too, where it has one, on what this socket still holds.
    if (underWay() > mostToPage || (server.bufferedAmount ?? 0) > mostToPage) stop()
  }
  const say = (type: number, id: number, payload?: Uint8Array) => {
    if (over) return
    send(frame(type, id, payload))
    if (over || sent - marked < markEvery) return
    const word = randomBytes(8)
    send(frame(kinds.mark, 0, word))
    marked = sent
    marks.push({ word: word.toString("hex"), sent })
  }
  /** The page has read as far as this. False where it says what it can't know. */
  const read = (word: string): boolean => {
    const at = marks.findIndex((one) => one.word === word)
    if (at < 0) return false
    had = marks[at]!.sent
    marks = marks.slice(at + 1)
    wake()
    return true
  }
  /** Sends on what waits for a line, one after the other, and tells the page as it is gone. */
  const forward = async (id: number, line: Open): Promise<void> => {
    if (line.writing) return
    line.writing = true
    try {
      for (let one; (one = line.queue.shift()) && open.get(id) === line;) {
        await line.writer!.write(one)
        line.waiting -= one.length + frameCost
        const taken = new Uint8Array(4)
        new DataView(taken.buffer).setUint32(0, one.length, true)
        if (open.get(id) === line) say(kinds.taken, id, taken)
      }
    } catch {
      if (open.get(id) === line) end(id, reasons.unreachable)
    } finally {
      line.writing = false
    }
  }
  const end = (id: number, reason: number) => {
    const line = open.get(id)
    open.delete(id)
    line?.close()
    wake()
    say(kinds.close, id, new Uint8Array([reason]))
  }

  const begin = async (id: number, payload: Uint8Array) => {
    if (id === 0 || open.has(id) || payload.length < 3) return end(id, reasons.invalid)
    if (open.size >= mostHere) return say(kinds.close, id, new Uint8Array([reasons.throttled]))
    const port = new DataView(payload.buffer, payload.byteOffset).getUint16(0, true)
    const name = new TextDecoder().decode(payload.subarray(2))
    const line: Open = {
      close: () => {},
      queue: [],
      waiting: 0,
      writing: false,
      unread: 0,
    }
    open.set(id, line)
    const mine = () => open.get(id) === line
    // Whatever comes of it, it is one line for the guard from here until it is over.
    try {
      const ssh = port === 22
      if ((await may(ssh)) !== undefined) return mine() ? end(id, reasons.throttled) : undefined
      const address = mine() ? await reach(name, port, own) : undefined
      if (!mine()) return
      if (address === undefined) return end(id, reasons.blocked)
      if ((await may(ssh, address)) !== undefined)
        return mine() ? end(id, reasons.throttled) : undefined
      if (!mine()) return
      const socket = outside.dial(address, port)
      line.close = () => void socket.close().catch(() => undefined)
      await inTime(socket.opened, dialMs)
      if (!mine()) return line.close()
      line.writer = socket.writable.getWriter()
      say(kinds.open, id)
      const reader = socket.readable.getReader()
      for (;;) {
        while (mine() && (line.unread >= toProgram || underWay() >= toPage))
          await new Promise<void>((done) => waiting.push(done))
        if (!mine()) return
        const { done, value } = await reader.read()
        if (!mine()) return
        if (done) break
        count(value.length)
        line.unread += value.length
        for (let at = 0; at < value.length; at += mostFrame)
          say(kinds.data, id, value.subarray(at, at + mostFrame))
      }
      end(id, reasons.ended)
    } catch {
      if (mine()) end(id, reasons.unreachable)
    } finally {
      if (!over) ask({ over: 1 })
    }
  }

  server.addEventListener("message", ({ data }) => {
    if (typeof data === "string" || over) return
    const packet = new Uint8Array(data as ArrayBuffer)
    // The page's own code sends no such thing.
    if (packet.length < 5 || packet.length > 5 + mostFrame) return stop()
    const [type] = packet
    const id = new DataView(packet.buffer).getUint32(1, true)
    const payload = packet.subarray(5)
    count(payload.length + frameCost)
    if (type === kinds.open) return void begin(id, payload)
    if (type === kinds.mark) {
      if (!read(Buffer.from(payload).toString("hex"))) stop()
      return
    }
    const line = open.get(id)
    // One that ended here while the page still spoke to it.
    if (!line) return
    if (type === kinds.close) {
      open.delete(id)
      line.close()
      wake()
    } else if (type === kinds.taken) {
      const bytes = payload.length === 4 ? new DataView(packet.buffer).getUint32(5, true) : Infinity
      // More than its program was ever sent.
      if (bytes > line.unread) return stop()
      line.unread -= bytes
      wake()
    } else if (type === kinds.data) {
      // Nothing is sent before the line is there, nor nothing at all, nor more than there is room for.
      if (!line.writer || payload.length === 0) return stop()
      line.waiting += payload.length + frameCost
      if (line.waiting > toFar) return stop()
      line.queue.push(payload)
      void forward(id, line)
    } else stop()
  })
  for (const one of [server, counted]) {
    one.addEventListener("close", stop)
    one.addEventListener("error", stop)
  }
  return new Response(null, { status: 101, webSocket: client })
}
