// All that a container reaches (box.ts): what it asks of the web by HTTP and HTTPS, on their own
// ports. Cloudflare lets nothing else out of it. For HTTPS the container is answered here, by a
// certificate that it is told to trust, so what its programs send that way passes here readable. None
// of it is looked at, kept or logged: requests and bytes are counted, and nothing more.
import { WorkerEntrypoint } from "cloudflare:workers"
import { isHookOf } from "../address.ts"
import { inTime } from "../agents/time.ts"
import type { Env } from "../guard.ts"
import { isPublic } from "../public.ts"
import ipaddr from "ipaddr.js"

const no = (status: number, why: string) => new Response(`throne: ${why}\n`, { status })
/**
 * How much room a piece of a stream is read into, where the stream lets that be said (else it comes in a
 * few kilobytes). The room is memory from before the first byte is there, however few then come.
 */
const largePiece = 64 << 10
const smallPiece = 4 << 10
function byPieces(body: ReadableStream<Uint8Array>) {
  let own: ReadableStreamBYOBReader | undefined
  try {
    own = body.getReader({ mode: "byob" })
  } catch {
    // One that was made of pieces has its own.
  }
  if (own) {
    const reader = own
    return {
      read: async (room: number) => {
        const { done, value } = await reader.read(new Uint8Array(room))
        return done ? undefined : (value as Uint8Array)
      },
      cancel: (why: unknown) => reader.cancel(why),
    }
  }
  const reader = body.getReader()
  return {
    read: async (_room: number) => {
      const { done, value } = await reader.read()
      return done ? undefined : value
    },
    cancel: (why: unknown) => reader.cancel(why),
  }
}
/** How long what a name stands for is believed. */
const believedMs = 60_000
/** The names asked for of late, and whether all that each stands for is public. */
const known = new Map<string, { readonly fine: Promise<boolean>; readonly until: number }>()
const publicly = (one: string) => ipaddr.isValid(one) && ipaddr.process(one).range() === "unicast"

/**
 * What is carried is counted before it passes, so that what is broken off is counted too: at first as much
 * as is said to come, or so much, then ever more at a time. What wasn't needed is given back at the end.
 */
const firstBytes = 64 << 10
const mostBytes = 4 << 20
/**
 * What of all containers' web is held in this isolate, which many accounts' may be in: the room that each
 * way of each request under way reads into, from before the read until the piece has passed. Each has at
 * least a small one, so that none waits for another; a large one only while all together stay under
 * `most`. So it is `most`, and `smallPiece` for each way under way, however many accounts' there are.
 */
export const held = { now: 0, top: 0, most: 8 << 20 }
/**
 * Looks again by the clock: a request that waits for what another one does is ended by the runtime as one
 * that hangs, for it has nothing of its own under way.
 */
const again = () => new Promise<void>((done) => setTimeout(done, 20 + Math.random() * 60))
const hold = (bytes: number) => {
  held.now += bytes
  held.top = Math.max(held.top, held.now)
}
/** How long a piece may wait for whoever it is for. */
const takenMs = 60_000
/** How many requests of one container are under way at once; the next one waits for its turn. */
const mostAtOnce = 32
const underWay = new Map<string, number>()
/** The containers whose run has asked as much as it may, and since when: while they are ended nobody is asked for them. */
const spent = new Map<string, number>()
const spentMs = 5_000

/** Reached by a container alone: its object names it and its machine in `props`. */
export class BoxNet extends WorkerEntrypoint<
  Env,
  { readonly box: string; readonly script: string }
> {
  private async counted(requests: number, bytes: number): Promise<boolean> {
    const { BOXES } = this.env
    const { box } = this.ctx.props
    if (Date.now() - (spent.get(box) ?? 0) < spentMs) return false
    const how = await BOXES!.get(BOXES!.idFromString(box)).asked(requests, bytes)
    if (how === "spent") {
      if (spent.size > 1000) spent.clear()
      spent.set(box, Date.now())
    }
    return how === "fine"
  }
  /** Waits for a turn among the container's own requests; what it answers gives it back, once. */
  private async turn(): Promise<() => void> {
    const { box } = this.ctx.props
    while ((underWay.get(box) ?? 0) >= mostAtOnce) await again()
    underWay.set(box, (underWay.get(box) ?? 0) + 1)
    let over = false
    return () => {
      if (over) return
      over = true
      const n = underWay.get(box)! - 1
      if (n > 0) underWay.set(box, n)
      else underWay.delete(box)
    }
  }
  override async fetch(request: Request): Promise<Response> {
    const back = await this.turn()
    // One that the program gave up holds no turn.
    request.signal.addEventListener("abort", back)
    let streams = false
    try {
      return await this.answer(request, () => {
        streams = true
        return back
      })
    } finally {
      if (!streams) back()
    }
  }
  /** `streams`: called where the answer goes on after this; what it gives is to be called at its end. */
  private async answer(request: Request, streams: () => () => void): Promise<Response> {
    const url = new URL(request.url)
    const { script } = this.ctx.props
    if (!(await this.counted(1, 0)))
      return no(429, "the programs of this run have asked as much of the web as they may")
    // The site and its pages know who is signed in by more than what is asked: nothing here is.
    const own = [this.env.SITE, this.env.PAGES ?? this.env.SITE].map((one) => new URL(one).hostname)
    const host = url.hostname.replace(/\.$/, "").toLowerCase()
    if (own.includes(host) || isHookOf(script, url))
      return no(403, "a program of a job does not reach the throne that runs it")
    // Another port is written in what is asked for alone: the container reaches none.
    if (url.port !== "")
      return no(403, "a program reaches the web on its own ports, 80 for HTTP and 443 for HTTPS")
    if (!isPublic(url)) return no(403, `the cloud reaches public addresses only, not ${url.host}`)
    if (!(await this.reaches(host)))
      return no(
        403,
        `the cloud reaches public addresses only, and ${url.host} has none, or another too`,
      )
    if (request.headers.has("upgrade"))
      return no(501, "a program here speaks HTTP and HTTPS, and opens no WebSocket")
    const { method, headers, signal } = request
    try {
      const answer = await this.out(url, {
        method,
        headers,
        body:
          request.body === null
            ? null
            : this.counting(request.body, headers.get("content-length"), signal),
        signal,
        redirect: "manual",
        cache: "no-store",
        cf: { cacheEverything: false },
      } as RequestInit)
      return answer.body === null
        ? answer
        : new Response(
            this.counting(answer.body, answer.headers.get("content-length"), signal, streams()),
            answer,
          )
    } catch {
      return no(502, `${url.host} did not answer`)
    }
  }
  /**
   * Whether this name stands for public addresses alone. A place that a site sends a program on to is
   * asked for anew, and is looked at as the first was.
   */
  private reaches(host: string): Promise<boolean> {
    // An address was looked at as it is written.
    if (ipaddr.isValid(host.replace(/^\[|\]$/g, ""))) return Promise.resolve(true)
    const now = Date.now()
    const had = known.get(host)
    if (had && had.until > now) return had.fine
    if (known.size > 500) known.clear()
    const fine = this.addresses(host).then(
      (all) => all.length > 0 && all.every(publicly),
      () => false,
    )
    known.set(host, { fine, until: now + believedMs })
    // One that couldn't be asked for is asked for again.
    void fine.then((yes) => void (yes || known.delete(host)))
    return fine
  }
  /** The addresses that a name has, by a resolver that no private name is known to. */
  protected async addresses(host: string): Promise<string[]> {
    const all = await Promise.all(
      ["A", "AAAA"].map(async (type) => {
        const answer = await fetch(
          `https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(host)}&type=${type}`,
          { headers: { accept: "application/dns-json" }, signal: AbortSignal.timeout(5000) },
        )
        if (!answer.ok) throw new Error("names can't be looked up")
        const { Answer = [] } = (await answer.json()) as {
          Answer?: ReadonlyArray<{ type: number; data: string }>
        }
        return Answer.filter((one) => one.type === (type === "A" ? 1 : 28)).map((one) => one.data)
      }),
    )
    return all.flat()
  }
  /** Past every check. */
  protected out(url: URL, init: RequestInit): Promise<Response> {
    return fetch(url.href, init)
  }
  /**
   * The same bytes, each counted before it passes, and ended once there are too many, or as soon as whoever
   * they are for takes none for a minute. One piece is held at a time.
   */
  private counting(
    body: ReadableStream<Uint8Array>,
    comes: string | null,
    signal: AbortSignal,
    over: () => void = () => {},
  ): ReadableStream<Uint8Array> {
    const said = Number(comes ?? "")
    let next = Number.isSafeInteger(said) && said > 0 ? Math.min(said, mostBytes) : firstBytes
    let left = 0
    const { readable, writable } = new IdentityTransformStream()
    const { read, cancel } = byPieces(body)
    const writer = writable.getWriter()
    const pass = async (piece: Uint8Array) => {
      left -= piece.length
      if (left < 0) {
        const more = Math.max(next, -left)
        next = Math.min(Math.max(next, firstBytes) * 2, mostBytes)
        left += more
        if (!(await this.counted(0, more))) throw new Error("that is too much")
      }
      await inTime(writer.write(piece), takenMs)
    }
    // One that was given up is read no further, so that what it holds is let go.
    const gone = () => void cancel(signal.reason).catch(() => undefined)
    signal.addEventListener("abort", gone)
    const all = async () => {
      try {
        for (;;) {
          let room = held.now + largePiece <= held.most ? largePiece : smallPiece
          hold(room)
          try {
            const piece = await read(room)
            if (!piece) break
            // One that came in pieces of its own may be larger.
            if (piece.length > room) {
              hold(piece.length - room)
              room = piece.length
            }
            await pass(piece)
          } finally {
            held.now -= room
          }
        }
        await writer.close()
      } catch (error) {
        await Promise.allSettled([cancel(error), writer.abort(error)])
      } finally {
        signal.removeEventListener("abort", gone)
        over()
        if (left > 0) await this.counted(0, -left).catch(() => undefined)
      }
    }
    this.ctx.waitUntil(all())
    return readable
  }
}
