// /ws/live: the streams that an open page listens to, all over one socket. Each stream takes one of
// the six connections that a browser has to a site over HTTP/1.1, whatever its tabs are, and a page
// needs four: two tabs held them all, and nothing else was answered in either. Sockets aren't counted.
//
// The page says which it wants by its name here, never by a path, and each is answered by its own
// route, as the caller of the socket. What the page sends: {"open": name, "id": n, "last": id} and
// {"shut": n}. What it is sent: `n+` as the stream begins, `n:` and its text as it comes, and
// `n-status` as it ends. `last` is what an EventSource sends as Last-Event-ID.

export const liveStreams: Readonly<Record<string, string>> = {
  fleet: "/api/fleet",
  opened: "/api/files/opened",
  themes: "/api/themes/stream",
  chat: "/api/chat/stream",
}
/** Live at once on one socket: each of the four, and again while the page's app starts anew. */
const most = 8
/** What a page may leave unread before its socket is closed, for it to open anew from how things stand. */
export const behindLimit = 8 * 1024 * 1024

export interface LiveSocketData {
  /** Asks the listener's own routes, as whoever opened the socket. */
  readonly live: (request: Request) => Promise<Response>
  readonly open: Map<number, AbortController>
  /** When it ends, for whoever opened it to prove again who they are. */
  readonly until?: number | undefined
  over?: ReturnType<typeof setTimeout>
}
interface LiveSocket {
  readonly data: LiveSocketData
  /** 0: it was dropped. */
  send(text: string): number
  getBufferedAmount(): number
  close(code?: number, reason?: string): void
  terminate(): void
}

export const liveSocketData = (live: LiveSocketData["live"], until?: number): LiveSocketData => ({
  live,
  open: new Map(),
  until,
})

const asked = (
  message: string | Buffer,
): { open: string; id: number; last?: string } | { shut: number } | undefined => {
  if (typeof message !== "string" || message.length > 200) return undefined
  try {
    const { open, shut, id, last } = JSON.parse(message) as Record<string, unknown>
    if (Number.isSafeInteger(shut)) return { shut: shut as number }
    if (typeof open !== "string" || !Object.hasOwn(liveStreams, open)) return undefined
    if (!Number.isSafeInteger(id)) return undefined
    if (last !== undefined && (typeof last !== "string" || !/^[\x21-\x7e]{1,64}$/.test(last)))
      return undefined
    return { open, id: id as number, ...(last === undefined ? {} : { last }) }
  } catch {
    return undefined
  }
}

const pass = async (ws: LiveSocket, id: number, path: string, last: string | undefined) => {
  const stop = new AbortController()
  const { open, live } = ws.data
  open.set(id, stop)
  const over = () => open.get(id) !== stop
  const send = (text: string) => {
    if (over()) return
    // Whatever it has not read would be held for it here, for as long as it doesn't.
    if (ws.getBufferedAmount() > behindLimit || ws.send(text) === 0) ws.terminate()
  }
  let status = 500
  try {
    const answer = await live(
      new Request(new URL(path, "http://throne"), {
        headers: {
          accept: "text/event-stream",
          ...(last === undefined ? {} : { "last-event-id": last }),
        },
        signal: stop.signal,
      }),
    )
    status = answer.status
    if (!answer.ok || !answer.body) void answer.body?.cancel().catch(() => undefined)
    else {
      send(`${id}+`)
      const reader = answer.body.getReader()
      const cancel = () => void reader.cancel().catch(() => undefined)
      stop.signal.addEventListener("abort", cancel, { once: true })
      if (stop.signal.aborted) cancel()
      const text = new TextDecoder()
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        const part = text.decode(value, { stream: true })
        if (part !== "") send(`${id}:${part}`)
      }
    }
  } catch {
    // It broke off: the page asks for it again.
  }
  send(`${id}-${status}`)
  if (!over()) open.delete(id)
}

export const liveSockets = {
  open(ws: LiveSocket): void {
    const { until } = ws.data
    if (until !== undefined)
      ws.data.over = setTimeout(() => ws.close(1000, "open it again"), until - Date.now())
  },
  message(ws: LiveSocket, message: string | Buffer): void {
    const wants = asked(message)
    if (!wants) return ws.close(1008, "not one of throne's streams")
    if ("shut" in wants) {
      ws.data.open.get(wants.shut)?.abort()
      ws.data.open.delete(wants.shut)
      return
    }
    if (ws.data.open.has(wants.id) || ws.data.open.size >= most)
      return ws.close(1008, "too many streams")
    void pass(ws, wants.id, liveStreams[wants.open]!, wants.last)
  },
  close(ws: LiveSocket): void {
    clearTimeout(ws.data.over)
    for (const stop of ws.data.open.values()) stop.abort()
    ws.data.open.clear()
  },
}
