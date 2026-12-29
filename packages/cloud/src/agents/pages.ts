// The fleet, live, on a page that is only open. A stream held by the machine would keep it awake and
// paid for as long as a tab is. So the machine tells its guard of a change, and the guard holds each
// page's WebSocket the way Cloudflare lets it sleep with (`acceptWebSocket`). What the page itself
// reads is the stream it reads on any throne: the door, a Worker that is paid by the work it does and
// not by the hour, turns the one into the other, and says now and then that it is there.
const mark = "fleet"
/**
 * How long a stream lasts. The page opens the next one by itself, with nothing to see, and is let in
 * for it as for any request: who may no longer hear it does not for longer than this.
 */
const lastsMs = 10 * 60_000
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

/** In the guard: no page hears any more. One that is let in again opens another. */
export function endFleet(sockets: Sockets): void {
  for (const one of sockets.getWebSockets(mark))
    try {
      one.close(4401, "signed out")
    } catch {
      // It is closed.
    }
}

const headers = { "content-type": "text/event-stream", "cache-control": "no-store" }
const beat = new TextEncoder().encode(": beat\n\n")

/**
 * What a page listens to and nothing here ever says: the themes' folder, files that agents show and
 * other mods' panes (`heldSocket`). Refused, each would be asked for again every few seconds, and
 * every time wake the machine.
 */
const quiet = new Set(["/api/themes/stream", "/api/files/opened"])

/** At the door: whether the page asks for a stream that is answered here. */
export const streamed = (request: Request, url: URL): "fleet" | "quiet" | undefined =>
  request.method !== "GET" || !request.headers.get("accept")?.includes("text/event-stream")
    ? undefined
    : url.pathname === "/api/fleet"
      ? "fleet"
      : quiet.has(url.pathname)
        ? "quiet"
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
