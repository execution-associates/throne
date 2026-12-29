// The way between the machine and the Linux in its person's browser, in the guard, which holds each
// socket so that the machine sleeps while nothing is said. Two kinds come here: the page that has the
// Linux (shell.ts says what goes over that one), and, from the door, a line for each relay to the
// internet that is open for it (relay.ts), which asks here before it opens a line of its own, is
// counted here and is ended here. What is counted is the account's, whatever pages and relays it has.
//
// Each says of which page it is, and which machine that page took itself to be at: a browser whose
// session became another person's goes on asking with the page of the first.
import { createHash, randomBytes } from "node:crypto"
import { askerOf } from "../address.ts"
import type { Limits } from "../limits.ts"

/** How long a page is taken for its person's without having been let in again: it opens anew before. */
const freshMs = 12 * 60_000
/** Longer than all that a page says at once: a screen with its history. */
const mostSaid = 1 << 20
/** How many relays one machine has at a time: a page that was loaded again leaves one behind. */
const mostRelays = 3
/** How the page hears that it is another machine's, and has to end what it runs (ui/src/linux/shell.ts). */
export const anothers = 4409

interface Held {
  acceptWebSocket(socket: WebSocket, tags: string[]): void
  getWebSockets(tag: string): WebSocket[]
}
interface Page {
  readonly page: string
  readonly opened: number
  /** A relay's: how many lines it has open. */
  readonly lines: number
}
type Attached = WebSocket & {
  deserializeAttachment(): Page | null
  serializeAttachment(value: Page): void
  accept(): void
}
const pageOf = (socket: WebSocket): Page | undefined =>
  (socket as Attached).deserializeAttachment() ?? undefined

/** What a relay asks and says (relay.ts), and what it hears: why not, or nothing where it may. */
export type Asked =
  /** `n` begins; then what its name stands for; then that so many are over. */
  | { readonly n: number; readonly ssh: boolean }
  | { readonly n: number; readonly ssh: boolean; readonly address: string }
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
      "shellLine" | "shellHost" | "shellCarried" | "shellSpent"
    >,
  ) {}

  /** The pages that have a Linux to offer, the one that came last first. */
  pages(): string[] {
    const all = this.held
      .getWebSockets("shell")
      .flatMap((one) => pageOf(one) ?? [])
      .filter((one) => Date.now() - one.opened < freshMs)
      .toSorted((a, b) => b.opened - a.opened)
    return [...new Set(all.map((one) => one.page))]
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
    if (askerOf(url) !== "person" || !/^\/ws\/(shell|relay)$/.test(url.pathname)) return undefined
    if (request.headers.get("upgrade")?.toLowerCase() !== "websocket")
      return new Response("expected a websocket", { status: 400 })
    const kind = url.pathname.slice(4)
    const page = url.searchParams.get("page") ?? ""
    if (!/^[\w-]{8,64}$/.test(page)) return new Response("which page?", { status: 400 })
    const its = url.searchParams.get("machine") === this.machine
    if (kind === "relay") {
      if (!its) return new Response("that is another machine's", { status: 409 })
      // It is for the Linux of a page, and that page is here.
      if (!this.pages().includes(page))
        return new Response("no shell is open there", { status: 403 })
      if (this.held.getWebSockets("relay").length >= mostRelays || this.limits.shellSpent())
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
    ;(server as Attached).serializeAttachment({ page, opened: Date.now(), lines: 0 })
    if (kind === "shell") server.send(JSON.stringify({ key: this.key() }))
    return new Response(null, { status: 101, webSocket: client })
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
    return from.page
  }
  private relayed(socket: WebSocket, from: Page, said: string): void {
    const asked = JSON.parse(said) as Asked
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
        why = this.limits.shellHost(
          createHash("sha256").update(`${this.machine}\0${asked.address}`).digest("base64url"),
          ssh,
        )
      else {
        const open = this.held
          .getWebSockets("relay")
          .reduce((sum, one) => sum + (pageOf(one)?.lines ?? 0), 0)
        why = this.limits.shellLine(ssh, open)
        // One that is refused is over too, and the relay says so.
        ;(socket as Attached).serializeAttachment({ ...from, lines: from.lines + 1 })
      }
      socket.send(JSON.stringify({ n, ...(why === null ? {} : { why }) } satisfies Told))
    }
    // It ends with its own page: that was let in with the same session, and another's page was not.
    if (!this.pages().includes(from.page)) close(socket, "over")
  }
  /** Whether that page is gone, now that this socket of it is. */
  left(socket: WebSocket): string | undefined {
    const page = pageOf(socket)?.page
    if (!page) return undefined
    const still = this.held
      .getWebSockets("shell")
      .some((one) => one !== socket && pageOf(one)?.page === page)
    if (still) return undefined
    for (const one of this.held.getWebSockets("relay"))
      if (pageOf(one)?.page === page) close(one, "over")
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
