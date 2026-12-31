// The fleet, live, on a page that is only open. A stream held by the machine would keep it awake and
// paid for as long as a tab is. So the machine tells its guard of a change, and the guard holds each
// page's WebSocket the way Cloudflare lets it sleep with (`acceptWebSocket`). What the page itself
// reads is the stream it reads on any throne: the door, a Worker that is paid by the work it does and
// not by the hour, turns the one into the other, and says now and then that it is there.
//
// Three streams go that way: the fleet, what agents show and tell the open pages (pages/messages.ts),
// and the bots' chat (bots/bots.ts). The last two have nothing to say to a page that opens, so they wake nobody.
import { askerOf, personsPage } from "../address.ts"

export type Live = "fleet" | "opened" | "chat"
/**
 * How long a stream lasts. The page opens the next one by itself, with nothing to see, and is let in
 * for it as for any request: who may no longer hear it does not for longer than this.
 */
const lastsMs = 10 * 60_000
/** How often an open page hears that its stream is there. */
const beatMs = 20_000
const sockets: Readonly<Record<string, Live>> = {
  "/ws/fleet": "fleet",
  "/ws/opened": "opened",
  "/ws/chat": "chat",
}

/** The machine wakes without knowing whether a page is open, so it tells once and hears. */
export class FleetWatch {
  private watched = true
  private generation = 0

  opened(): void {
    this.generation++
    this.watched = true
  }

  async tell(send: () => Promise<number>): Promise<void> {
    if (!this.watched) return
    const sent = ++this.generation
    const count = await send()
    // A page may have joined or another fleet gone out while the count was on its way back.
    if (sent === this.generation) this.watched = count > 0
  }
}

interface Sockets {
  acceptWebSocket(socket: WebSocket, tags: string[]): void
  getWebSockets(tag: string): WebSocket[]
}

/** How often the pages of a guard were told of the fleet. */
const told = new WeakMap<Sockets, number>()
/** In the guard: a page's socket, told the fleet as it is. */
export async function joinLive(
  request: Request,
  held: Sockets,
  fleet: () => Promise<string>,
): Promise<Response | undefined> {
  const url = new URL(request.url)
  const live = askerOf(url) === "person" ? sockets[url.pathname] : undefined
  if (live === undefined) return undefined
  if (request.headers.get("upgrade")?.toLowerCase() !== "websocket")
    return new Response("expected a websocket", { status: 400 })
  const { 0: client, 1: server } = new WebSocketPair()
  held.acceptWebSocket(server, [live])
  if (live === "fleet") {
    // One that was told meanwhile may be newer than this or older: then it is asked for again, so that
    // the last that the page hears is how things stand.
    for (let n = 0; n < 5; n++) {
      const was = told.get(held)
      server.send(await fleet())
      if (was === told.get(held)) break
    }
  }
  // The page reads then what it missed. The machine is not woken for it.
  if (live === "chat") server.send(`event: hello\ndata: {"events_cursor":"0"}\n\n`)
  return new Response(null, { status: 101, webSocket: client })
}
/** In the guard: every open page is sent `frame`, an event of its stream. Answers how many there are. */
export function tellLive(held: Sockets, live: Live, frame: string): number {
  if (live === "fleet") told.set(held, (told.get(held) ?? 0) + 1)
  const open = held.getWebSockets(live)
  for (const one of open)
    try {
      one.send(frame)
    } catch {
      // It is closing.
    }
  return open.length
}

/** In the guard: no page hears any more. One that is let in again opens another. */
export function endLive(held: Sockets): void {
  for (const one of (["fleet", "opened", "chat"] satisfies Live[]).flatMap((live) =>
    held.getWebSockets(live),
  ))
    try {
      one.close(4401, "signed out")
    } catch {
      // It is closed.
    }
}

const headers = { "content-type": "text/event-stream", "cache-control": "no-store" }
const beat = new TextEncoder().encode(": beat\n\n")

/**
 * What a page listens to and nothing here ever says: the themes' folder, and other mods' panes
 * (`heldSocket`). Refused, each would be asked for again every few seconds, and every time wake the
 * machine.
 */
const streams: Readonly<Record<string, Live | "quiet">> = {
  "/api/fleet": "fleet",
  "/api/files/opened": "opened",
  "/api/chat/stream": "chat",
  "/api/themes/stream": "quiet",
}

/** At the door: whether the page asks for a stream that is answered here. */
export const streamed = (request: Request, url: URL): Live | "quiet" | undefined =>
  request.method === "GET" && request.headers.get("accept")?.includes("text/event-stream")
    ? streams[url.pathname]
    : undefined

/** A WebSocket the page opens and opens again: it is held, and says nothing. */
export function heldSocket(request: Request, url: URL): Response | undefined {
  if (url.pathname !== "/ws/mods" || request.headers.get("upgrade")?.toLowerCase() !== "websocket")
    return undefined
  const { 0: client, 1: server } = new WebSocketPair()
  server.accept()
  setTimeout(() => server.close(1000, "again"), lastsMs)
  return new Response(null, { status: 101, webSocket: client })
}

/** At the door: a stream of what the machine's guard says, or of nothing. */
export async function stream(
  live: Live | "quiet",
  guard: { fetch(request: Request): Promise<Response> },
): Promise<Response> {
  let socket: WebSocket | undefined
  if (live !== "quiet") {
    const got = await guard.fetch(
      new Request(`${personsPage}/ws/${live}`, { headers: { upgrade: "websocket" } }),
    )
    socket = (got as { webSocket?: WebSocket }).webSocket ?? undefined
    // Its guard's own word: that it is switched off, or deleted.
    if (!socket)
      return got.status >= 400 ? got : new Response("the machine did not answer", { status: 502 })
  }
  let stop = () => {}
  const body = new ReadableStream<Uint8Array>({
    start(into) {
      const text = new TextEncoder()
      const beats = setInterval(() => into.enqueue(beat), beatMs)
      const last = setTimeout(() => over(), lastsMs)
      stop = () => {
        stop = () => {}
        clearInterval(beats)
        clearTimeout(last)
        socket?.close()
      }
      const over = () => {
        stop()
        try {
          into.close()
        } catch {
          // The page left first.
        }
      }
      // Opened again at once: the page says that it has lost throne only after some seconds.
      into.enqueue(text.encode("retry: 500\n\n"))
      if (!socket) return
      socket.addEventListener("message", ({ data }) => into.enqueue(text.encode(String(data))))
      // The page opens another by itself.
      socket.addEventListener("close", over)
      socket.addEventListener("error", over)
      ;(socket as WebSocket & { accept(): void }).accept()
    },
    cancel() {
      stop()
    },
  })
  return new Response(body, { headers })
}
