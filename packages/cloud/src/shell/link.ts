// The way between the machine and the Linux in its person's browser, in the guard, which holds each
// socket so that the machine sleeps while nothing is said. Two kinds come here: the page that has the
// Linux (shell.ts says what goes over that one), and, from the door, a line for each relay to the
// internet that is open for it (relay.ts), by which it is counted and ended.
import { askerOf } from "../address.ts"

/** How long a page is taken for its person's without having been let in again: it opens anew before. */
const freshMs = 12 * 60_000
/** Longer than all that a page says at once: fifty terminals, or a screen with its history. */
const mostSaid = 1 << 20
/** How many relays one machine has at a time: a page that was loaded again leaves one behind. */
const mostRelays = 3
const day = 86_400_000

interface Held {
  acceptWebSocket(socket: WebSocket, tags: string[]): void
  getWebSockets(tag: string): WebSocket[]
}
interface Page {
  readonly page: string
  readonly opened: number
}
const pageOf = (socket: WebSocket): Page | undefined =>
  (socket as unknown as { deserializeAttachment(): Page | null }).deserializeAttachment() ??
  undefined

export class ShellLink {
  constructor(
    private readonly held: Held,
    private readonly storage: Pick<DurableObjectStorage, "kv">,
    /** How many bytes a machine's relays carry in a day, both ways. */
    private readonly mostBytes: number,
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

  /** A page's socket or a relay's, or undefined for what is neither. */
  join(request: Request): Response | undefined {
    const url = new URL(request.url)
    if (askerOf(url) !== "person" || !/^\/ws\/(shell|relay)$/.test(url.pathname)) return undefined
    if (request.headers.get("upgrade")?.toLowerCase() !== "websocket")
      return new Response("expected a websocket", { status: 400 })
    const kind = url.pathname.slice(4)
    const page = url.searchParams.get("page") ?? ""
    if (kind === "shell" && !/^[\w-]{8,64}$/.test(page))
      return new Response("which page?", { status: 400 })
    if (kind === "relay") {
      // It is for the Linux of a page, and that page is here.
      if (this.pages().length === 0) return new Response("no shell is open", { status: 403 })
      if (this.held.getWebSockets("relay").length >= mostRelays || this.used() >= this.mostBytes)
        return new Response("that is all for today", { status: 429 })
    }
    const { 0: client, 1: server } = new WebSocketPair()
    this.held.acceptWebSocket(server, [kind])
    ;(server as unknown as { serializeAttachment(value: Page): void }).serializeAttachment({
      page,
      opened: Date.now(),
    })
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
    if (kinds.includes("relay")) {
      // What it carried since it last said so. It ends with the page, or when the day is used up.
      const bytes = Math.max(0, Number(said) || 0)
      const at = Math.floor(Date.now() / day)
      this.storage.kv.put("relayed", { day: at, bytes: this.used() + bytes })
      if (this.used() >= this.mostBytes || this.pages().length === 0) close(socket, "over")
      return undefined
    }
    const from = kinds.includes("shell") ? pageOf(socket) : undefined
    if (!from) return undefined
    if (typeof said !== "string" || said.length > mostSaid || Date.now() - from.opened >= freshMs) {
      close(socket, "over")
      return undefined
    }
    return from.page
  }
  /** Whether that page is gone, now that this socket of it is. */
  left(socket: WebSocket): string | undefined {
    const page = pageOf(socket)?.page
    if (!page) return undefined
    const still = this.held
      .getWebSockets("shell")
      .some((one) => one !== socket && pageOf(one)?.page === page)
    if (still) return undefined
    // Without a page there is no Linux whose lines these would be.
    if (this.held.getWebSockets("shell").every((one) => one === socket)) this.end("relay")
    return page
  }

  private used(): number {
    const kept = this.storage.kv.get<{ day: number; bytes: number }>("relayed")
    return kept?.day === Math.floor(Date.now() / day) ? kept.bytes : 0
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
