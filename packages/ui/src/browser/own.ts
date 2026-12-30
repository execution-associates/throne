// The person's own Chrome for the agents in the cloud, where they have Throne's extension in it
// (packages/cloud/extension). This page stands between the two and decides nothing: it hands on what an
// agent asks, and what the extension answers. The extension speaks to a page of the site alone, and what
// agents may do is said in its own windows.
import { machines, NativeSocket, says } from "../machines/machines.ts"

interface Runtime {
  sendMessage(id: string, message: unknown, answered: (answer: unknown) => void): void
  readonly lastError?: unknown
}
const runtime = (): Runtime | undefined =>
  (globalThis as unknown as { chrome?: { runtime?: Runtime } }).chrome?.runtime
interface About {
  /** The extension's id. */
  readonly id: string
  readonly machine: string
  /** What the person calls the account. */
  readonly account: string
}
interface State {
  readonly connected: boolean
  readonly on: boolean
}

/** The socket is opened anew this often, as every one of a page's is. */
const againMs = 9 * 60_000
/** How often the extension is asked how it stands, while this page is looked at. */
const lookMs = 20_000
const page = crypto.randomUUID()
let begun = false
let about: About | undefined
let socket: WebSocket | undefined
let on = false

/** What the extension answers, or undefined where there is none. */
const ask = (message: object, ms: number): Promise<unknown> =>
  new Promise((done) => {
    const late = setTimeout(() => done(undefined), ms)
    try {
      if (!runtime()?.sendMessage) throw new Error("no extension")
      runtime()?.sendMessage(about!.id, message, (answer) => {
        clearTimeout(late)
        // Read, or Chrome writes to the console that nobody did.
        void runtime()?.lastError
        done(answer)
      })
    } catch {
      clearTimeout(late)
      done(undefined)
    }
  })
const whose = () => ({ machine: about!.machine, account: about!.account })

async function look(): Promise<void> {
  if (!about || document.hidden) return
  const got = (await ask({ do: "hello", ...whose() }, 3000)) as { value?: State } | undefined
  const now = got?.value?.connected === true && got.value.on === true
  if (now === on) return
  on = now
  if (on) connect()
  else {
    const before = socket
    socket = undefined
    before?.close()
  }
}

function connect(wait = 1000): void {
  if (!about || !on) return
  const front = machines()?.front()
  const url = new URL(`${front?.at ?? ""}/ws/own-chrome`, location.href)
  url.protocol = url.protocol.replace("http", "ws")
  url.searchParams.set("page", page)
  url.searchParams.set("machine", about.machine)
  if (front?.at !== undefined) url.searchParams.set("throne-machine", front.id)
  const next = new NativeSocket(url)
  let opened = false
  let again: ReturnType<typeof setTimeout> | undefined
  next.addEventListener("open", () => {
    opened = true
    const before = socket
    socket = next
    // What the one before was asked may still be under way.
    if (before) setTimeout(() => before.close(), 1000)
    again = setTimeout(() => connect(), againMs)
  })
  next.addEventListener("message", ({ data }) => {
    void (async () => {
      const { id, asked } = JSON.parse(String(data)) as { id: string; asked: object }
      const got = ((await ask({ ...asked, ...whose() }, 115_000)) ?? {
        error: "Throne's extension did not answer in the person's Chrome.",
      }) as { value?: unknown; error?: string }
      const out = JSON.stringify({ id, ...got })
      const by = next.readyState === WebSocket.OPEN ? next : socket
      if (by?.readyState === WebSocket.OPEN) by.send(out)
    })()
  })
  next.addEventListener("close", () => {
    if (opened && socket !== next) return
    clearTimeout(again)
    socket = undefined
    // It may be another account's by now, or signed out: that is asked first.
    setTimeout(() => void begin().then(() => connect(Math.min(wait * 2, 30_000))), wait)
  })
}
async function begin(): Promise<void> {
  const answer = await fetch("/api/own-chrome", { cache: "no-store" }).catch(() => undefined)
  if (!answer) return
  if (!answer.ok) return void (about = undefined)
  const its = (await answer.json()) as Omit<About, "account">
  // The extension's window names whose agents they are. A site that says no name has one account.
  const { user } = (await fetch("/api/me", { cache: "no-store" })
    .then((one) => (one.ok ? one.json() : {}))
    .catch(() => ({}))) as { user?: { email?: string } | null }
  about = { ...its, account: user?.email ?? "this throne" }
}

/** How it stands in this browser, for Settings to show: `missing` is where no extension answers. */
export type Stands = "missing" | "unconnected" | "off" | "on"
export interface Own {
  readonly stands: Stands
  /** Where the extension is had. */
  readonly get: string
}
export async function ownChrome(): Promise<Own | null> {
  if (!about) await begin()
  if (!about) return null
  const get = `https://chromewebstore.google.com/detail/${about.id}`
  const got = (await ask({ do: "hello", ...whose() }, 3000)) as { value?: State } | undefined
  if (!got?.value) return { stands: "missing", get }
  const { connected, on } = got.value
  return { stands: !connected ? "unconnected" : on ? "on" : "off", get }
}

/** Offers this Chrome to the throne in front, where that has a use for one. Asked again, it does nothing. */
export function offerChrome(): void {
  if (begun || !says("GET own-chrome") || !runtime()?.sendMessage) return
  begun = true
  void begin().then(() => {
    void look()
    setInterval(() => void look(), lookMs)
    for (const what of ["visibilitychange", "focus"])
      (what === "focus" ? window : document).addEventListener(what, () => void look())
  })
}
