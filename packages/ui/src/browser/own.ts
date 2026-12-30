// The person's own Chrome for the agents in the cloud, where they have Throne's extension in it
// (packages/cloud/extension). This page stands between the two and decides nothing: it hands on what an
// agent asks, and what the extension answers. The extension speaks to a page of the site alone, and what
// agents may do is said in its own windows.
import { machines, nativeFetch, NativeSocket, says } from "../machines/machines.ts"

const what = "GET own-chrome"
/** The machine whose agents may use this Chrome: the one in the cloud, whichever is in front. */
interface Place {
  /** Its id, on a page of several. */
  readonly id?: string
  /** Before each of its addresses. */
  readonly at: string
  readonly ask: (path: string) => Promise<Response>
}
const place = (): Place | undefined => {
  const all = machines()
  if (!all)
    return says(what)
      ? { at: "", ask: (path) => nativeFetch(path, { cache: "no-store" }) }
      : undefined
  const one = all.list().find(({ offers }) => offers?.includes(what))
  return one && { id: one.id, at: one.at ?? "", ask: (path) => all.ask(one.id, path) }
}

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
/** One is on its way, or is waited with. */
let opening = false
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
  if (document.hidden) return
  if (!about) await begin()
  if (!about) return
  const got = (await ask({ do: "hello", ...whose() }, 3000)) as { value?: State } | undefined
  on = got?.value?.connected === true && got.value.on === true
  if (on) {
    if (!socket && !opening) connect()
    return
  }
  const before = socket
  socket = undefined
  before?.close()
}

function connect(wait = 1000): void {
  const front = place()
  if (!about || !on || !front) return void (opening = false)
  opening = true
  const url = new URL(`${front.at}/ws/own-chrome`, location.href)
  url.protocol = url.protocol.replace("http", "ws")
  url.searchParams.set("page", page)
  url.searchParams.set("machine", about.machine)
  if (front.id !== undefined) url.searchParams.set("throne-machine", front.id)
  const next = new NativeSocket(url)
  let opened = false
  let again: ReturnType<typeof setTimeout> | undefined
  next.addEventListener("open", () => {
    opened = true
    opening = false
    const before = socket
    socket = next
    // What the one before was asked may still be under way.
    if (before) setTimeout(() => before.close(), 1000)
    again = setTimeout(() => connect(), againMs)
  })
  next.addEventListener("message", ({ data }) => {
    void (async () => {
      const { id, asked } = JSON.parse(String(data)) as { id: string; asked: { do: string } }
      // A computer that slept has it only now, and the agent was told long ago that nothing came of it.
      if (asked.do !== "read" && !(await waits(front, id))) return
      const got = ((await ask({ ...asked, ...whose() }, 115_000)) ?? {
        error: "Throne's extension did not answer in the person's Chrome.",
      }) as { value?: unknown; error?: string }
      const out = JSON.stringify({ id, ...got })
      const by = next.readyState === WebSocket.OPEN ? next : socket
      if (by?.readyState === WebSocket.OPEN) by.send(out)
    })()
  })
  next.addEventListener("close", () => {
    clearTimeout(again)
    if (opened && socket !== next) return
    socket = undefined
    opening = true
    // It may be another account's by now, or signed out: that is asked first.
    setTimeout(() => void begin().then(() => connect(Math.min(wait * 2, 30_000))), wait)
  })
}
const waits = async (at: Place, id: string): Promise<boolean> => {
  const got = await at.ask(`/api/own-chrome/waits/${id}`).catch(() => undefined)
  return got?.ok === true && ((await got.json()) as { waits?: boolean }).waits === true
}
async function begin(): Promise<void> {
  const answer = await place()
    ?.ask("/api/own-chrome")
    .catch(() => undefined)
  if (!answer) return
  // Nobody's any more, or another's. Any other trouble passes, and what is known stays.
  if (!answer.ok)
    return void (/^(401|403|404|409)$/.test(String(answer.status)) && (about = undefined))
  const its = (await answer.json()) as Omit<About, "account">
  // The extension's window names whose agents they are. A site that says no name has one account.
  const { user } = (await nativeFetch("/api/me", { cache: "no-store" })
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
  if (begun || !place() || !runtime()?.sendMessage) return
  begun = true
  void begin().then(() => {
    void look()
    setInterval(() => void look(), lookMs)
    for (const event of ["visibilitychange", "focus"])
      (event === "focus" ? window : document).addEventListener(event, () => void look())
  })
}
