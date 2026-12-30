// All that a container reaches (box.ts): what it asks of the web by HTTP and HTTPS, on their own
// ports. Cloudflare lets nothing else out of it. For HTTPS the container is answered here, by a
// certificate that it is told to trust, so what its programs send that way passes here readable. None
// of it is looked at, kept or logged: requests and bytes are counted, and nothing more.
import { WorkerEntrypoint } from "cloudflare:workers"
import { isHookOf } from "../address.ts"
import type { Env } from "../guard.ts"
import { isPublic } from "../public.ts"
import ipaddr from "ipaddr.js"

const no = (status: number, why: string) => new Response(`throne: ${why}\n`, { status })
/** How long what a name stands for is believed. */
const believedMs = 60_000
/** The names asked for of late, and whether all that each stands for is public. */
const known = new Map<string, { readonly fine: Promise<boolean>; readonly until: number }>()
const publicly = (one: string) => ipaddr.isValid(one) && ipaddr.process(one).range() === "unicast"

/** What was carried is told after so much of it. */
const tellBytes = 4 << 20

/** Reached by a container alone: its object names it and its machine in `props`. */
export class BoxNet extends WorkerEntrypoint<
  Env,
  { readonly box: string; readonly script: string }
> {
  private counted(requests: number, bytes: number): Promise<boolean> {
    const { BOXES } = this.env
    return Promise.resolve(
      BOXES!.get(BOXES!.idFromString(this.ctx.props.box)).asked(requests, bytes),
    )
  }
  override async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url)
    const { script } = this.ctx.props
    if (!(await this.counted(1, 0)))
      return no(429, "the programs of this run have asked as much of the web as they may")
    // The site and its pages know who is signed in by more than what is asked: nothing here is.
    const own = [this.env.SITE, this.env.PAGES ?? this.env.SITE].map((one) => new URL(one).hostname)
    const host = url.hostname.replace(/\.$/, "").toLowerCase()
    if (own.includes(host) || isHookOf(script, url))
      return no(403, "a program of a job does not reach the throne that runs it")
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
        body: request.body === null ? null : this.counting(request.body),
        signal,
        redirect: "manual",
        cache: "no-store",
        cf: { cacheEverything: false },
      } as RequestInit)
      return answer.body === null ? answer : new Response(this.counting(answer.body), answer)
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
  /** The same bytes, counted, and ended once there are too many. */
  private counting(body: ReadableStream<Uint8Array>): ReadableStream<Uint8Array> {
    let untold = 0
    return body.pipeThrough(
      new TransformStream<Uint8Array, Uint8Array>({
        transform: async (bytes, to) => {
          untold += bytes.length
          if (untold >= tellBytes) {
            const now = untold
            untold = 0
            if (!(await this.counted(0, now))) return to.error(new Error("that is too much"))
          }
          to.enqueue(bytes)
        },
        flush: async () => void (untold > 0 && (await this.counted(0, untold))),
      }),
    )
  }
}
