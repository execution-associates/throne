// The person's cloud machine, one more of this page's machines. Nothing is sealed on the way to it
// and it holds no key: the site runs it and lets the person in, by their sign-in there. So it is the
// site that says whether it is open, and how long, and the page asks it straight.
import type { Times } from "@throne/link/talk"
import { machinePath } from "../linked/address.ts"
import { cover } from "../linked/gate.ts"
import { startAnew } from "./anew.ts"
import type { CloudSite, Host } from "../linked/host.ts"
import { setLinkControls } from "../linked/marker.ts"
import type { Machine, Machines, Reach, Way } from "./machines.ts"
import { readOffers } from "./offers.ts"

/**
 * Every request and socket names the machine that this page was opened for, and the site refuses it,
 * before anything is done, where whoever is signed in by then has another: the cookie that goes along is
 * the browser's, whoever sits before it. A request says it in this header, a socket in its query.
 */
export const names = "throne-machine"
/** The site's own no, which a machine can't say: anything else is an answer of the machine's. */
const siteSays = "throne-site"
const againMs = 5_000
/** While somebody is at it, the site hears so this often: its times count from there. */
const touchMs = 60_000

const lost = (reads: boolean) =>
  new Error(
    reads
      ? "The connection was lost."
      : "The connection was lost before the machine answered. Look before you do it again.",
  )

export const openCloud = (
  site: CloudSite,
  given: NonNullable<Awaited<ReturnType<CloudSite["about"]>>>,
  host: Host,
  all: Machines,
  on: {
    /** Told each time it opens. */
    readonly opened: () => void
    readonly leave: () => void
    readonly signOut: () => void
    /** Locks all that the page shows. */
    readonly lock: () => void
  },
) => {
  // This address belongs to the cloud machine even while another is in front.
  const { id, name, slug } = given
  const base = machinePath(slug)
  if (!base) throw new Error("Invalid cloud machine address")
  const prefix = base.slice(0, -1)
  const machine = { id, name }
  let times: Times = given.times
  let heard: number | null = null
  let ahead = false
  /** The page is asking for something of its own. */
  let aside = false
  let shown = false
  let again: ReturnType<typeof setTimeout> | undefined
  let touched = 0
  /** The site knows nobody here any more. */
  let over = false

  const reach = () => all.get(id)?.reach
  const draw = () => {
    const now = reach()
    if (!ahead || aside || !now) return
    cover(
      over
        ? { at: "signed_out" }
        : now.at === "open" || now.at === "opening" || now.at === "locked"
          ? now.at === "open"
            ? { at: "open", machine: id, version: "" }
            : { at: now.at }
          : now.at === "refused"
            ? { at: "switched_off" }
            : { at: "lost", why: "unreachable" },
      machine,
      host,
      { opened: shown, unlock: site.unlock, leave: on.leave },
    )
  }
  const reached = (next: Reach) => {
    // Nothing but signing in opens it again.
    if (over && next.at !== "locked") return
    clearTimeout(again)
    if (next.at === "open") heard = Date.now()
    // Looked for until it is back; a locked one waits for its person.
    if (next.at !== "open" && next.at !== "locked") again = setTimeout(() => void look(), againMs)
    if (reach()?.at === next.at) return
    all.reached(id, next)
    if (next.at === "open" && ahead) {
      on.opened()
      shown = true
    }
    draw()
  }
  /** What the machine can do, once it is open: the page offers nothing else. */
  const learn = async () => {
    // One that said nothing is asked again when it comes back.
    if (self.offers && self.offers.length > 0) return
    self = {
      ...self,
      offers: await readOffers((signal) => ask("/api/offers", { signal }, true)),
    }
    all.put({ ...self, reach: reach() ?? self.reach })
  }
  /** Asks the site how it stands. */
  const check = async () => {
    try {
      const now = await site.about()
      if (now && (now.id !== id || now.slug !== slug)) return another()
      if (reach()?.at === "locked") return
      if (!now) {
        // Theirs is gone or switched off, or whoever is signed in now has none: a request tells.
        // Ask as the page does when opening. The site tells an older HEAD probe to reload
        // even for the same person, which would lose the page and the reason it closed.
        const said = await site.fetch(`${prefix}/api/offers`, {
          cache: "no-store",
          signal: AbortSignal.timeout(20_000),
          headers: { [names]: id },
        })
        void said.body?.cancel()
        const reason = said.headers.get(siteSays)
        if (reason === "another_machine") return another()
        if (reason === "signed_out") return signedOut()
        if (reach()?.at === "locked") return
        if (reason === "locked") return reached({ at: "locked" })
        if (reason === "not_found") return reached({ at: "refused", why: "Switched off for now" })
        return reached({ at: "offline", since: heard })
      }
      times = now.times
      if (now.open) await learn()
      // It said nothing of what it can do, or too late: that is a bad connection, and looked at again.
      if (now.open && !self.offers?.length) return reached({ at: "offline", since: heard })
      reached({ at: now.open ? "open" : "locked" })
    } catch {
      if (reach()?.at !== "locked") reached({ at: "offline", since: heard })
    }
  }
  // Many requests can fail at once when the machine is switched off.
  let checking: Promise<void> | undefined
  const look = () =>
    (checking ??= check().finally(() => {
      checking = undefined
    }))
  /** Somebody else is signed in here now. */
  const another = () => {
    over = true
    reached({ at: "locked" })
    startAnew()
  }
  const signedOut = () => {
    if (over) return
    over = true
    clearTimeout(again)
    all.reached(id, { at: "locked", signedOut: true })
    draw()
  }
  /** What the site's no comes to. */
  const refused = (said: string) => {
    if (said === "another_machine") return another()
    if (said === "signed_out") return signedOut()
    if (said === "locked") return reached({ at: "locked" })
    if (said === "away") return reached({ at: "offline", since: heard })
    if (said === "not_found" && reach()?.at !== "refused") void look()
  }
  const words: Readonly<Record<string, string>> = {
    locked: `${name} is locked.`,
    signed_out: "You are no longer signed in.",
    slow_down: `${name} is asked too much at once. Try again in a minute.`,
    too_much_open: "Too much is open at once. Close a page and try again.",
    too_large: "That is too big for a cloud machine: 32 MB at most.",
  }

  const ask = async (path: string, init: RequestInit, reads: boolean): Promise<Response> => {
    let answer: Response
    try {
      const headers = new Headers(init.headers)
      headers.set(names, id)
      // A browser may keep an answer for good, as the one of a machine that was deleted, and the next
      // person here would have it.
      answer = await site.fetch(prefix + path, { ...init, headers, cache: "no-store" })
    } catch (error) {
      if (init.signal?.aborted) throw error
      reached({ at: "offline", since: heard })
      throw lost(reads)
    }
    const said = answer.headers.get(siteSays)
    if (said === null) {
      if (reach()?.at === "offline") reached({ at: "open" })
      return answer
    }
    refused(said)
    // What it hasn't is said as a machine says it.
    if (said === "not_found") return answer
    throw new Error(words[said] ?? `${name} can't be reached now.`)
  }

  const way: Way = {
    request: async (request) => {
      const { pathname, search } = new URL(request.url)
      const reads = request.method === "GET" || request.method === "HEAD"
      return ask(
        pathname + search,
        {
          method: request.method,
          headers: request.headers,
          ...(reads ? {} : { body: await request.arrayBuffer() }),
        },
        reads,
      )
    },
    open: (path, hear) => {
      if (path.startsWith("/ws/")) {
        const url = new URL(prefix + path, location.href)
        url.protocol = url.protocol.replace("http", "ws")
        url.searchParams.set(names, id)
        const socket = new site.Socket(url)
        socket.binaryType = "arraybuffer"
        socket.addEventListener("open", () => hear({ type: "open" }))
        socket.addEventListener("message", ({ data }) =>
          hear(
            typeof data === "string"
              ? { type: "text", data }
              : { type: "bytes", bytes: new Uint8Array(data as ArrayBuffer) },
          ),
        )
        socket.addEventListener("close", ({ code }) => {
          // A page isn't told why a socket was refused or ended, so the site is asked.
          if (code !== 1000) void look()
          hear({ type: "close", code })
        })
        return { send: (data) => socket.send(data as string), close: () => socket.close() }
      }
      const over = new AbortController()
      void (async () => {
        let code = 1006
        try {
          const answer = await ask(
            path,
            { headers: { accept: "text/event-stream" }, signal: over.signal },
            true,
          )
          if (answer.ok && answer.body) {
            hear({ type: "open" })
            const text = answer.body.pipeThrough(
              new TextDecoderStream() as ReadableWritablePair<string, Uint8Array<ArrayBuffer>>,
            )
            for (const from = text.getReader(); ;) {
              const { done, value } = await from.read()
              if (done) break
              hear({ type: "text", data: value })
            }
          } else {
            void answer.body?.cancel()
            // A machine without this stream says so, and is not asked for it again.
            if (answer.status < 500 && !answer.headers.has(siteSays)) code = 1008
          }
        } catch {}
        if (!over.signal.aborted) hear({ type: "close", code })
      })()
      return { send: () => undefined, close: () => over.abort() }
    },
  }

  const touch = () => {
    if (reach()?.at !== "open" || Date.now() - touched < touchMs) return
    touched = Date.now()
    // It may be no longer theirs to touch.
    void site.touch(id).catch(() => look())
  }
  const lock = () => {
    reached({ at: "locked" })
    // Until the site has heard it, another tab of this browser would still open it.
    const tell = (tries: number): void =>
      void site.lock(id).then(look, () => {
        if (tries > 1) setTimeout(() => tell(tries - 1), 2_000)
      })
    tell(30)
  }
  const controls = () =>
    setLinkControls({
      name: "browser",
      cloud: true,
      ...(host.feedback ? { feedback: (said) => host.feedback!(said, id) } : {}),
      lock: on.lock,
      times: () => times,
      setTimes: async (next) => {
        times = await site.setTimes(id, next)
      },
      leave: on.leave,
      signOut: on.signOut,
    })

  let self: Machine = {
    id,
    name,
    kind: "cloud",
    way,
    at: prefix,
    reach: { at: "opening" },
    unlock: site.unlock,
    touch,
  }
  all.put(self)
  // Another tab may have locked it, or its time ran out while nobody looked.
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) void look()
  })

  return {
    id,
    lock,
    touch: () => ahead && touch(),
    /** What the site said of it as the page began. */
    begin: async () => {
      if (given.open) await learn()
      // It may have been locked meanwhile, which the site said to that.
      if (reach()?.at === "opening") reached({ at: given.open ? "open" : "locked" })
    },
    aside: (now: boolean) => {
      aside = now
      if (!now) draw()
    },
    inFront: (front: string) => {
      ahead = front === id
      if (!ahead) return
      shown ||= reach()?.at === "open"
      controls()
      draw()
    },
  }
}
