// The way between the machine and the Linux in its person's browser, in the guard, which holds each
// socket so that the machine sleeps while nothing is said. Two kinds come here: the page that has the
// Linux (shell.ts says what goes over that one), and, from the door, a line for each relay to the
// internet that is open for it (relay.ts), which asks here before it opens a line of its own, is
// counted here and is ended here. What is counted is the account's, whatever pages and relays it has.
//
// Each says of which page it is, and which machine that page took itself to be at: a browser whose
// session became another person's goes on asking with the page of the first.
import { createHash, randomBytes } from "node:crypto"
import { askerOf, relayDoor } from "../address.ts"
import type { Limits } from "../limits.ts"

/** How long a page is taken for its person's without having been let in again: it opens anew before. */
const freshMs = 12 * 60_000
/** Longer than all that a page says at once: a screen with its history. */
const mostSaid = 1 << 20
/** How many relays one machine has at a time: one for each browser, and a page that was loaded again leaves one behind. */
const mostRelays = 4
/**
 * How much a page says at once, and then in a second: what it is asked it answers, and a change of its
 * terminals it tells ever more seldom while they go on (ui/src/linux/pace.ts). Each of these may wake
 * the machine, so a page that says more is not heard, and is told when to say it again.
 */
const talk = { answer: { most: 200, each: 200 }, fleet: { most: 20, each: 6_000 } } as const
/** How the page hears that it is another machine's, and has to end what it runs (ui/src/linux/shell.ts). */
export const anothers = 4409

interface Held {
  acceptWebSocket(socket: WebSocket, tags: string[]): void
  getWebSockets(tag: string): WebSocket[]
}
/** A page that has a Linux to offer: which browser it is in, for good, and what a person calls that. */
export interface Offer {
  readonly page: string
  readonly browser: string
  readonly label: string
}
interface Page extends Offer {
  readonly opened: number
  /** When its person last pressed or typed something there; 0 when they haven't yet. */
  readonly here: number
  /** A relay's: how many lines it has open. */
  readonly lines: number
  /** A relay that another took the place of: it is on its way out, and has no lines. */
  readonly over?: true
}
type Attached = WebSocket & {
  deserializeAttachment(): Page | null
  serializeAttachment(value: Page): void
  accept(): void
}
const pageOf = (socket: WebSocket): Page | undefined =>
  (socket as Attached).deserializeAttachment() ?? undefined

/** A whole number of things, which a report is and nothing else. */
const isCount = (n: unknown): n is number => Number.isSafeInteger(n) && (n as number) >= 0
/** What a relay asks and says (relay.ts), and what it hears: why not, or nothing where it may. */
export type Asked =
  /** `n` begins; then what its name stands for; then that so many are over. */
  | { readonly n: number; readonly ssh: boolean }
  | { readonly n: number; readonly ssh: boolean; readonly address: string; readonly host: string }
  | { readonly over: number }
  | { readonly bytes: number }
export interface Told {
  readonly n: number
  readonly why?: string
}

export class ShellLink {
  constructor(
    private readonly held: Held,
    private readonly storage: Pick<DurableObjectStorage, "kv">,
    private readonly machine: string,
    private readonly limits: Pick<
      Limits,
      "shellLine" | "shellHost" | "shellCarried" | "shellSpent" | "reach"
    >,
  ) {}

  /** The pages that have a Linux to offer: the one that its person was at last first, then the newest. */
  pages(): Offer[] {
    const all = this.held
      .getWebSockets("shell")
      .flatMap((one) => pageOf(one) ?? [])
      .filter((one) => Date.now() - one.opened < freshMs)
      .toSorted((a, b) => b.here - a.here || b.opened - a.opened)
    return [...new Map(all.toReversed().map((one) => [one.page, one] as const)).values()]
      .toReversed()
      .map(({ page, browser, label }) => ({ page, browser, label }))
  }
  private has(page: string): boolean {
    return this.pages().some((one) => one.page === page)
  }

  /**
   * What the disk in the browser is sealed with (ui/src/linux/disk.ts). It is only ever here and in an
   * open page: whoever has the browser after the person signed out has a disk that nobody can read, and
   * once the machine is deleted nobody has the key at all.
   */
  private key(): string {
    const { kv } = this.storage
    const kept = kv.get<string>("shell-disk")
    if (kept) return kept
    const made = randomBytes(64).toString("base64")
    kv.put("shell-disk", made)
    return made
  }

  /** A page's socket or a relay's, or undefined for what is neither. */
  join(request: Request): Response | undefined {
    const url = new URL(request.url)
    const kind = url.pathname === "/ws/shell" ? "shell" : "relay"
    // A relay's is the door's own to open: a person's page that asks for it is asking for nothing.
    if (
      kind === "shell"
        ? askerOf(url) !== "person"
        : url.origin !== relayDoor || url.pathname !== "/ws/relay"
    )
      return undefined
    if (request.headers.get("upgrade")?.toLowerCase() !== "websocket")
      return new Response("expected a websocket", { status: 400 })
    const page = url.searchParams.get("page") ?? ""
    if (!/^[\w-]{8,64}$/.test(page)) return new Response("which page?", { status: 400 })
    const its = url.searchParams.get("machine") === this.machine
    if (kind === "relay") {
      if (!its) return new Response("that is another machine's", { status: 409 })
      // It is for the Linux of a page, and that page is here.
      if (!this.has(page)) return new Response("no shell is open there", { status: 403 })
      // The page has one at a time. The one before may be of a network that the browser has left, and
      // would hold its lines until somebody noticed.
      for (const one of this.relays()) if (pageOf(one)!.page === page) this.drop(one)
      if (this.relays().length >= mostRelays || this.limits.shellSpent())
        return new Response("that is all for today", { status: 429 })
    }
    const { 0: client, 1: server } = new WebSocketPair()
    if (!its) {
      // A page hears nothing of why a socket was refused, and this it has to hear.
      ;(server as Attached).accept()
      server.close(anothers, "another machine")
      return new Response(null, { status: 101, webSocket: client })
    }
    this.held.acceptWebSocket(server, [kind])
    const browser = url.searchParams.get("browser") ?? ""
    const label = (url.searchParams.get("label") ?? "").replaceAll(/[^\w ().-]/g, "").slice(0, 60)
    // A page opens its socket anew now and then, and its person is where they were.
    const before = this.held.getWebSockets("shell").flatMap((one) => pageOf(one) ?? [])
    ;(server as Attached).serializeAttachment({
      page,
      opened: Date.now(),
      lines: 0,
      browser: /^[\w-]{8,64}$/.test(browser) ? browser : page,
      label: label.trim() || "a browser",
      here: Math.max(0, ...before.filter((one) => one.page === page).map((one) => one.here)),
    })
    if (kind === "shell") server.send(JSON.stringify({ key: this.key() }))
    return new Response(null, { status: 101, webSocket: client })
  }

  /** The relays that go on. */
  private relays(): WebSocket[] {
    return this.held.getWebSockets("relay").filter((one) => pageOf(one)?.over !== true)
  }
  /** Ends one: it counts no more, though its socket may take a while to be gone. */
  private drop(one: WebSocket): void {
    ;(one as Attached).serializeAttachment({ ...pageOf(one)!, lines: 0, over: true })
    close(one, "over")
  }
  /** What each page has said lately, for as long as the guard is awake. */
  private readonly said = new Map<string, { left: number; at: number }>()
  /** How long until this page is heard again; 0 where it is heard now. */
  private soon(page: string, what: keyof typeof talk): number {
    const { most, each } = talk[what]
    const now = Date.now()
    const { left, at } = this.said.get(`${what}:${page}`) ?? { left: most, at: now }
    const has = Math.min(most, left + (now - at) / each)
    if (has < 1) return Math.ceil((1 - has) * each)
    this.said.set(`${what}:${page}`, { left: has - 1, at: now })
    return 0
  }

  /** Says something to a page. False when it is not there. */
  say(page: string, text: string): boolean {
    const [socket] = this.held
      .getWebSockets("shell")
      .filter((one) => pageOf(one)?.page === page)
      .toSorted((a, b) => pageOf(b)!.opened - pageOf(a)!.opened)
    if (!socket || Date.now() - pageOf(socket)!.opened >= freshMs) return false
    try {
      socket.send(text)
      return true
    } catch {
      return false
    }
  }

  /** What a socket said: the page it is of when that is for the machine to hear. */
  heard(socket: WebSocket, said: string | ArrayBuffer, kinds: ReadonlyArray<string>) {
    const from = pageOf(socket)
    if (!from) return undefined
    if (kinds.includes("relay")) {
      this.relayed(socket, from, String(said))
      return undefined
    }
    if (!kinds.includes("shell")) return undefined
    if (typeof said !== "string" || said.length > mostSaid || Date.now() - from.opened >= freshMs) {
      close(socket, "over")
      return undefined
    }
    if (said.startsWith('{"here"')) {
      // Its person is at it, or was so long ago. Nobody is woken for that.
      const ago = Number((JSON.parse(said) as { here: unknown }).here)
      const here = Date.now() - (isCount(ago) ? ago : 0)
      ;(socket as Attached).serializeAttachment({ ...from, here: Math.max(from.here, here) })
      socket.send(JSON.stringify({ here: true }))
      return undefined
    }
    const fleet = said.startsWith('{"fleet"')
    const again = this.soon(from.page, fleet ? "fleet" : "answer")
    if (again > 0) {
      if (fleet) socket.send(JSON.stringify({ again }))
      return undefined
    }
    const { page, browser, label } = from
    return { page, browser, label } satisfies Offer
  }
  private relayed(socket: WebSocket, from: Page, said: string): void {
    if (from.over) return
    const asked = JSON.parse(said) as Asked
    if (Object.values(asked).some((one) => typeof one === "number" && !isCount(one))) {
      console.error("a relay reported what is no number of anything, and was ended")
      return this.drop(socket)
    }
    if ("bytes" in asked) {
      if (this.limits.shellCarried(asked.bytes)) return this.end("relay")
    } else if ("over" in asked)
      (socket as Attached).serializeAttachment({
        ...from,
        lines: Math.max(0, from.lines - asked.over),
      })
    else {
      const { n, ssh } = asked
      let why: string | null
      if ("address" in asked)
        why =
          this.limits.shellHost(
            createHash("sha256").update(`${this.machine}\0${asked.address}`).digest("base64url"),
            ssh,
          ) ??
          // And one of the day's requests, as any way out is.
          this.limits.reach(asked.host)?.why ??
          null
      else {
        const open = this.relays().reduce((sum, one) => sum + (pageOf(one)?.lines ?? 0), 0)
        why = this.limits.shellLine(ssh, open)
        // One that is refused is over too, and the relay says so.
        ;(socket as Attached).serializeAttachment({ ...from, lines: from.lines + 1 })
      }
      socket.send(JSON.stringify({ n, ...(why === null ? {} : { why }) } satisfies Told))
    }
    // It ends with its own page: that was let in with the same session, and another's page was not.
    if (!this.has(from.page)) this.drop(socket)
  }
  /** Whether that page is gone, now that this socket of it is. */
  left(socket: WebSocket): string | undefined {
    const page = pageOf(socket)?.page
    if (!page) return undefined
    const still = this.held
      .getWebSockets("shell")
      .some((one) => one !== socket && pageOf(one)?.page === page)
    if (still) return undefined
    for (const one of this.relays()) if (pageOf(one)!.page === page) this.drop(one)
    for (const what of Object.keys(talk)) this.said.delete(`${what}:${page}`)
    return page
  }

  end(...kinds: ReadonlyArray<string>): void {
    for (const one of kinds.flatMap((kind) => this.held.getWebSockets(kind))) close(one, "over")
  }
}
const close = (socket: WebSocket, why: string) => {
  try {
    socket.close(4401, why)
  } catch {
    // It is closed.
  }
}
