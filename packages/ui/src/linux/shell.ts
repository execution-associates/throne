// The shell of a throne that is on no machine: a Linux in this browser, whose terminals throne has as
// another machine's (packages/cloud/src/shell/shell.ts). This page offers it to throne over a socket
// for as long as it is open, starts it when a terminal is first asked for, and does there what throne
// asks. Its own view of a terminal goes straight to it, not by way of the cloud.
//
// Each browser of a person's has one of its own, with its own files. One tab of a browser has it at a
// time, since its disk is one: the next tab takes over when that one closes, with the same files and
// terminals.
import type { TerminalControl, TerminalNotice } from "@throne/protocol"
import { startAnew } from "../machines/anew.ts"
import { machines, nativeFetch, NativeSocket, offers, says } from "../machines/machines.ts"
import type { Hc } from "./hc.ts"
import type { Linux } from "./boot.ts"
import { Pace } from "./pace.ts"
import { cannot, mended, notStarted, otherTab, passes, unopened, unreadable } from "./says.ts"
import { typed } from "./typed.ts"
import { couldRun, idOf, labelOf } from "./where.ts"

/** A terminal of a shell's, by the browser it is in and by what it is called there. */
const addressed = /^(browser-[a-z\d-]+)\/(t[\da-z]+)$/
/** What throne may ask of it, and nothing else that herdr-core could do. */
const asked = new Set(
  "run get read send typed keys interrupt wait kill".split(" ").map((one) => `terminal.${one}`),
)
/** Of those the ones that change nothing. */
const reads = new Set(["terminal.get", "terminal.read"])
/** The socket is opened anew this often, as every stream of a page's is (cloud/src/agents/pages.ts). */
const againMs = 9 * 60_000

/** The machine tells the page that it is another's (cloud/src/shell/link.ts). */
const anothers = 4409
/** Of a terminal that opens or ends throne hears at once, unless a program does that again and again. */
const opens = () => new Pace(200, 10_000, 10_000)
/**
 * And of one that looks otherwise, by its title, its folder or its program, ever more seldom while it
 * goes on: each word of it wakes the machine and goes to every page.
 */
const changes = () => new Pace(2_000, 60_000, 5_000)
const mostTerminals = 50
/** How often its herdr-core is asked how its terminals are, at most. */
const lookMs = 1000
/** How long what is being written has to reach the disk as the page is left. */
const settleMs = 1000
const notHere = "The shell is not here."

interface About {
  readonly files: string
  /** Whose it is, for as long as this page has it. */
  readonly machine: string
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
/** What throne calls this browser, before the address of each of its terminals. */
let called: string | undefined
/** When the person last pressed or typed something in this browser's tabs. */
let touched = -Infinity
let linux: Promise<Linux> | undefined
let socket: WebSocket | undefined
/** What its disk is sealed with. The machine says it as this page is let in, and it is kept nowhere. */
let key = Promise.withResolvers<Uint8Array>()
/** Lets the next tab have it. */
let release: (() => void) | undefined
const page = crypto.randomUUID()
/** Its disk's name in this browser. */
const disk = () => `throne-${about?.machine.slice(0, 24)}`
/** Both sockets say whose page this is: the browser may have become another person's meanwhile. */
const who = () => `page=${page}&machine=${about?.machine}${named ? `&throne-machine=${named}` : ""}`
/** And the page's socket, which browser it is in. */
const which = () =>
  `${who()}&browser=${idOf(`${disk()}:id`)}&label=${encodeURIComponent(labelOf(navigator.userAgent, navigator.maxTouchPoints))}`
/** The way to the machine in front, as this browser reaches it. */
let base = ""
/** What the site calls that machine, where a site is on the way (machines/cloud.ts, `names`). */
let named: string | undefined
/** The machine that the shell was offered to: this browser has no name at another. */
let offeredTo: string | undefined
const at = (path: string) => {
  const url = new URL(base + path, location.href)
  url.protocol = url.protocol.replace("http", "ws")
  return url.href
}
const say = (message: object) => {
  if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message))
}

// ---- Linux ------------------------------------------------------------------------------------

const live = () => `${disk()}:live`
const cut = (value: unknown, most: number) =>
  typeof value === "string" ? value.slice(0, most) : value
/** Of a terminal, what throne shows of it: a program may write a title without end. */
const looks = (one: Record<string, any>) => ({
  address: one.address,
  title: cut(one.title, 200),
  cwd: cut(one.cwd, 500),
  state: one.state,
  cols: one.cols,
  rows: one.rows,
  created_ms: one.created_ms,
  foreground: one.foreground && {
    name: cut(one.foreground.name, 60),
    cwd: cut(one.foreground.cwd, 500),
  },
})
/** Tells throne of the terminals when something about them that it shows has changed. */
async function follow(from: Linux): Promise<void> {
  const hc = await from.hc()
  const core = await hc.hello
  let telling: ReturnType<typeof setTimeout> | undefined
  /** Whether its herdr-core has gone. */
  let over = false
  let lookedAt = -Infinity
  /** What throne has heard of each, and how soon it hears more: one that never rests holds up no other. */
  let told = new Map<string, { readonly text: string; readonly pace: Pace }>()
  const which = opens()
  /** Whether throne has to hear it though nothing changed: it is another socket, or a Linux that began. */
  let anew = true
  const tell = async () => {
    telling = undefined
    lookedAt = performance.now()
    const listed = await hc.call<{ terminals?: ReadonlyArray<Record<string, any>> }>(
      "terminal.list",
      {},
    )
    const terminals = (listed.terminals ?? []).slice(0, mostTerminals).map(looks)
    if (!about) return
    const now = performance.now()
    const next = new Map(
      terminals.map((one) => {
        const id = `${one.address}:${one.created_ms}`
        return [id, { text: JSON.stringify(one), pace: told.get(id)?.pace ?? changes() }] as const
      }),
    )
    const others = next.size !== told.size || [...next.keys()].some((id) => !told.has(id))
    const changed = [...next].filter(([id, one]) => told.has(id) && told.get(id)!.text !== one.text)
    if (!anew) {
      if (!others && changed.length === 0) return
      const due = Math.min(
        ...(others ? [which.due(now)] : []),
        ...changed.map(([, one]) => one.pace.due(now)),
      )
      // Not yet: it is looked at again then, and told as it is by that time.
      if (due > now) return soon(due - now)
      if (others) which.told(now)
      for (const [, one] of changed) one.pace.told(now)
    }
    told = next
    anew = false
    try {
      if (terminals.length > 0) localStorage.setItem(live(), "1")
      else localStorage.removeItem(live())
    } catch {
      // Then it starts when a terminal is asked for, not by itself.
    }
    say({ fleet: { core, terminals } })
  }
  let looksAt = Infinity
  /** Looks again in a while; where it was to look later than that, sooner. */
  const soon = (ms = Math.max(80, lookedAt + lookMs - performance.now())) => {
    if (over) return
    const at = performance.now() + ms
    if (telling !== undefined && looksAt <= at) return
    clearTimeout(telling)
    looksAt = at
    telling = setTimeout(() => void look(), ms)
  }
  /** One that failed is done again: throne would go on with what it heard last. */
  const look = () => tell().catch(() => soon(2 * lookMs))
  tellAgain = (ms) => {
    anew = true
    soon(ms)
  }
  const events = await hc.call<{ channel: number }>("events.subscribe", {})
  hc.open(events.channel, {
    onData: (bytes) => {
      hc.credit(events.channel, bytes.length)
      soon()
    },
    // A program in it may have ended herdr-core: it is started again, its terminals with it.
    onClose: () => {
      over = true
      clearTimeout(telling)
      followAgain(from)
    },
  })
  await look()
}
const followAgain = (from: Linux, wait = 500): void =>
  void setTimeout(() => {
    if (running !== from) return
    void follow(from).catch(() => followAgain(from, Math.min(wait * 2, 30_000)))
  }, wait)
let tellAgain: (ms?: number) => void = () => {}

/** The person chose to have an empty disk instead of one that can't be read. */
let anew = false
export const beginAnew = (): void => void (anew = true)

const start = (): Promise<Linux> => {
  if (linux) return linux
  // What is in the browser is all there is of it: the browser is asked not to clear it for room.
  void navigator.storage?.persist?.().catch(() => false)
  const mine: Promise<Linux> = (async () => {
    const of = about
    if (!of) throw new Error(notHere)
    const [{ startLinux }, sealing] = await Promise.all([import("./boot.ts"), key.promise])
    const made = await startLinux({
      files: of.files,
      disk: disk(),
      key: sealing,
      anew,
      relay: offers("GET shell/net") ? at(`/ws/net/?${who()}`) : undefined,
    })
    // It became another person's while this one started.
    if (about !== of) {
      made.end()
      throw new Error(notHere)
    }
    running = made
    anew = false
    const began = performance.now()
    void made.exited.then(() => {
      if (running !== made) return
      running = undefined
      if (linux === mine) linux = undefined
      say({ fleet: { core: "", terminals: [] } })
      // It wasn't ended from here, and its terminals are wanted; one that ends each time, more seldom.
      rest = performance.now() - began > 60_000 ? 1000 : Math.min(rest * 2, 30_000)
      if (hadTerminals()) keepIn(rest)
    })
    await follow(made).catch((error: unknown) => {
      // It would go on without anybody, and hold the disk that the next one needs.
      made.end()
      throw error
    })
    setTrouble(made.mended ? { text: mended, again: false } : null)
    return made
  })().catch((error: unknown) => {
    console.debug(`shell: it did not start: ${String(error)}`)
    // Another may have been begun since, once the page was open again.
    if (linux === mine) linux = undefined
    const why = error instanceof Error ? error.message : String(error)
    throw [notHere, cannot, unopened, unreadable].includes(why) ? error : new Error(notStarted(why))
  })
  linux = mine
  return mine
}
let running: Linux | undefined

/** Whether there were terminals when a page of this browser last had it. */
const hadTerminals = () => {
  try {
    return localStorage.getItem(live()) !== null
  } catch {
    return false
  }
}
/** Why the terminals that were here aren't: they are on no page then, so the page says it (shell/toasts.ts). */
export interface Trouble {
  readonly text: string
  /** Whether it helps to try again; else the text says what does. */
  readonly again: boolean
}
let trouble: Trouble | null = null
const troubled = new Set<(now: Trouble | null) => void>()
const setTrouble = (now: Trouble | null) => {
  if (trouble?.text === now?.text) return
  trouble = now
  for (const one of troubled) one(now)
}
/** Tells of it as it is and as it changes, until what it answers with is called. */
export const hearTrouble = (hear: (now: Trouble | null) => void): (() => void) => {
  troubled.add(hear)
  hear(trouble)
  return () => void troubled.delete(hear)
}
let rest = 1000
let keeping: ReturnType<typeof setTimeout> | undefined
/**
 * Linux for the terminals that were there, though nobody asks for one just now: throne knows of them
 * by it alone. It is tried until it is there, unless that is the person's to change.
 */
const keep = (wait = 1000, failed = 0): void => {
  const of = about
  if (!of) return
  void start().catch((error: unknown) => {
    if (about !== of) return
    const text = (error as Error).message
    const final = [cannot, unopened, unreadable].includes(text)
    // Once may be nothing: the next one comes in a second.
    if (final || failed > 0) setTrouble({ text, again: !final })
    if (!final) keepIn(wait, Math.min(wait * 2, 30_000), failed + 1)
  })
}
const keepIn = (ms: number, wait?: number, failed?: number): void => {
  clearTimeout(keeping)
  keeping = setTimeout(() => keep(wait, failed), ms)
}
/** The person has it tried now, and hears again if it fails. */
export const tryAgain = (): void => {
  setTrouble(null)
  keepIn(0, 1000, 1)
}

/** What throne asks, done there. */
async function serve(message: { id: string; method: string; params: object }): Promise<void> {
  const { id, method, params } = message
  // Said at once, whatever has to be started: that somebody is here.
  if (method === "shell.ready") return say({ id, result: { can: couldRun() } })
  let now: Linux | undefined
  // Whoever hears what came of it takes it for so, also after this page: so it is on the disk first. An
  // error as well: a terminal that was closed and has gone already is `not_found`, which is as good as
  // closed to who asked, and would be there again if that were not written down.
  const kept = async () => {
    if (!reads.has(method)) await now?.settle()
  }
  try {
    if (!asked.has(method)) throw new Error("the shell has no such thing")
    now = await start()
    const hc = await now.hc()
    const result =
      method === "terminal.typed"
        ? await typed((what, of) => hc.call(what, of), params as Parameters<typeof typed>[1])
        : await hc.call(method, params)
    // herdr-core answers after three seconds also where the program goes on.
    if (method === "terminal.kill" && (result as { state?: string } | null)?.state === "live")
      throw new Error("What runs there didn't end. Try again.")
    await kept()
    say({ id, result })
  } catch (error) {
    await kept()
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

/**
 * This page is not the person's any more, by the machine's word or the site's: it was locked, they
 * signed out, or somebody else signed in. What runs here ends, whoever comes next, and its screens
 * go from the page. What it wrote is on the disk, sealed, and there again once they are back.
 */
function leave(another = false): void {
  if (!about) return
  about = undefined
  for (const one of shown) one.wipe()
  const [had, before, free] = [running, socket, release]
  running = undefined
  linux = undefined
  socket = undefined
  release = undefined
  clearTimeout(trying)
  clearTimeout(keeping)
  setTrouble(null)
  opening?.close()
  opening = undefined
  before?.close()
  key.promise.catch(() => undefined)
  key.reject(new Error(notHere))
  key = Promise.withResolvers()
  mine = false
  // A page that is loaded anew offers nothing before.
  begun = another
  called = undefined
  // All else on this page is of the one before, too.
  if (another) startAnew()
  // What was written in the last second is on the disk first.
  void Promise.race([had?.settle(), new Promise((done) => setTimeout(done, settleMs))]).then(() => {
    had?.end()
    // The next tab has the disk once this one's Linux has let it go.
    free?.()
  })
}
/** Asks whose page this is now. No answer says nothing: it may be offline. */
async function whose(): Promise<void> {
  const of = about
  // By the browser's own way, which hears the site's no as well (machines/cloud.ts).
  const answer = await nativeFetch(`${base}/api/shell`, {
    headers: named ? { "throne-machine": named } : {},
  }).catch(() => undefined)
  if (!answer || !of || about !== of) return
  if (answer.headers.get("throne-site") === "another_machine") leave(true)
  else if (
    answer.status === 401 ||
    /^(locked|signed_out|not_found)$/.test(answer.headers.get("throne-site") ?? "")
  )
    leave()
  else if (answer.ok && ((await answer.json()) as About).machine !== of.machine) leave(true)
}
/** A page of several machines knows itself when this one is locked, and when it is open again. */
let hears = false
const hear = () => {
  const all = machines()
  const its = all?.front()?.id
  if (hears || !all || its === undefined) return
  hears = true
  all.hear(() => {
    const at = all.get(its)?.reach.at
    if (at === "locked" || at === "refused" || at === undefined) leave()
    else if (at === "open" && !begun && all.front()?.id === its) offerShell()
  })
}

/** The one that is being opened, and when the next is to be. There is one way at a time to be let in. */
let opening: WebSocket | undefined
let trying: ReturnType<typeof setTimeout> | undefined
const connectIn = (ms: number, wait?: number) => {
  clearTimeout(trying)
  trying = setTimeout(() => connect(wait), ms)
}
function connect(wait = 1000): void {
  const of = about
  if (!of || opening) return
  const next = new NativeSocket(at(`/ws/shell?${which()}`))
  opening = next
  // Let in, as its first word: until then it may be told that it is another's.
  const joined = () => {
    opening = undefined
    const before = socket
    socket = next
    if (touched > -Infinity) here()
    // What the one before was asked may still be under way; its answer goes by this one.
    if (before) setTimeout(() => before.close(), 1000)
    if (linux) tellAgain()
    connectIn(againMs)
  }
  next.addEventListener("message", ({ data }) => {
    if (about !== of) return next.close()
    const message = JSON.parse(String(data)) as
      | { id: string; method: string; params: object }
      | { called: string }
      | { key: string }
      | { again: number }
      | { here: true }
    if ("key" in message) {
      key.resolve(Uint8Array.from(atob(message.key), (one) => one.charCodeAt(0)))
      joined()
    } else if ("called" in message) {
      called = message.called
      try {
        localStorage.setItem(`${disk()}:called`, called)
      } catch {
        // It hears it again.
      }
    } else if ("here" in message) for (const one of heard.splice(0)) one()
    // It said more than it is heard with.
    else if ("again" in message) tellAgain(message.again)
    else void serve(message)
  })
  next.addEventListener("close", ({ code }) => {
    const wasOpening = opening === next
    if (wasOpening) opening = undefined
    if (about !== of) return
    if (code === anothers) return leave(true)
    if (!wasOpening) {
      // Another took its place, and that one looks after itself.
      if (socket !== next) return
      socket = undefined
    }
    void whose()
    // Also while the one before is still open: it is taken for the person's for a few minutes more.
    connectIn(wasOpening ? wait : 1000, Math.min(wait * 2, 30_000))
  })
}

// ---- where the person is ------------------------------------------------------------------------

/** Those who wait until throne knows that the person is here. */
const heard: Array<() => void> = []
/** Between this browser's tabs: one of them has the shell, and the person may be at another. */
let tabs: BroadcastChannel | undefined
let toldAt = -Infinity
const here = () => {
  toldAt = performance.now()
  if (mine) say({ here: Math.round(performance.now() - touched) })
  else tabs?.postMessage("here")
}
const touch = (event: Event) => {
  if (!event.isTrusted) return
  touched = performance.now()
  if (about && touched - toldAt > 2000) here()
}
for (const kind of ["pointerdown", "keydown"])
  addEventListener(kind, touch, { capture: true, passive: true })

/**
 * The person asks for a terminal on this page: so it is this browser that it comes in. Throne knows
 * that before it is asked. A page that was only just loaded is let in first.
 */
export async function askedHere(): Promise<void> {
  if (!says("GET shell")) return
  touched = performance.now()
  for (let n = 0; n < 50 && !(mine ? socket : about); n++)
    await new Promise((done) => setTimeout(done, 100))
  const known = mine ? new Promise<void>((done) => heard.push(done)) : undefined
  here()
  // Another tab says it for this one, and nobody says that it was heard.
  await Promise.race([known, new Promise((done) => setTimeout(done, mine ? 3000 : 300))])
}

/**
 * What a request adds to its address to say that it is from this browser, so that a terminal comes here
 * also while this page has yet to offer its shell. Nothing where this one couldn't have it. A page that
 * was only just loaded learns its machine first; what the person wrote waits no longer than a second.
 */
export async function fromHere(): Promise<string> {
  if (!says("GET shell") || !couldRun()) return ""
  for (let n = 0; n < 50 && !about; n++) await new Promise((done) => setTimeout(done, 20))
  return about && machines()?.front()?.id === offeredTo ? `?shell=${idOf(`${disk()}:id`)}` : ""
}

let offering: ReturnType<typeof setTimeout> | undefined
/** Offers this browser's shell to the throne in front, where that has a use for one. Asked again, it does nothing. */
export function offerShell(wait = 1000): void {
  if (begun || !says("GET shell")) return
  begun = true
  clearTimeout(offering)
  const front = machines()?.front()
  base = front?.at ?? ""
  offeredTo = front?.id
  named = front?.at === undefined ? undefined : front.id
  hear()
  void (async () => {
    const answer = await fetch("/api/shell")
    if (!answer.ok) throw new Error("no shell")
    about = (await answer.json()) as About
    const of = about
    try {
      called = localStorage.getItem(`${disk()}:called`) ?? undefined
    } catch {}
    tabs?.close()
    tabs = new BroadcastChannel(`${disk()}:here`)
    tabs.onmessage = () => {
      if (!mine) return
      touched = performance.now()
      here()
    }
    // Held until the page goes: the next tab has it then.
    await navigator.locks.request(disk(), async () => {
      if (about !== of) return
      mine = true
      connect()
      // It had terminals when a page last had it: they are to be there again.
      if (hadTerminals()) keep()
      await new Promise<void>((done) => (release = done))
    })
  })().catch(() => {
    begun = false
    // Where nothing happens nobody calls this again, and one request that failed would be no shell
    // until the page is loaded anew.
    offering = setTimeout(() => offerShell(Math.min(wait * 2, 30_000)), wait)
  })
}
// It may not get so far any more: what is written goes to the disk by itself (worker.ts).
addEventListener("pagehide", () => void running?.settle())
addEventListener("visibilitychange", () => {
  if (document.hidden) void running?.settle()
  // Somebody comes back to this page: it may not be who left it.
  else void whose()
})

// ---- a terminal on this page ----------------------------------------------------------------------

/** Why the terminals of that browser aren't to be seen here; undefined when they are. */
const elsewhere = async (browser: string): Promise<string | undefined> => {
  // It may only just have been given its name.
  for (let n = 0; n < 20 && called === undefined; n++)
    await new Promise((done) => setTimeout(done, 100))
  if (browser !== called)
    return `This terminal is in another browser of yours (${browser.replace("browser-", "").replaceAll("-", " ")}), with files of its own. It goes on there; New terminal opens one here.`
  if (mine) return undefined
  // It has just been loaded, and hasn't asked for it yet.
  for (let n = 0; n < 20 && !mine; n++) await new Promise((done) => setTimeout(done, 100))
  return mine ? undefined : otherTab
}

/** Those on this page. */
const shown = new Set<LocalTerminal>()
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
    shown.add(this)
    void this.attach().catch((error: unknown) =>
      this.over(error instanceof Error ? error.message : String(error)),
    )
  }
  /** Its text goes from the page: the screen's and what was scrolled away. */
  wipe(): void {
    const reset = new TextEncoder().encode("\u001bc")
    this.onmessage?.(new MessageEvent("message", { data: reset.buffer }))
    this.over("disconnected")
  }
  private async attach(): Promise<void> {
    // It is asked for as the page begins. Locked, the pane tries again by itself until it is open.
    for (let n = 0; n < 20 && !about; n++) await new Promise((done) => setTimeout(done, 100))
    if (!about) return this.over("disconnected")
    const [, browser = "", terminal = ""] = addressed.exec(this.query.get("t") ?? "") ?? []
    const no = await elsewhere(browser)
    if (no) return this.over(no)
    const linuxNow = await start()
    const hc = await linuxNow.hc()
    const { channel } = await hc.call<{ channel: number }>("terminal.attach", {
      terminal,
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
    shown.delete(this)
    if (this.readyState === WebSocket.CLOSED) return
    // Linux began anew, and its shell comes in a moment: the pane tries again by itself.
    const reason = /\b(lost|restarted|stopped)\b/.test(why) && !passes(why) ? "disconnected" : why
    this.readyState = WebSocket.CLOSED
    const notice: TerminalNotice = { type: "closed", reason }
    this.onmessage?.(new MessageEvent("message", { data: JSON.stringify(notice) }))
    this.onclose?.(new CloseEvent("close"))
  }
  send(data: string | Uint8Array): void {
    const { hc, channel } = this
    if (!hc || channel === undefined || this.query.get("observe") === "1") return
    if (typeof data === "string") {
      const control = JSON.parse(data) as Extract<TerminalControl, { type: "resize" | "focus" }>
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
    shown.delete(this)
    if (this.channel !== undefined) this.hc?.close(this.channel)
    this.channel = undefined
    this.readyState = WebSocket.CLOSED
  }
}

/** Whether a terminal is of a Linux in one of the person's browsers. */
export const isLocal = (address: string | undefined): boolean =>
  address !== undefined && addressed.test(address) && says("GET shell")

/** The way to a terminal: this browser's own, or throne's socket. */
export const termSocket = (query: URLSearchParams): TermSocket =>
  isLocal(query.get("t") ?? undefined)
    ? new LocalTerminal(query)
    : new WebSocket(
        `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws/term?${query}`,
      )
