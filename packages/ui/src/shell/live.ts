// The streams this page listens to, over one socket where the browser would run out of connections.
// Over HTTP/1.1 it has six to a site, for all of its tabs, and each stream takes one for as long as the
// page is open: with four of them two tabs were enough, and nothing else was answered in either. Over
// HTTP/2 and 3 they all share one, and each stream is the browser's own, as it is wherever something
// else stands in for `EventSource`: the link, the page inside Claude, a page of several machines.
//
// Each begins as the browser's own even so, and goes over to the socket once that has begun it: the page
// hears everything meanwhile, also where the server is an older one without that socket, or something on
// the way lets none through or never says so. There they stay, and the socket is tried now and then.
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
  opening: 10_000,
  /** After one that was lost. */
  again: 500,
  /** After a stream that ended or was lost: about what a browser waits. */
  stream: 2000,
  /** Between tries that came to nothing; twice as long after each. */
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
    if (this.own && !this.heard.has(args[0])) this.hear(this.own, args[0])
    this.heard.add(args[0])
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

  /** Goes on as the browser's own, until it is dropped for the socket. */
  native(tell: { readonly opened: () => void; readonly lost: () => void }) {
    if (!Native || this.own || this.readyState === 2) return
    const at = new URL(this.path, location.href)
    if (this.last !== undefined) at.searchParams.set("last_event_id", this.last)
    const own = new Native(at)
    this.own = own
    for (const type of this.heard) this.hear(own, type)
    own.onopen = () => {
      if (this.own !== own) return
      this.began()
      tell.opened()
    }
    own.onerror = () => {
      if (this.own !== own) return
      const refused = own.readyState === 2
      this.drop()
      this.lost(refused)
      // Whoever listens opens another by then: this one isn't asked for again.
      if (refused) this.over()
      tell.lost()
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
  /** Something was lost, and nothing has come through since. */
  private away = false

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
    else {
      this.own(id, source)
      if (!this.socket && this.timer === undefined) this.connect()
    }
    return source
  }

  /** The browser's own for now, and again should it be lost while there is no socket. */
  private own(id: number, source: LiveSource) {
    source.native({
      opened: () => {
        if (!this.away || this.isOpen) return
        // The server is back: so may its socket be, however long that was given up for.
        this.away = false
        this.tries = 0
        this.again(times.again)
      },
      lost: () => {
        this.away = true
        setTimeout(() => {
          if (!this.isOpen && this.sources.get(id) === source) this.own(id, source)
        }, times.stream)
      },
    })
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
      // This page may open none, now or later.
      return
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
      if (!had) return this.again(Math.min(times.try * 2 ** this.tries++, times.tryMost))
      this.away = true
      for (const [id, source] of this.sources) {
        // One that the socket had not begun yet is still the browser's own.
        if (source.own) continue
        source.lost()
        this.own(id, source)
      }
      this.again(times.again)
    }
    socket.addEventListener("open", () => {
      clearTimeout(late)
      if (this.socket !== socket) return socket.close()
      this.isOpen = true
      this.away = false
      this.tries = 0
      for (const [id, source] of this.sources) this.ask(id, source)
    })
    socket.addEventListener("message", ({ data }) => {
      if (this.socket === socket) this.hear(String(data))
    })
    socket.addEventListener("close", gone)
  }

  private hear(said: string) {
    const [, given, kind, text = ""] = /^(\d+)([+:-])([\s\S]*)$/.exec(said) ?? []
    const id = Number(given)
    const source = this.sources.get(id)
    if (!source) return
    if (kind === ":") return source.text(text)
    // From its beginning here it is the socket's: the browser's own was kept until now.
    source.drop()
    if (kind === "+") return source.began()
    const refused = text !== "200"
    source.lost(refused)
    if (refused) return void this.sources.delete(id)
    // One stream ended, as the browser's own would: that one is asked for again.
    setTimeout(() => {
      if (this.isOpen && this.sources.get(id) === source && !source.own) this.ask(id, source)
    }, times.stream)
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
