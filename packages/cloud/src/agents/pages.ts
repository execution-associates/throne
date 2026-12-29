// The fleet, live, on a page that is only open. A stream held by the machine would keep it awake and
// paid for as long as a tab is. So the machine tells its guard of a change, and the guard holds each
// page's WebSocket the way Cloudflare lets it sleep with (`acceptWebSocket`). What the page itself
// reads is the stream it reads on any throne: the door, a Worker that is paid by the work it does and
// not by the hour, turns the one into the other, and says now and then that it is there.
//
// Two streams go that way: the fleet, and what agents show and tell the open pages (pages/messages.ts).
// The second has nothing to say to a page that opens, so that one wakes nobody.
import { askerOf, personsPage } from "../address.ts"

export type Live = "fleet" | "opened"
/** How often an open page hears that its stream is there. */
const beatMs = 20_000
const sockets: Readonly<Record<string, Live>> = { "/ws/fleet": "fleet", "/ws/opened": "opened" }

interface Sockets {
  acceptWebSocket(socket: WebSocket, tags: string[]): void
  getWebSockets(tag: string): WebSocket[]
}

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
  if (live === "fleet") server.send(await fleet())
  return new Response(null, { status: 101, webSocket: client })
}
/** In the guard: every open page is sent `frame`, an event of its stream. Answers how many there are. */
export function tellLive(held: Sockets, live: Live, frame: string): number {
  const open = held.getWebSockets(live)
  for (const one of open)
    try {
      one.send(frame)
    } catch {
      // It is closing.
    }
  return open.length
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
    if (!socket) return new Response("the machine did not answer", { status: 502 })
  }
  let stop = () => {}
  const body = new ReadableStream<Uint8Array>({
    start(into) {
      const text = new TextEncoder()
      const beats = setInterval(() => into.enqueue(beat), beatMs)
      stop = () => {
        stop = () => {}
        clearInterval(beats)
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
      into.enqueue(beat)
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
