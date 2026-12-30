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
  /** A socket that isn't open by then is as good as refused, and so is one that begins no stream. */
  opening: 10_000,
  /** The fleet's stream says something every eight seconds, if only that it is there. */
  silent: 30_000,
  look: 10_000,
  /** What a page that was put to sleep has waiting for it is read by then. */
  waking: 2000,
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
  /** The browser's own, until a socket has begun it. */
  own: EventSource | undefined
  /** It comes over the socket. */
  carried = false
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

/** One socket, from its opening to its end. */
interface Line {
  readonly socket: WebSocket
  isOpen: boolean
  /** It has begun a stream: something on the way may let a socket open and pass nothing. */
  proven: boolean
  /** What was asked of it and isn't over, each with the time by which it has to begin. */
  readonly asked: Map<number, ReturnType<typeof setTimeout> | undefined>
  /** When something came last. */
  heard: number
  look: ReturnType<typeof setTimeout> | undefined
  readonly end: () => void
}

export class Live {
  private readonly sources = new Map<number, LiveSource>()
  private count = 0
  private line: Line | undefined
  private timer: ReturnType<typeof setTimeout> | undefined
  private tries = 0
  /** Something was lost, and no socket has begun a stream since. */
  private away = false

  constructor(private readonly address: () => string) {}

  open(path: string): LiveSource {
    const id = ++this.count
    const source = new LiveSource(names[path]!, path, () => {
      if (!this.sources.delete(id)) return
      const { line } = this
      if (line?.asked.has(id)) {
        clearTimeout(line.asked.get(id))
        line.asked.delete(id)
        line.socket.send(JSON.stringify({ shut: id }))
      }
      if (this.sources.size === 0) this.rest()
    })
    this.sources.set(id, source)
    this.begin(id, source)
    if (!this.line && this.timer === undefined) this.connect()
    return source
  }

  /** The browser's own for now, and asked of the socket: whichever of them is there. */
  private begin(id: number, source: LiveSource) {
    if (this.sources.get(id) !== source || source.carried) return
    source.native({
      opened: () => {
        if (!this.away || this.line) return
        // The server is back: so may its socket be, however long that was given up for.
        this.away = false
        this.tries = 0
        this.again(times.again)
      },
      lost: () => {
        this.away = true
        this.later(id, source)
      },
    })
    if (this.line?.isOpen) this.ask(this.line, id, source)
  }
  private later(id: number, source: LiveSource) {
    setTimeout(() => this.begin(id, source), times.stream)
  }
  private ask(line: Line, id: number, { name, last }: LiveSource) {
    if (line.asked.has(id)) return
    line.asked.set(
      id,
      setTimeout(() => {
        // Where others come over it, it is this one's own answer that is slow, and that one is still heard.
        if (!line.proven || Date.now() - line.heard > times.opening) line.end()
      }, times.opening),
    )
    line.socket.send(JSON.stringify({ open: name, id, ...(last === undefined ? {} : { last }) }))
  }
  /** Nobody listens any more. */
  private rest() {
    clearTimeout(this.timer)
    this.timer = undefined
    this.tries = 0
    this.line?.end()
  }
  private again(ms: number) {
    clearTimeout(this.timer)
    this.timer = setTimeout(() => {
      this.timer = undefined
      this.connect()
    }, ms)
  }

  private connect() {
    if (this.line || this.sources.size === 0) return
    let socket: WebSocket
    try {
      socket = new WebSocket(this.address())
    } catch {
      // This page may open none, now or later.
      return
    }
    const line: Line = {
      socket,
      isOpen: false,
      proven: false,
      asked: new Map(),
      heard: Date.now(),
      look: undefined,
      end: () => {
        clearTimeout(late)
        clearTimeout(line.look)
        for (const timer of line.asked.values()) clearTimeout(timer)
        line.asked.clear()
        socket.close()
        if (this.line !== line) return
        this.line = undefined
        if (this.sources.size === 0) return
        for (const [id, source] of this.sources) {
          if (!source.carried) continue
          source.carried = false
          source.lost()
          this.begin(id, source)
        }
        // One that carried something was cut off, and is back at once, as a rule. Any other is tried
        // less and less.
        if (line.proven) {
          this.away = true
          this.again(times.again)
        } else this.again(Math.min(times.try * 2 ** this.tries++, times.tryMost))
      },
    }
    const late = setTimeout(line.end, times.opening)
    this.line = line
    socket.addEventListener("open", () => {
      clearTimeout(late)
      if (this.line !== line) return socket.close()
      line.isOpen = true
      for (const [id, source] of this.sources) this.ask(line, id, source)
    })
    socket.addEventListener("message", ({ data }) => {
      if (this.line !== line) return
      line.heard = Date.now()
      this.hear(line, String(data))
    })
    socket.addEventListener("close", line.end)
  }

  /**
   * Whether it is still there. A connection can be gone without a word, and a page that hears nothing
   * can't tell that from quiet, but the fleet's stream is never quiet for long.
   */
  private watch(line: Line, silent = false) {
    line.look = setTimeout(
      () => {
        const quiet = Date.now() - line.heard > times.silent
        const beats = [...this.sources.values()].some((one) => one.name === "fleet" && one.carried)
        if (!quiet || !beats) return this.watch(line)
        // A page that was asleep, or whose timers the browser slows down, may have it all waiting.
        if (silent) return line.end()
        this.watch(line, true)
      },
      silent ? times.waking : times.look,
    )
  }

  private hear(line: Line, said: string) {
    const [, given, kind, text = ""] = /^(\d+)([+:-])([\s\S]*)$/.exec(said) ?? []
    const id = Number(given)
    const source = this.sources.get(id)
    if (!source || !line.asked.has(id)) return
    if (kind === ":") return source.text(text)
    clearTimeout(line.asked.get(id))
    // From its beginning here it is the socket's: the browser's own was kept until now.
    source.drop()
    if (kind === "+") {
      line.asked.set(id, undefined)
      source.carried = true
      if (!line.proven) {
        line.proven = true
        this.tries = 0
        this.away = false
        this.watch(line)
      }
      return source.began()
    }
    line.asked.delete(id)
    source.carried = false
    const refused = text !== "200"
    source.lost(refused)
    if (refused) return void this.sources.delete(id)
    // One stream ended, as the browser's own would: that one is asked for again.
    this.later(id, source)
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
