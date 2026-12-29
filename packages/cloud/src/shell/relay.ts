// How the Linux in the browser reaches the internet: Wisp (github.com/MercuryWorkshop/wisp-protocol,
// version 1), many TCP lines over one WebSocket of the page's, which the door answers. The web and SSH
// alone, by public names alone, and as much as the deployment gives a machine. What passes is not
// looked at, kept or logged: an HTTPS line is sealed between the program and whom it speaks to.
//
// Any program in that Linux speaks here, so nothing it says is trusted. It gets no further than anyone
// on the internet would: no cookie or token goes along, a name is looked up here and the line goes to
// the address that was looked at, and neither the site nor its pages' origin is among them.
import { connect } from "cloudflare:sockets"
import ipaddr from "ipaddr.js"
import { personsPage } from "../address.ts"
import type { Env } from "../guard.ts"
import { isPublic } from "../public.ts"

const CONNECT = 1
const DATA = 2
const CONTINUE = 3
const CLOSE = 4
/** Why a line is refused or ended, as Wisp says it. */
const why = { ended: 0x02, invalid: 0x41, unreachable: 0x42, blocked: 0x48, throttled: 0x49 }
/** How many packets a line may send before it hears that there is room again. */
const room = 64
const ports = new Set([22, 80, 443])
/** The guard hears what was carried after this much, or this long. */
const tellBytes = 1 << 20
const tellMs = 15_000

export interface NetLimits {
  /** Connections at a time. */
  readonly lines: number
  /** Bytes a day, both ways. */
  readonly bytes: number
}
export const netOf = (env: Pick<Env, "SHELL_NET">): NetLimits | undefined =>
  env.SHELL_NET ? (JSON.parse(env.SHELL_NET) as NetLimits) : undefined

interface Line {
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
  if (ipaddr.isValid(host) || /^[\d.]+$|(^|\.)0x/.test(host)) return undefined
  if (!isPublic(new URL(`https://${host}/`)) || own.includes(host)) return undefined
  const all = await outside.addresses(host).catch(() => [])
  // One address among them that is not public is enough: whoever wrote it means to get inside.
  const fine = (one: string) => ipaddr.isValid(one) && ipaddr.process(one).range() === "unicast"
  return all.length > 0 && all.every(fine) ? all[0] : undefined
}

const u32 = (n: number) => {
  const out = new Uint8Array(4)
  new DataView(out.buffer).setUint32(0, n, true)
  return out
}

/** At the door: the page's socket, for as long as the guard keeps the line that it is counted by. */
export async function relay(
  request: Request,
  guard: { fetch(request: Request): Promise<Response> },
  env: Pick<Env, "SHELL" | "SHELL_NET" | "SITE" | "PAGES">,
): Promise<Response> {
  const limits = netOf(env)
  if (!env.SHELL || !limits) return new Response("not found", { status: 404 })
  if (request.headers.get("upgrade")?.toLowerCase() !== "websocket")
    return new Response("expected a websocket", { status: 400 })
  const got = await guard.fetch(
    new Request(`${personsPage}/ws/relay`, { headers: { upgrade: "websocket" } }),
  )
  const counted = (got as { webSocket?: WebSocket }).webSocket
  if (!counted) return got
  ;(counted as WebSocket & { accept(): void }).accept()
  const own = [env.SITE, env.PAGES ?? env.SITE].map((one) => new URL(one).hostname)
  return serve(counted, limits, own)
}

function serve(counted: WebSocket, limits: NetLimits, own: ReadonlyArray<string>): Response {
  const { 0: client, 1: server } = new WebSocketPair()
  server.accept()
  server.binaryType = "arraybuffer"
  interface Open {
    writer?: WritableStreamDefaultWriter<Uint8Array>
    close: () => void
    queue: Promise<void>
    taken: number
    waiting: number
  }
  const open = new Map<number, Open>()

  let carried = 0
  let over = false
  const tell = () => {
    if (carried === 0) return
    const bytes = String(carried)
    carried = 0
    try {
      counted.send(bytes)
    } catch {
      stop()
    }
  }
  const count = (bytes: number) => {
    carried += bytes
    if (carried >= tellBytes) tell()
  }
  const telling = setInterval(tell, tellMs)
  const stop = () => {
    if (over) return
    over = true
    tell()
    clearInterval(telling)
    for (const line of open.values()) line.close()
    open.clear()
    for (const one of [server, counted])
      try {
        one.close(1000, "over")
      } catch {
        // It is closed.
      }
  }

  const say = (type: number, id: number, payload: Uint8Array) => {
    const packet = new Uint8Array(5 + payload.length)
    packet[0] = type
    new DataView(packet.buffer).setUint32(1, id, true)
    packet.set(payload, 5)
    try {
      server.send(packet)
    } catch {
      stop()
    }
  }
  const end = (id: number, reason: number) => {
    const line = open.get(id)
    open.delete(id)
    line?.close()
    say(CLOSE, id, new Uint8Array([reason]))
  }

  const begin = async (id: number, payload: Uint8Array) => {
    if (id === 0 || open.has(id) || payload.length < 4) return end(id, why.invalid)
    if (open.size >= limits.lines) return say(CLOSE, id, new Uint8Array([why.throttled]))
    const port = new DataView(payload.buffer, payload.byteOffset).getUint16(1, true)
    const name = new TextDecoder().decode(payload.subarray(3)).replace(/\0+$/, "")
    const line: Open = { close: () => {}, queue: Promise.resolve(), taken: 0, waiting: 0 }
    open.set(id, line)
    // What it sends meanwhile waits for the line (`line.queue`).
    let begun = () => {}
    line.queue = new Promise((done) => (begun = done))
    const address = payload[0] === 1 ? await reach(name, port, own) : undefined
    if (open.get(id) !== line) return begun()
    if (address === undefined) {
      begun()
      return end(id, why.blocked)
    }
    try {
      const socket = outside.dial(address, port)
      line.close = () => void socket.close().catch(() => undefined)
      line.writer = socket.writable.getWriter()
      begun()
      const reader = socket.readable.getReader()
      for (;;) {
        const { done, value } = await reader.read()
        if (open.get(id) !== line) return
        if (done) break
        count(value.length)
        say(DATA, id, value)
      }
      end(id, why.ended)
    } catch {
      begun()
      if (open.get(id) === line) end(id, why.unreachable)
    }
  }

  server.addEventListener("message", ({ data }) => {
    if (typeof data === "string" || over) return
    const packet = new Uint8Array(data as ArrayBuffer)
    if (packet.length < 5) return
    const id = new DataView(packet.buffer).getUint32(1, true)
    const payload = packet.subarray(5)
    if (packet[0] === CONNECT) return void begin(id, payload)
    const line = open.get(id)
    if (!line) return
    if (packet[0] === CLOSE) {
      open.delete(id)
      line.close()
    } else if (packet[0] === DATA) {
      // More than it was told there is room for is held for nobody.
      if (++line.waiting > room * 2) return end(id, why.throttled)
      count(payload.length)
      line.queue = line.queue
        .then(async () => {
          await line.writer?.write(payload.slice())
          line.waiting--
          if (++line.taken % (room / 2) === 0) say(CONTINUE, id, u32(room - line.waiting))
        })
        .catch(() => void (open.get(id) === line && end(id, why.unreachable)))
    }
  })
  for (const one of [server, counted]) {
    one.addEventListener("close", stop)
    one.addEventListener("error", stop)
  }
  say(CONTINUE, 0, u32(room))
  return new Response(null, { status: 101, webSocket: client })
}
