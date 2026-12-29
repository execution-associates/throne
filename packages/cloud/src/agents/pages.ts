// The fleet, live, on a page that is only open. A stream held by the machine would keep it awake and
// paid for as long as a tab is. So the machine tells its guard of a change, and the guard holds each
// page's WebSocket the way Cloudflare lets it sleep with (`acceptWebSocket`). What the page itself
// reads is the stream it reads on any throne: the door, a Worker that is paid by the work it does and
// not by the hour, turns the one into the other, and says now and then that it is there.
const mark = "fleet"
/** How often an open page hears that its stream is there. */
const beatMs = 20_000
const path = "/ws/fleet"

interface Sockets {
  acceptWebSocket(socket: WebSocket, tags: string[]): void
  getWebSockets(tag: string): WebSocket[]
}

/** In the guard: a page's socket, told the fleet as it is. */
export async function joinFleet(
  request: Request,
  sockets: Sockets,
  fleet: () => Promise<string>,
): Promise<Response | undefined> {
  if (new URL(request.url).pathname !== path) return undefined
  if (request.headers.get("upgrade")?.toLowerCase() !== "websocket")
    return new Response("expected a websocket", { status: 400 })
  const { 0: client, 1: server } = new WebSocketPair()
  sockets.acceptWebSocket(server, [mark])
  server.send(await fleet())
  return new Response(null, { status: 101, webSocket: client })
}
/** In the guard: every open page hears of it. Answers how many there are. */
export function tellFleet(sockets: Sockets, fleet: string): number {
  const open = sockets.getWebSockets(mark)
  for (const one of open)
    try {
      one.send(fleet)
    } catch {
      // It is closing.
    }
  return open.length
}

const headers = { "content-type": "text/event-stream", "cache-control": "no-store" }
const beat = new TextEncoder().encode(": beat\n\n")

/** At the door: whether the page asks for a stream that is answered here. */
export const streamed = (request: Request, url: URL): "fleet" | "quiet" | undefined =>
  request.method !== "GET" || !request.headers.get("accept")?.includes("text/event-stream")
    ? undefined
    : url.pathname === "/api/fleet"
      ? "fleet"
      : // The themes' folder: there is none, so it never has news.
        url.pathname === "/api/themes/stream"
        ? "quiet"
        : undefined

/** At the door: a stream of what the machine's guard says, or of nothing. */
export async function stream(guard?: {
  fetch(request: Request): Promise<Response>
}): Promise<Response> {
  let socket: WebSocket | undefined
  if (guard) {
    const got = await guard.fetch(
      new Request(`https://throne.internal${path}`, { headers: { upgrade: "websocket" } }),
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
      socket.addEventListener("message", ({ data }) =>
        into.enqueue(text.encode(`data: ${data}\n\n`)),
      )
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
