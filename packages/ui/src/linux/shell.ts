// The shell of a throne that is on no machine: a Linux in this browser, whose terminals throne has as
// another machine's (packages/cloud/src/shell/shell.ts). This page offers it to throne over a socket
// for as long as it is open, starts it when a terminal is first asked for, and does there what throne
// asks. Its own view of a terminal goes straight to it, not by way of the cloud.
//
// One tab of a browser has it at a time, since its disk is one: the next tab takes over when that one
// closes, with the same files and terminals.
import type { TerminalControl, TerminalNotice } from "@throne/protocol"
import { machines, NativeSocket, offers, says } from "../machines/machines.ts"
import type { Hc } from "./hc.ts"
import type { Linux } from "./boot.ts"

const prefix = "browser/"
/** What throne may ask of it, and nothing else that herdr-core could do. */
const asked = new Set(
  "run get read send keys interrupt wait kill".split(" ").map((one) => `terminal.${one}`),
)
/** The socket is opened anew this often, as every stream of a page's is (cloud/src/agents/pages.ts). */
const againMs = 9 * 60_000

interface About {
  readonly files: string
  readonly disk: string
}
/** A socket or a stream of a terminal's, as much of it as its pane uses. */
export interface TermSocket {
  binaryType: string
  readonly readyState: number
  onopen: ((event: Event) => void) | null
  onmessage: ((event: MessageEvent) => void) | null
  onclose: ((event: CloseEvent) => void) | null
  send(data: string | Uint8Array<ArrayBuffer>): void
  close(): void
}

let begun = false
let about: About | undefined
/** Whether this tab is the one that has it. */
let mine = false
/** Another browser has one open for this account, which is throne's until it closes. */
let taken = false
let linux: Promise<Linux> | undefined
let socket: WebSocket | undefined
const page = crypto.randomUUID()
/** The way to the machine in front, as this browser reaches it. */
let base = ""
const at = (path: string) => {
  const url = new URL(base + path, location.href)
  url.protocol = url.protocol.replace("http", "ws")
  return url.href
}
const say = (message: object) => {
  if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message))
}

// ---- Linux ------------------------------------------------------------------------------------

const live = () => `${about?.disk}:live`
/** Tells throne of the terminals whenever something about them changes. */
async function follow(from: Linux): Promise<void> {
  const hc = await from.hc()
  const core = await hc.hello
  let telling: ReturnType<typeof setTimeout> | undefined
  const tell = async () => {
    telling = undefined
    const listed = await hc.call<{ terminals?: ReadonlyArray<unknown> }>("terminal.list", {})
    const terminals = listed.terminals ?? []
    try {
      if (terminals.length > 0) localStorage.setItem(live(), "1")
      else localStorage.removeItem(live())
    } catch {
      // Then it starts when a terminal is asked for, not by itself.
    }
    say({ fleet: { core, terminals } })
  }
  tellAgain = () => (telling ??= setTimeout(() => void tell().catch(() => undefined), 80))
  const events = await hc.call<{ channel: number }>("events.subscribe", {})
  hc.open(events.channel, {
    onData: (bytes) => {
      hc.credit(events.channel, bytes.length)
      tellAgain()
    },
    // A program in it may have ended herdr-core: it is started again, its terminals with it.
    onClose: () => {
      clearTimeout(telling)
      setTimeout(() => void follow(from).catch(() => undefined), 500)
    },
  })
  await tell()
}
let tellAgain = () => {}

const start = (): Promise<Linux> =>
  (linux ??= (async () => {
    const { startLinux } = await import("./boot.ts")
    const made = await startLinux({
      ...about!,
      relay: offers("GET shell/net") ? at("/ws/net/") : undefined,
    })
    void made.exited.then(() => {
      linux = undefined
      say({ fleet: { core: "", terminals: [] } })
    })
    await follow(made)
    return made
  })().catch((error: unknown) => {
    linux = undefined
    throw error
  }))

/** What throne asks, done there. */
async function serve(message: { id: string; method: string; params: object }): Promise<void> {
  const { id, method, params } = message
  try {
    if (!asked.has(method)) throw new Error("the shell has no such thing")
    const hc = await (await start()).hc()
    say({ id, result: await hc.call(method, params) })
  } catch (error) {
    say({
      id,
      error: {
        message: error instanceof Error ? error.message : String(error),
        kind: (error as { kind?: string }).kind,
      },
    })
  }
}

// ---- the way to throne --------------------------------------------------------------------------

function connect(wait = 1000): void {
  const next = new NativeSocket(at(`/ws/shell?page=${page}`))
  let again: ReturnType<typeof setTimeout> | undefined
  next.addEventListener("open", () => {
    wait = 1000
    const before = socket
    socket = next
    taken = false
    // What the one before was asked may still be under way; its answer goes by this one.
    if (before) setTimeout(() => before.close(), 1000)
    if (linux) tellAgain()
    again = setTimeout(() => connect(), againMs)
  })
  next.addEventListener("message", ({ data }) => {
    const message = JSON.parse(String(data)) as
      | { id: string; method: string; params: object }
      | { taken: true }
    if ("taken" in message) taken = true
    else void serve(message)
  })
  next.addEventListener("close", () => {
    clearTimeout(again)
    if (socket !== next && socket !== undefined) return
    socket = undefined
    setTimeout(() => connect(Math.min(wait * 2, 30_000)), wait)
  })
}

/** Offers this browser's shell to the throne in front, where that has a use for one. Asked again, it does nothing. */
export function offerShell(): void {
  if (begun || !says("GET shell")) return
  begun = true
  base = machines()?.front()?.at ?? ""
  void (async () => {
    const answer = await fetch("/api/shell")
    if (!answer.ok) throw new Error("no shell")
    about = (await answer.json()) as About
    // Held until the page goes: the next tab has it then.
    await navigator.locks.request(about.disk, () => {
      mine = true
      connect()
      addEventListener("visibilitychange", () => {
        if (document.hidden) void linux?.then((one) => one.settle()).catch(() => undefined)
      })
      // It had terminals when a page last had it: they are to be there again.
      let had = false
      try {
        had = localStorage.getItem(live()) !== null
      } catch {}
      if (had) void start().catch(() => undefined)
      return new Promise<never>(() => undefined)
    })
  })().catch(() => {
    begun = false
  })
}

// ---- a terminal on this page ----------------------------------------------------------------------

/** Why it isn't to be seen here; undefined when it is. */
const elsewhere = async (): Promise<string | undefined> => {
  if (taken) return "The shell is open in another browser. Close Throne there to have it here."
  if (mine) return undefined
  // It has just been loaded, and hasn't asked for it yet.
  for (let n = 0; n < 20 && !mine; n++) await new Promise((done) => setTimeout(done, 100))
  if (mine) return undefined
  const held = (await navigator.locks.query()).held?.some((one) => one.name === about?.disk)
  return held
    ? "The shell is open in another tab of this browser. Close that one to have it here."
    : "The shell is open in another browser. Close Throne there to have it here."
}

/** A terminal of this browser's, as the socket that throne's server has for its own. */
class LocalTerminal implements TermSocket {
  binaryType = "arraybuffer"
  readyState: number = WebSocket.CONNECTING
  onopen: TermSocket["onopen"] = null
  onmessage: TermSocket["onmessage"] = null
  onclose: TermSocket["onclose"] = null
  private hc: Hc | undefined
  private channel: number | undefined

  constructor(private readonly query: URLSearchParams) {
    void this.attach().catch((error: unknown) =>
      this.over(error instanceof Error ? error.message : String(error)),
    )
  }
  private async attach(): Promise<void> {
    const no = await elsewhere()
    if (no) return this.over(no)
    const linuxNow = await start()
    const hc = await linuxNow.hc()
    const { channel } = await hc.call<{ channel: number }>("terminal.attach", {
      terminal: this.query.get("t")!.slice(prefix.length),
      cols: Number(this.query.get("cols") ?? 80),
      rows: Number(this.query.get("rows") ?? 24),
      observe: this.query.get("observe") === "1",
      history: 2000,
    })
    if (this.readyState !== WebSocket.CONNECTING) return hc.close(channel)
    this.hc = hc
    this.channel = channel
    this.readyState = WebSocket.OPEN
    this.onopen?.(new Event("open"))
    hc.open(channel, {
      onData: (bytes) => {
        // A copy: what it is a view of moves on.
        this.onmessage?.(new MessageEvent("message", { data: bytes.slice().buffer }))
        hc.credit(channel, bytes.length)
      },
      onClose: (reason) => {
        this.channel = undefined
        this.over(reason)
      },
    })
  }
  private over(why: string): void {
    if (this.readyState === WebSocket.CLOSED) return
    // Linux began anew, and its shell comes in a moment: the pane tries again by itself.
    const reason = /\b(lost|restarted|stopped)\b/.test(why) ? "disconnected" : why
    this.readyState = WebSocket.CLOSED
    const notice: TerminalNotice = { type: "closed", reason }
    this.onmessage?.(new MessageEvent("message", { data: JSON.stringify(notice) }))
    this.onclose?.(new CloseEvent("close"))
  }
  send(data: string | Uint8Array): void {
    const { hc, channel } = this
    if (!hc || channel === undefined || this.query.get("observe") === "1") return
    if (typeof data === "string") {
      const control = JSON.parse(data) as TerminalControl
      if (control.type === "resize") hc.resize(channel, control.cols, control.rows)
      else hc.send(channel, 4, new Uint8Array([control.focused ? 1 : 0]))
      return
    }
    // The focus frame has said it already: the core would take these for keys that were pressed.
    if (
      data.length === 3 &&
      data[0] === 0x1b &&
      data[1] === 0x5b &&
      (data[2] === 0x49 || data[2] === 0x4f)
    )
      return
    hc.send(channel, 0, data)
  }
  close(): void {
    if (this.channel !== undefined) this.hc?.close(this.channel)
    this.channel = undefined
    this.readyState = WebSocket.CLOSED
  }
}

/** The way to a terminal: this browser's own, or throne's socket. */
export const termSocket = (query: URLSearchParams): TermSocket =>
  query.get("t")?.startsWith(prefix) && says("GET shell")
    ? new LocalTerminal(query)
    : new WebSocket(
        `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws/term?${query}`,
      )
