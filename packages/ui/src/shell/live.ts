// The streams this page listens to, over one socket where the browser would run out of connections.
// Over HTTP/1.1 it has six to a site, for all of its tabs, and each stream takes one for as long as the
// page is open: with four of them two tabs were enough, and nothing else was answered in either. Over
// HTTP/2 and 3 they all share one, and each stream is the browser's own, as it is wherever something
// else stands in for `EventSource`: the link, the page inside Claude, a page of several machines.
//
// The server may be an older one without that socket, or something on the way may let none through.
// Then each stream is the browser's own too, and the socket is tried again now and then.
import { readEvents, Target } from "../embed/shims.ts"
import { machines } from "../machines/machines.ts"

const names: Readonly<Record<string, string>> = {
  "/api/fleet": "fleet",
  "/api/files/opened": "opened",
  "/api/themes/stream": "themes",
  "/api/chat/stream": "chat",
}
/** The browser's own, as this page began. */
const Native = globalThis.EventSource as typeof EventSource | undefined

const times = {
  /** A socket that isn't open by then is as good as refused. */
  opening: 5000,
  /** After one that was lost, and after a stream that ended: about what a browser waits. */
  again: 500,
  stream: 2000,
  /** Between tries while the streams are the browser's own; twice as long after each. */
  try: 5000,
  tryMost: 5 * 60_000,
}

/** What a stream is to those who listen: the part of an `EventSource` that throne's page uses. */
class LiveSource extends Target {
  readyState = 0
  last: string | undefined
  /** The browser's own, while there is no socket. */
  own: EventSource | undefined
  /** What is not whole yet of what the socket brought. */
  private rest = ""
  private readonly heard = new Set<string>(["message"])

  constructor(
    readonly name: string,
    readonly path: string,
    private readonly over: () => void,
  ) {
    super()
  }

  override addEventListener(...args: Parameters<EventTarget["addEventListener"]>) {
    this.heard.add(args[0])
    if (this.own) this.hear(this.own, args[0])
    super.addEventListener(...args)
  }
  private hear(own: EventSource, type: string) {
    if (type === "open" || type === "error") return
    own.addEventListener(type, (event) => {
      const { data, lastEventId } = event as MessageEvent<string>
      if (this.own === own) this.say(type, data, lastEventId)
    })
  }
  private say(type: string, data: string, id: string) {
    if (id !== "") this.last = id
    if (this.readyState !== 2) this.tell(new MessageEvent(type, { data, lastEventId: id }))
  }

  began() {
    this.rest = ""
    this.readyState = 1
    this.tell(new Event("open"))
  }
  text(part: string) {
    const { events, rest } = readEvents(this.rest + part)
    this.rest = rest
    for (const one of events) this.say(one.type, one.data, one.id)
  }
  /** Lost: it comes back by itself. Refused: whoever listens opens another. */
  lost(refused = false) {
    if (this.readyState === 2) return
    this.readyState = refused ? 2 : 0
    this.tell(new Event("error"))
  }

  /** Goes on as the browser's own. `ended` is told when that one is lost. */
  native(ended: () => void) {
    if (!Native || this.readyState === 2) return
    const at = new URL(this.path, location.href)
    if (this.last !== undefined) at.searchParams.set("last_event_id", this.last)
    const own = new Native(at)
    this.own = own
    for (const type of new Set(this.heard)) this.hear(own, type)
    own.onopen = () => {
      if (this.own === own) this.began()
    }
    own.onerror = () => {
      if (this.own !== own) return
      const refused = own.readyState === 2
      this.drop()
      this.lost(refused)
      // Whoever listens opens another by then: this one isn't asked for again.
      if (refused) this.over()
      ended()
    }
  }
  drop() {
    const own = this.own
    this.own = undefined
    own?.close()
  }

  close() {
    this.readyState = 2
    this.drop()
    this.over()
  }
}

export class Live {
  private readonly sources = new Map<number, LiveSource>()
  private count = 0
  private socket: WebSocket | undefined
  private isOpen = false
  private timer: ReturnType<typeof setTimeout> | undefined
  private tries = 0

  constructor(private readonly address: () => string) {}

  open(path: string): LiveSource {
    const id = ++this.count
    const source = new LiveSource(names[path]!, path, () => {
      if (!this.sources.delete(id)) return
      if (this.isOpen) this.socket!.send(JSON.stringify({ shut: id }))
      if (this.sources.size === 0) this.rest()
    })
    this.sources.set(id, source)
    if (this.isOpen) this.ask(id, source)
    // While the others are the browser's own, so is this one, until a socket opens again.
    else if (this.timer !== undefined && this.tries > 0)
      queueMicrotask(() => {
        if (!this.isOpen && !source.own) source.native(() => this.again(times.stream))
      })
    else if (!this.socket) this.connect()
    return source
  }

  private ask(id: number, { name, last }: LiveSource) {
    this.socket!.send(JSON.stringify({ open: name, id, ...(last === undefined ? {} : { last }) }))
  }
  /** Nobody listens any more. */
  private rest() {
    clearTimeout(this.timer)
    this.timer = undefined
    this.tries = 0
    const socket = this.socket
    this.socket = undefined
    this.isOpen = false
    socket?.close()
  }
  private again(ms: number) {
    clearTimeout(this.timer)
    this.timer = setTimeout(() => {
      this.timer = undefined
      this.connect()
    }, ms)
  }

  private connect() {
    if (this.socket || this.sources.size === 0) return
    let socket: WebSocket
    try {
      socket = new WebSocket(this.address())
    } catch {
      return this.without()
    }
    this.socket = socket
    const late = setTimeout(() => {
      gone()
      socket.close()
    }, times.opening)
    const gone = () => {
      clearTimeout(late)
      if (this.socket !== socket) return
      const had = this.isOpen
      this.socket = undefined
      this.isOpen = false
      if (!had) return this.without()
      for (const source of this.sources.values()) source.lost()
      this.again(times.again)
    }
    socket.addEventListener("open", () => {
      clearTimeout(late)
      if (this.socket !== socket) return socket.close()
      this.isOpen = true
      this.tries = 0
      for (const [id, source] of this.sources) this.ask(id, source)
    })
    socket.addEventListener("message", ({ data }) => {
      if (this.socket === socket) this.hear(String(data))
    })
    socket.addEventListener("close", gone)
  }

  private hear(said: string) {
    const [, id, kind, text = ""] = /^(\d+)([+:-])([\s\S]*)$/.exec(said) ?? []
    const source = this.sources.get(Number(id))
    if (!source) return
    if (kind === ":") return source.text(text)
    if (kind === "+") {
      // It goes on from here: the browser's own was kept until now, so that nothing falls between.
      source.drop()
      return source.began()
    }
    source.drop()
    const refused = text !== "200"
    source.lost(refused)
    if (refused) return void this.sources.delete(Number(id))
    // One stream ended, as the browser's own would: that one is asked for again.
    setTimeout(() => {
      if (this.isOpen && this.sources.get(Number(id)) === source) this.ask(Number(id), source)
    }, times.stream)
  }

  /** No socket opened: the streams are the browser's own, and it is tried again later. */
  private without() {
    for (const source of this.sources.values())
      if (!source.own) source.native(() => this.again(times.stream))
    this.again(Math.min(times.try * 2 ** this.tries++, times.tryMost))
  }
}

/** Whether this page's connections are few. A browser that doesn't say has a page over HTTP/1.1, or may. */
const few = () => {
  const [page] = performance.getEntriesByType("navigation") as PerformanceNavigationTiming[]
  return !/^h[23]/.test(page?.nextHopProtocol ?? "")
}

let live: Live | undefined
/** Listens to one of the page's streams. */
export const liveStream = (path: string): EventSource => {
  if (names[path] === undefined || globalThis.EventSource !== Native || machines() || !few())
    return new EventSource(path)
  live ??= new Live(
    () => `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws/live`,
  )
  return live.open(path) as unknown as EventSource
}
