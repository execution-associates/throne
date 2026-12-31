// The browser of a machine's agents: Chrome at Cloudflare (Browser Run), driven through DevTools, one
// for each machine and one agent's at a time. The person watches it in a tab beside the agent, and
// takes it over with one press: then the agent neither touches nor sees it until it is given back.
//
// A page's words may mislead the agent that reads them, and what it does here it does with whatever
// sign-ins the person has made. So it types no password, code or card number, gives no file, reaches
// public sites alone and never throne's own; what it does is on the person's screen as it does it. What the
// person types goes to the page alone: it is not kept, logged or shown to a model.
//
// What its pages ask for is counted toward the day's (limits.ts), and too much of one host in a minute
// closes it. Which hosts those are is held in memory for that minute alone: never written or reported.
//
// It is an object of its own beside the guard, as pictures of the page pass here many times a second.
// Its sign-ins are sealed as it closes, by a key made for this machine that the machine itself has not.
import { DurableObject } from "cloudflare:workers"
import { hkdfSync } from "node:crypto"
import { Sealer } from "../../../server/src/sealer.ts"
import type { Env } from "../guard.ts"
import { inTime } from "../agents/time.ts"
import { among, isPublic, ownHosts, publicPage } from "../public.ts"
import { type Hands, hands, type What } from "./hands.ts"
import { wall } from "./wall.ts"

const desk = { w: 1280, h: 800, scale: 1, touch: false }
type Size = typeof desk
export const times = {
  /** Without a hand on it, it is closed: soon after an agent's, later after its person's. */
  idle: 5 * 60_000,
  held: 10 * 60_000,
  /** Another agent has it once the one before did nothing with it for so long. */
  lease: 2 * 60_000,
  /** How often it is counted, and looked at. */
  look: 60_000,
  /** How often what the pages asked for is added up. */
  count: 2000,
  /** When a browser that would not close is asked again, and when it is given up on: Cloudflare ends it itself. */
  retry: 5000,
  giveUp: 600_000,
  /** How long to wait for a browser where none may begin, at first, and in all. */
  again: 1000,
  wait: 90_000,
}
/** How long DevTools may take to answer: a page that computes without end answers nothing. */
const answerMs = 15_000
/** A page that says nothing for so long is left rather than waited for. */
const liveMs = 1500
/** Everything that a page or a worker begins is watched before it asks for anything. */
const watches = { autoAttach: true, waitForDebuggerOnStart: true, flatten: true }
const world = "throne"
const mostTabs = 10
const keptMs = 30 * 86_400_000
/** What is kept of sign-ins at most, in bytes, and of one site's: none fills the room of the others. */
const mostKept = 1_200_000
const mostOfSite = 60_000
/** How long the end of a browser waits for a page that may not answer. */
const endMs = 1500

const taken =
  "The person has the browser now, and you neither see nor touch it until they give it back. You get a message then: do something else, or say that you wait and end your turn."
const theirs =
  "Say what is needed, ask them to press Take over in the tab Browser of this chat, to do it there and to press Give it back, and end your turn: you get a message then."

type Dialled = WebSocket & { accept(): void }
interface Tab {
  readonly target: string
  readonly session: string
  context?: number | undefined
  /** Where it is, as the browser says and as the page's frame says: they differ while it moves. */
  told: string
  at: string
  /** What stands in this page's fields may be of the person's hand. */
  theirs: boolean
  /** The person did something on this page while they had it. */
  touched?: boolean
  /** The pages they did that on: one of them comes back with what they wrote, by whoever's step back. */
  readonly wrote: Set<string>
  /** The page that was asked for by its address, which comes with nothing in it. */
  fresh?: string | undefined
  /** How many pages came in it. */
  came: number
}
/** What an agent hears: what throne says to it, and what stands on a page, kept apart. */
export interface Answer {
  readonly says?: string
  readonly page?: string
}
/** Asked right before each step that touches a page, and before anything of it is told: throws once the turn it was made for is over. */
type Still = () => void
/** For what this object does for itself, whoever has the browser. */
const always: Still = () => {}
interface Held {
  readonly since: number
}
interface Lease {
  readonly agent: string
  readonly last: number
}
type Storage = Record<string, Array<[string, string]>>
interface Kept {
  readonly at: number
  readonly cookies: ReadonlyArray<Record<string, unknown>>
  readonly storage: Storage
}
interface Viewer {
  readonly agent: string
  readonly size: Size
  /** When it was sized last: the last one is whom the page is drawn for. */
  readonly sized: number
}
type Looking = WebSocket & {
  deserializeAttachment(): Viewer | null
  serializeAttachment(value: Viewer | null): void
}

export class Browser extends DurableObject<Env> {
  private socket: WebSocket | undefined
  private opening: Promise<void> | undefined
  /** How often it was ended from outside: one that is still to begin then doesn't. */
  private ends = 0
  private readonly answers = new Map<
    number,
    { session: string | undefined; done: (value: any) => void; fail: (error: Error) => void }
  >()
  private count = 0
  /** The open pages, the one in front last: a sign-in may open a window of its own. */
  private tabs: Tab[] = []
  private size: Size = desk
  /** It changes as the browser changes hands: what was begun before sees and does nothing more. */
  private hand = 0
  /** The person's turn, which is over once they give it back. */
  private persons(): Still {
    const { hand } = this
    return () => {
      if (this.hand !== hand || !this.held) throw new Over()
    }
  }
  private loaded = new Set<() => void>()
  /** What sites keep beside their cookies, until each has been opened. */
  private pending: Storage = {}
  /** One of them is given what it kept just now. */
  private putting: Promise<void> = Promise.resolve()

  // ---- what lasts ---------------------------------------------------------------------------

  private get<T>(name: string): T | undefined {
    return this.ctx.storage.kv.get<T>(name)
  }
  private put(name: string, value: unknown) {
    if (value === undefined) this.ctx.storage.kv.delete(name)
    else this.ctx.storage.kv.put(name, value)
  }
  private get machine(): string {
    return this.ctx.id.name!
  }
  private get guard() {
    const { GUARDS } = this.env
    return GUARDS.get(GUARDS.idFromString(this.machine))
  }
  private get held(): Held | undefined {
    return this.get<Held>("held")
  }
  private get lease(): Lease | undefined {
    return this.get<Lease>("lease")
  }
  private last = 0
  /**
   * Noted at most every fifteen seconds. What an object stores holds back all that it sends until
   * it is safe on disk, so noting each step of a hand would slow each of them.
   */
  private touched() {
    if (Date.now() - this.last < Math.min(15_000, times.idle / 6)) return
    this.last = Date.now()
    this.put("last", this.last)
  }

  // ---- what its pages ask for ----------------------------------------------------------------

  /** The session that watches each page, frame and worker, by its target. */
  private readonly watched = new Map<string, { session: string; ready: Promise<void> }>()
  /** Asked for and not added up yet, and how many more there may be. */
  private unadded = 0
  private left = Infinity
  private perMinute = Infinity
  /** Of this minute alone, and in memory alone: how often each host was asked. */
  private readonly hosts = new Map<string, number>()
  private minute = 0
  private counting: ReturnType<typeof setTimeout> | undefined
  private stopping = false

  /** The hosts of whoever runs the cloud are stopped in the page as they are asked for. */
  private async watch(session: string, type: string) {
    const network = this.send("Network.enable", {}, session)
    // A name may end in a dot, and is the same.
    const names = ownHosts(this.env)
      .flatMap((one) => (one.startsWith("*.") ? [one, one.slice(2)] : [one]))
      .flatMap((one) => [one.replace(/\.$/, ""), `${one.replace(/\.$/, "")}.`])
    const patterns = names.flatMap((name) => [`*://${name}/*`, `*://${name}:*/*`])
    // Dedicated workers share their creator's Fetch interception. Chrome has no Fetch domain on
    // their session. Give every worker its own network block before letting its script run, too.
    const fetch =
      type === "worker"
        ? undefined
        : this.send(
            "Fetch.enable",
            { patterns: patterns.map((urlPattern) => ({ urlPattern })) },
            session,
          )
    // Asked of Chrome for its sockets too, which it doesn't stop (`heard`).
    const urls = patterns.flatMap((one) => [`ws${one.slice(1)}`, `wss${one.slice(1)}`])
    if (type === "worker" || type === "shared_worker" || type === "service_worker")
      urls.push(...patterns)
    const monitoring = Promise.all([
      network,
      this.send("Network.setBlockedURLs", { urls }, session),
    ])
    const children = this.send("Target.setAutoAttach", watches, session)
    // New windows and service workers can pause before a renderer exists. Fetch and Target answer
    // there, but Network answers only once the renderer starts. Queue it before the resume and
    // close on failure. The browser-side Fetch block must already be acknowledged either way.
    if (type === "service_worker" || type === "page") {
      const socket = this.socket
      this.ctx.waitUntil(
        monitoring.catch(() => {
          if (
            this.socket === socket &&
            [...this.watched.values()].some((one) => one.session === session)
          )
            this.stops("Chrome could not protect the network, so your agents' browser was closed.")
        }),
      )
      await Promise.all([fetch, children])
    } else await Promise.all([fetch, children, monitoring])
  }
  /** Whether a page may have this of the cloud's own: nothing but what anybody reads there. */
  private mayAsk(address: string, method: string): boolean {
    const url = URL.parse(address)
    if (!url || !among(url.hostname, ownHosts(this.env))) return true
    return /^(GET|HEAD)$/.test(method) && publicPage(url, this.env.OWN_PUBLIC)
  }
  private sent(address: string) {
    const url = URL.parse(address)
    if (!url || !/^(https?|wss?):$/.test(url.protocol)) return
    this.unadded++
    const minute = Math.floor(Date.now() / 60_000)
    if (minute !== this.minute) {
      this.minute = minute
      this.hosts.clear()
    }
    const host = url.hostname.replace(/\.$/, "")
    const often = (this.hosts.get(host) ?? 0) + 1
    this.hosts.set(host, often)
    if (often > this.perMinute)
      return this.stops(
        `A page asked one site for more than ${this.perMinute.toLocaleString("en-US")} things in a minute, so your agents' browser was closed.`,
      )
    if (this.unadded >= this.left) void this.adds()
    else this.counting ??= setTimeout(() => void this.adds(), times.count)
  }
  /** Adds what was asked for to the day's. */
  private async adds(): Promise<void> {
    clearTimeout(this.counting)
    this.counting = undefined
    const { unadded } = this
    if (unadded === 0) return
    this.unadded = 0
    const { left, minute, why } = await this.guard.browserAsked(unadded)
    this.left = left
    this.perMinute = minute
    if (why !== undefined) this.stops(why)
  }
  private stops(why: string) {
    if (this.stopping || !this.socket) return
    this.stopping = true
    // Nothing more goes out while what is kept of its sign-ins is written down.
    const offline = { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 }
    for (const { session } of this.watched.values())
      this.fire("Network.emulateNetworkConditions", offline, session)
    this.ctx.waitUntil(this.close(true, why).finally(() => (this.stopping = false)))
  }

  // ---- DevTools ------------------------------------------------------------------------------

  private send<T = any>(method: string, params: object = {}, session?: string): Promise<T> {
    const { socket } = this
    if (!socket) return Promise.reject(new Error("the browser is closed"))
    // What is missing would be left out, and mean something else: another page, another world.
    if (Object.values(params).includes(undefined))
      return Promise.reject(new Error(`${method} was asked with something missing`))
    const id = ++this.count
    return new Promise((done, fail) => {
      const late = setTimeout(() => {
        this.answers.delete(id)
        fail(new Silent("the page does not answer"))
      }, answerMs)
      const end = () => {
        clearTimeout(late)
        this.answers.delete(id)
      }
      this.answers.set(id, {
        session,
        done: (value) => (end(), done(value)),
        fail: (error) => (end(), fail(error)),
      })
      socket.send(
        JSON.stringify({ id, method, params, ...(session ? { sessionId: session } : {}) }),
      )
    })
  }
  /** Sent in its turn, and not waited for: Chrome does what it is told in the order it is told. */
  private fire(method: string, params: object, session?: string) {
    void this.send(method, params, session).catch(() => {})
  }
  private async dial(rejoins: boolean): Promise<{ socket: Dialled; id: string; again: boolean }> {
    const run = this.env.BROWSER
    if (!run) throw new Error("there is no browser here")
    const join = async (id: string) => {
      const upgrade = { headers: { upgrade: "websocket" } }
      // The binding's own way; where wrangler runs this on one's own machine there is only the second.
      const got = await run
        .connectSession(id)
        .then(({ webSocket }) => webSocket.fetch("http://browser", upgrade))
        .catch(() => run.fetch(`http://browser/v1/devtools/browser/${id}`, upgrade))
      if (!got.webSocket) throw new Error("the browser did not answer")
      return { socket: got.webSocket, id }
    }
    const kept = this.get<string>("session")
    // The same one again, if this object was only begun anew under it.
    if (kept) {
      const again = await join(kept).catch(() => undefined)
      if (again) return { ...again, again: true }
      this.closed(kept)
    }
    if (rejoins) throw new Error("the browser was closed")
    // So many may begin at a time, for all machines together: it is waited for, as a busy model is.
    const { ends } = this
    const over = Date.now() + times.wait
    for (let pause = times.again; ; pause = Math.min(pause * 2, 15 * times.again)) {
      const made = await run.acquire({ keepAlive: times.held }).catch((error: unknown) => {
        if (Date.now() < over) return undefined
        console.error("no browser was to be had:", String(error))
        throw new Error("There is no browser free just now. Try again in a few minutes.")
      })
      if (this.ends !== ends) {
        if (made) await run.closeSession(made.sessionId).catch(() => {})
        throw new Error("the browser was closed")
      }
      if (!made) {
        // By chance a little longer, or all who wait would come at once again.
        await rest(pause * (1 + Math.random() / 2))
        continue
      }
      const { sessionId } = made
      try {
        return { ...(await join(sessionId)), again: false }
      } catch (error) {
        // Nobody would close it before its time.
        await run.closeSession(sessionId).catch(() => {})
        throw error
      }
    }
  }
  /** `rejoins`: only one that is there already, and no new one. */
  private open(rejoins = false): Promise<void> {
    if (this.socket) return Promise.resolve()
    if (this.opening) return this.opening
    this.opening = (async () => {
      const no = await this.guard.browses()
      if (no) throw new Error(no)
      const { socket, id, again } = await this.dial(rejoins)
      socket.accept()
      this.socket = socket
      this.put("session", id)
      if (!again) this.put("counted", Date.now())
      if (!again) {
        this.put("placed", undefined)
        this.last = 0
        this.touched()
      }
      this.put("why", undefined)
      const gone = () => {
        if (this.socket !== socket) return
        this.closed(id)
        this.tell()
      }
      socket.addEventListener("close", gone)
      socket.addEventListener("error", gone)
      socket.addEventListener("message", ({ data }) => {
        if (this.socket === socket) this.heard(JSON.parse(String(data)))
      })
      await this.ctx.storage.setAlarm(Date.now() + times.look)
      const { left, minute } = await this.guard.browserAsked(0)
      this.left = left
      this.perMinute = minute
      await this.send("Target.setAutoAttach", watches)
      await this.restore(again)
      await this.send("Browser.setDownloadBehavior", { behavior: "deny" })
      await this.send("Target.setDiscoverTargets", { discover: true })
      const { targetInfos } = await this.send("Target.getTargets")
      const pages = targetInfos.filter((one: any) => one.type === "page")
      if (pages.length === 0) await this.join(await this.blank(), { own: true })
      // Of those that were there before this object nobody knows any more who wrote in them.
      for (const { targetId } of pages) await this.join(targetId, { own: true, theirs: again })
    })()
      .catch(async (error: unknown) => {
        // One that is half open is of no use, and costs as much.
        if (this.socket) await this.close()
        throw error
      })
      .finally(() => {
        this.opening = undefined
        this.tell()
      })
    // It takes seconds, in which whoever looks would read that it is closed.
    if (!rejoins) this.tell()
    return this.opening
  }
  private async blank(): Promise<string> {
    return (await this.send("Target.createTarget", { url: "about:blank" })).targetId
  }
  /** Those that are being joined: a new one is told of by the browser and asked for here as well. */
  private readonly joining = new Map<string, Promise<void>>()
  /** A page may still be waiting for its network rules, and another may arrive while it waits.
   * Never fall back to the page behind it when the deadline expires. */
  private async frontReady() {
    const end = Date.now() + 8000
    while (this.joining.size > 0) {
      const left = end - Date.now()
      if (left <= 0) throw new Silent("the new window did not answer")
      await inTime(Promise.all(this.joining.values()), left)
    }
  }
  private join(target: string, how: { own?: true; theirs?: boolean } = {}): Promise<void> {
    const under = this.joining.get(target)
    if (under) return under
    if (this.tabs.some((tab) => tab.target === target)) return Promise.resolve()
    // One more than there may be is not opened, or a page could push away the one that is used.
    if (!how.own && this.tabs.length + this.joining.size >= mostTabs) {
      this.fire("Target.closeTarget", { targetId: target })
      return Promise.resolve()
    }
    const joined = this.joins(target, how.theirs === true).finally(() =>
      this.joining.delete(target),
    )
    this.joining.set(target, joined)
    return joined
  }
  private async joins(target: string, theirs: boolean): Promise<void> {
    const { sessionId } = await this.send("Target.attachToTarget", {
      targetId: target,
      flatten: true,
    })
    await this.watched.get(target)?.ready
    const tab: Tab = {
      target,
      session: sessionId,
      told: "",
      at: "",
      theirs,
      wrote: new Set(),
      came: 0,
    }
    this.tabs.push(tab)
    // Not `Runtime.enable`: with it all that a page writes to its console would come here.
    await this.send("Page.enable", {}, sessionId)
    const { frameTree } = await this.send("Page.getFrameTree", {}, sessionId)
    tab.at ||= frameTree.frame.url
    const { targetInfo } = await this.send("Target.getTargetInfo", { targetId: target })
    tab.told = targetInfo.url
    // Said before it is drawn, which a page may hold up.
    this.moved(tab)
    void this.cast()
    await this.shape()
    this.tell()
  }
  private get tab(): Tab {
    const tab = this.tabs.at(-1)
    if (!tab) throw new Error("no page is open: open one with browser_open")
    return tab
  }
  private heard(message: any) {
    if (message.id !== undefined) {
      const waits = this.answers.get(message.id)
      if (message.error) waits?.fail(new Error(message.error.message))
      else waits?.done(message.result)
      return
    }
    const { method, params, sessionId } = message
    const tab = this.tabs.find((one) => one.session === sessionId)
    if (method === "Target.attachedToTarget") {
      const { targetId, type } = params.targetInfo
      const session = params.sessionId
      // Chrome can attach twice to one target, even while the first attachment is still being set
      // up. Resuming from either session starts the same script. Both wait for the same protection.
      let watch = this.watched.get(targetId)
      if (!watch) {
        if (!params.waitingForDebugger && /^(shared_worker|service_worker|worker)$/.test(type)) {
          this.stops(
            "A worker started without waiting for its network rules, so your agents' browser was closed.",
          )
          return
        }
        watch = { session, ready: this.watch(session, type) }
        this.watched.set(targetId, watch)
        // An opener can be hidden. Either attachment or discovery can announce its window first.
        if (type === "page" && params.waitingForDebugger && !this.opening)
          void this.join(targetId).catch(() => {})
      }
      const current = watch
      this.ctx.waitUntil(
        current.ready
          .then(async () => {
            if (this.stopping || this.watched.get(targetId) !== current) return
            if (params.waitingForDebugger)
              await this.send("Runtime.runIfWaitingForDebugger", {}, session)
          })
          .catch(() => {
            if (this.watched.get(targetId) === current)
              this.stops(
                "Chrome could not protect the network, so your agents' browser was closed.",
              )
          }),
      )
    } else if (method === "Target.detachedFromTarget") {
      for (const [target, watch] of this.watched)
        if (watch.session === params.sessionId) this.watched.delete(target)
    } else if (method === "Network.requestWillBeSent") this.sent(params.request.url)
    else if (method === "Network.webSocketCreated" || method === "Network.webTransportCreated") {
      // Chrome stops no socket before it is asked for: a page that opens one here loses its browser.
      if (!this.mayAsk(params.url, "GET"))
        this.stops(
          "A page opened a socket to Throne's own hosts, so your agents' browser was closed.",
        )
      this.sent(params.url)
    } else if (method === "Fetch.requestPaused") {
      const { requestId, request } = params
      if (this.mayAsk(request.url, request.method))
        this.fire("Fetch.continueRequest", { requestId }, sessionId)
      else this.fire("Fetch.failRequest", { requestId, errorReason: "BlockedByClient" }, sessionId)
    } else if (method === "Page.screencastFrame") this.picture(params, sessionId)
    else if (method === "Target.targetCreated") {
      // A window that a page opened is in front of it, and one that hides who opened it as well.
      const { type, targetId } = params.targetInfo
      if (type === "page") void this.join(targetId).catch(() => {})
    } else if (method === "Target.targetDestroyed") this.lost(params.targetId)
    else if (method === "Target.targetInfoChanged") {
      const { targetId, url } = params.targetInfo
      const its = this.tabs.find((one) => one.target === targetId)
      if (!its || its.told === url) return
      its.told = url
      this.moved(its)
    } else if (method === "Page.frameNavigated" && !params.frame.parentId && tab) {
      tab.at = params.frame.url
      tab.came++
      tab.context = undefined
      const { url, loaderId } = params.frame
      const back = loaderId !== tab.fresh && tab.wrote.has(bare(url))
      tab.fresh = undefined
      tab.theirs = back && !this.held
      tab.touched = back
      this.moved(tab)
      void this.keepHere(tab, params.frame.securityOrigin).catch(() => {})
    } else if (method === "Page.navigatedWithinDocument" && tab) {
      const { url } = params
      // A frame's in it says so as well: only the page's own is where the browser says it is.
      if (url !== tab.told) return
      tab.at = url
      this.moved(tab)
    } else if (method === "Page.loadEventFired") {
      for (const one of this.loaded) one()
      this.loaded.clear()
    } else if (method === "Page.javascriptDialogOpening")
      // A page's own box: a plain notice is closed, a question is answered no.
      this.fire(
        "Page.handleJavaScriptDialog",
        { accept: params.type === "alert" || params.type === "beforeunload" },
        sessionId,
      )
  }
  /**
   * Where the page in front is, which people go by before they sign in: only what the browser and the
   * page's frame both say. A window that a page made shows as `about:blank` or `blob:`, as it is.
   */
  private address(): string {
    const tab = this.tabs.at(-1)
    if (!tab) return this.get<string>("url") ?? ""
    const origin = (url: string) => {
      const at = URL.parse(url)?.origin
      return at === undefined || at === "null" ? url : at
    }
    // Chrome's own page where one could not be had: there is nobody there to be taken for another.
    if (tab.at.startsWith("chrome-error:")) return tab.told.slice(0, 2000)
    return (origin(tab.at) === origin(tab.told) ? tab.at : "").slice(0, 2000)
  }
  private moved(tab: Tab) {
    if (tab !== this.tabs.at(-1)) return
    const now = this.address()
    // Where it opens again once it was closed.
    if (/^https?:/.test(now) && now !== this.get<string>("url")) this.put("url", now)
    this.tellSoon()
  }
  private lost(target: string) {
    const gone = this.tabs.find((one) => one.target === target)
    if (!gone) return
    const front = this.tabs.at(-1) === gone
    this.tabs = this.tabs.filter((one) => one !== gone)
    // A window that closes as it is pressed never answers the press.
    for (const one of this.answers.values())
      if (one.session === gone.session) one.fail(new WindowClosed())
    if (this.casting === gone.session) this.casting = undefined
    if (!front || this.tabs.length === 0) return
    this.moved(this.tab)
    void this.cast()
  }
  /** Calls the hands (hands.ts), in a world of their own beside the page's scripts. */
  private async use<K extends keyof Hands>(
    tab: Tab,
    still: Still,
    name: K,
    ...args: Parameters<Hands[K]>
  ): Promise<ReturnType<Hands[K]>> {
    // Sent as it was here, whatever becomes of the tab meanwhile: without it the page's own scripts
    // would be called in the place of the hands, and be given what these are.
    let context = tab.context
    const go = async () => {
      if (context === undefined) {
        const { frameTree } = await this.send("Page.getFrameTree", {}, tab.session)
        const made = await this.send(
          "Page.createIsolatedWorld",
          { frameId: frameTree.frame.id, worldName: world },
          tab.session,
        )
        context = made.executionContextId as number
        // Given to the page once, then only called.
        const given = await this.send(
          "Runtime.evaluate",
          { expression: `(${hands.toString()})();0`, contextId: context },
          tab.session,
        )
        if (given.exceptionDetails) {
          // Ours and not the page's, whose scripts have no part in that world.
          console.error("the browser's hands do not run:", thrown(given.exceptionDetails))
          throw new Error("the page could not be read")
        }
        tab.context = context
      }
      still()
      if (name === "choose" || name === "focus") this.checkFront(tab)
      const call = `__throneHands.${name}(${args.map((one) => JSON.stringify(one)).join(",")})`
      const said = await this.send(
        "Runtime.evaluate",
        {
          // A world goes by a number, which another page's may have by now. So before a sign-in is in
          // anybody's hands it is asked which site this is, and no page can change what that answers.
          expression:
            name === "keep" ? `location.origin === ${JSON.stringify(args[0])} && ${call}` : call,
          contextId: context,
          returnByValue: true,
          timeout: answerMs - 2000,
        },
        tab.session,
      )
      still()
      if (said.exceptionDetails) throw new Error("the page could not be read")
      return said.result.value
    }
    try {
      return await go()
    } catch (error) {
      // The page went on to another one meanwhile.
      if (!/context|Cannot find|could not be read/i.test(String(error))) throw error
      if (tab.context === context) tab.context = undefined
      context = undefined
      return go()
    }
  }
  /** Waits until the page has come and is still for a moment, eight seconds at most. */
  private async settle(first = 350) {
    let done = () => {}
    const load = new Promise<void>((loaded) => this.loaded.add((done = loaded)))
    try {
      await rest(first)
      await this.frontReady()
      const ready = await this.use(this.tab, always, "ready").catch(() => false)
      if (!ready) await Promise.race([load, rest(8000)])
    } finally {
      this.loaded.delete(done)
    }
    await this.putting
    await rest(250)
  }
  /** Where the page in front is, by the browser's word and not by the page's. */
  private async at(): Promise<URL | null> {
    const { targetInfo } = await this.send("Target.getTargetInfo", { targetId: this.tab.target })
    return URL.parse(targetInfo.url)
  }
  /** Why nobody goes there with this browser, or null. */
  private no(url: URL | null): string | null {
    if (url?.href === "about:blank") return null
    if (!url || !isPublic(url)) return "Only sites on the public web can be opened here."
    return this.mayAsk(url.href, "GET") ? null : "Throne's own pages can't be opened here."
  }
  private async navigate(to: string, still: Still): Promise<string | undefined> {
    const named = /^[a-z][a-z\d+.-]*:(?!\d)/i.test(to)
    const url = URL.parse(named ? to : `https://${to}`)
    const no = this.no(url)
    if (no) return no
    if (this.tabs.length === 0) await this.join(await this.blank(), { own: true })
    // The one that is in front now, whichever comes in front of it meanwhile.
    let { tab } = this
    const go = async () => {
      still()
      const got = await this.send("Page.navigate", { url: url!.href }, tab.session)
      tab.fresh = got.loaderId
      still()
      return got
    }
    // A page that computes without end holds its window: it goes with it, and nobody waits for it.
    const leave = async () => {
      still()
      const target = await this.blank()
      await this.join(target, { own: true })
      still()
      // Its process goes too, or the next page of that site would be put into it and stand still there.
      this.fire("Page.crash", {}, tab.session)
      this.fire("Target.closeTarget", { targetId: tab.target })
      tab = this.tabs.find((one) => one.target === target) ?? tab
    }
    const lives = (ms: number) =>
      inTime(this.send("Runtime.evaluate", { expression: "1" }, tab.session), ms).then(
        () => true,
        () => false,
      )
    if (!(await lives(liveMs))) {
      // What it computes is ended, as nobody stays there; then its own window is of use again.
      this.fire("Runtime.terminateExecution", {}, tab.session)
      if (!(await lives(liveMs / 3))) await leave()
    }
    const goes = () =>
      go().catch(async (error: unknown) => {
        if (!(error instanceof Silent)) throw error
        await leave()
        return go()
      })
    const { came } = tab
    let { errorText } = await goes()
    // Few sites are without TLS, and nobody said that this one is.
    if (!named && /ERR_(SSL|CONNECTION)/.test(errorText ?? "")) {
      url!.protocol = "http:"
      // Chrome's page that says so comes after the answer. Asked to go on before that, the page that was
      // here is asked whether it lets go, and is replaced over the question: nobody would ever answer.
      for (let n = 0; tab.came === came && n < 60; n++) await rest(50)
      ;({ errorText } = await goes())
    }
    return errorText ? `It would not open: ${errorText}` : undefined
  }

  // ---- the agent's side ----------------------------------------------------------------------

  private line: Promise<unknown> = Promise.resolve()
  /**
   * What an agent does, one after another. `still` is asked before each step that touches the page or
   * tells of it: the person may have taken the browser meanwhile.
   */
  private as<A>(agent: string, opens: boolean, work: (still: Still) => Promise<A>) {
    const run = async () => {
      const { lease } = this
      if (lease && lease.agent !== agent) {
        if (this.held) throw new Error("The person has the browser now, beside another agent.")
        if (this.socket && Date.now() - lease.last < times.lease)
          throw new Error(
            "Another agent of theirs is using the browser, and there is one. Try again in a few minutes.",
          )
      }
      if (this.held) {
        this.put("waits", agent)
        throw new Error(taken)
      }
      const lost = !this.socket && this.get<string>("session") === undefined
      if (lost && !opens)
        throw new Error(
          this.get<string>("why") ??
            "The browser is closed, as nobody used it for a while. Open the page again with browser_open.",
        )
      if (lease?.agent !== agent) await this.passes(agent)
      const { hand } = this
      const still = () => {
        if (this.hand === hand && !this.held) return
        if (!this.held)
          throw new Error(
            this.get<string>("why") ??
              "The browser was closed or given back meanwhile. Read it again.",
          )
        this.put("waits", agent)
        throw new Error(taken)
      }
      this.touched()
      await this.open()
      await this.frontReady()
      still()
      const lead = () => this.put("lease", { agent, last: Date.now() } satisfies Lease)
      lead()
      try {
        const answer = await work(still)
        still()
        return answer
      } catch (error) {
        // What went wrong may only have gone so as it was taken.
        still()
        throw error
      } finally {
        if (this.lease?.agent === agent) lead()
      }
    }
    const done = this.line.then(run)
    this.line = done.catch(() => {})
    return done
  }
  /** Another agent has it from now on: nothing that is open is of its doing. */
  private async passes(agent: string, still: Still = always) {
    if (still === always) this.hand++
    this.put("lease", { agent, last: Date.now() } satisfies Lease)
    this.put("url", undefined)
    this.put("waits", undefined)
    if (!this.socket) return this.tell()
    const before = [...this.tabs]
    await this.join(await this.blank(), { own: true })
    still()
    for (const { target } of before) this.fire("Target.closeTarget", { targetId: target })
    await this.resize()
  }
  /** Reads the page in front. Where it is is asked of the browser, and of the page as it is read. */
  private async seen(still: Still): Promise<Answer> {
    await this.frontReady()
    still()
    const { tab } = this
    const no = this.no(await this.at())
    if (no) return { says: no }
    // The count is the guard's; "next" is where one that ran before kept its own.
    const from = Math.max(await this.guard.pageNumber(), this.get<number>("next") ?? 1)
    const { at, text, next } = await this.use(tab, still, "read", tab.theirs, from)
    if (next > from) await this.guard.tookNumbers(next)
    this.checkFront(tab)
    const wrong = this.no(URL.parse(at))
    if (wrong) return { says: wrong }
    const turned = wall(at, text, Boolean(this.env.EXTENSION))
    return { page: text, ...(turned ? { says: turned } : {}) }
  }
  go(agent: string, url: string): Promise<Answer> {
    return this.as(agent, true, async (still) => {
      const no = await this.navigate(url, still)
      if (no) return { says: no }
      await this.settle()
      return this.seen(still)
    })
  }
  read(agent: string): Promise<Answer> {
    return this.as(agent, false, (still) => this.seen(still))
  }
  private checkFront(tab: Tab) {
    if (this.joining.size || this.tabs.at(-1) !== tab)
      throw new Error("Another window opened. Read the page again before continuing.")
  }
  private async looks(tab: Tab, ref: number, still: Still): Promise<What | string> {
    const no = this.no(await this.at())
    if (no) return no
    const what = await this.use(tab, still, "what", ref)
    if (!what) return "That isn't on the page any more. Read it again."
    return this.no(URL.parse(what.at)) ?? what
  }
  press(agent: string, ref: number): Promise<Answer> {
    return this.as(agent, false, async (still) => {
      const { tab } = this
      const what = await this.looks(tab, ref, still)
      if (typeof what === "string") return { says: what }
      if (what.theirs === "file") return this.refuse(agent, "Only the person gives files.")
      const at = { x: what.x, y: what.y, button: "left", clickCount: 1 }
      // At once, so that nobody takes the browser with its button half pressed.
      const steps = [
        ["mouseMoved", { x: what.x, y: what.y }],
        ["mousePressed", at],
        ["mouseReleased", at],
      ] as const
      still()
      this.checkFront(tab)
      await Promise.all(
        steps.map(([type, of]) =>
          this.send("Input.dispatchMouseEvent", { type, ...of }, tab.session).catch((error) => {
            if (!(error instanceof WindowClosed)) throw error
          }),
        ),
      )
      await this.settle()
      return this.seen(still)
    })
  }
  type(agent: string, ref: number, text: string, enter: boolean): Promise<Answer> {
    return this.as(agent, false, async (still) => {
      const { tab } = this
      const what = await this.looks(tab, ref, still)
      if (typeof what === "string") return { says: what }
      if (what.theirs === "secret")
        return this.refuse(agent, "Only the person types passwords, codes and card numbers.")
      if (what.takes === "choice") {
        if (!(await this.use(tab, still, "choose", ref, text)))
          return { says: "The list has no such choice." }
      } else {
        if (!(await this.use(tab, still, "focus", ref)))
          return { says: "Nothing can be typed there." }
        still()
        this.checkFront(tab)
        await this.send("Input.insertText", { text }, tab.session)
        await this.use(tab, still, "know", ref)
      }
      if (enter) {
        still()
        this.checkFront(tab)
        await this.key(tab, "Enter")
      }
      await this.settle(enter ? 350 : 100)
      return this.seen(still)
    })
  }
  /** As a JPEG, in base64. */
  shot(agent: string): Promise<{ picture: string } | { no: string }> {
    return this.as(agent, false, async (still) => {
      const { tab } = this
      const where = async () => this.no(await this.at())
      const before = await where()
      if (before) return { no: before }
      if (tab.theirs)
        return {
          no: "The person did something on this page while they had the browser, so no picture is made of it. browser_read tells what is on it, and the next page can be pictured again.",
        }
      still()
      const { data } = await this.send(
        "Page.captureScreenshot",
        { format: "jpeg", quality: 80 },
        tab.session,
      )
      still()
      const no = await where()
      return no ? { no } : { picture: data as string }
    })
  }
  private refuse(agent: string, why: string): Answer {
    this.put("waits", agent)
    this.tell()
    return { says: `${why} ${theirs}` }
  }

  // ---- taken and given back ------------------------------------------------------------------

  /**
   * The person takes it: at once, outside every queue. Whatever the agent has under way finds its turn
   * over at its next step, and a page that was still to come does not come.
   */
  private take(agent: string): Promise<void> {
    const { lease } = this
    const others = lease !== undefined && lease.agent !== agent
    if (others && (this.held || (this.socket && Date.now() - lease.last < times.lease)))
      throw new Error("Another agent has the browser now. Take it over there.")
    if (this.held) return Promise.resolve()
    const lost = !this.socket && this.get<string>("session") === undefined
    const url = others ? undefined : this.get<string>("url")
    this.hand++
    this.put("held", { since: Date.now() } satisfies Held)
    this.put("did", undefined)
    this.last = 0
    this.touched()
    const front = this.tabs.at(-1)
    if (front) this.fire("Page.stopLoading", {}, front.session)
    for (const tab of this.tabs) this.knows(tab)
    if (!lease) this.put("lease", { agent, last: Date.now() } satisfies Lease)
    if (!others) this.tell()
    const still = this.persons()
    return (async () => {
      try {
        if (others) await this.passes(agent, still)
        await this.open()
        if (lost && url) await this.navigate(url, still)
      } catch (error) {
        if (error instanceof Over) return
        if (!this.socket) this.put("held", undefined)
        throw error
      } finally {
        this.tell()
      }
    })()
  }
  /**
   * What stands in its fields as the person takes it is the agent's or the site's. All that is another
   * as they give it back is of their hand, and the agent hears only that something is there.
   */
  private knows(tab: Tab) {
    if (!tab.theirs) void this.use(tab, always, "know").catch(() => {})
  }
  /** The person did more with it than look. */
  private does() {
    if (this.get<boolean>("did") !== true) this.put("did", true)
  }
  private async back() {
    this.hand++
    this.put("held", undefined)
    // One that came after what they did, as after a sign-in, has nothing of theirs in it.
    for (const tab of this.tabs) tab.theirs ||= tab.touched === true
    const agent = this.lease?.agent
    // One that was refused something waits for it. One that asked them in its own words has ended its
    // turn as well: it goes on once they did something here. Who only looked sets nobody to work.
    const waits =
      this.get<string>("waits") ?? (this.get<boolean>("did") === true ? agent : undefined)
    this.put("waits", undefined)
    if (agent) this.put("lease", { agent, last: Date.now() } satisfies Lease)
    this.last = 0
    this.touched()
    this.tell()
    await this.save().catch(() => {})
    // They took it again meanwhile: it is told once they are done.
    if (this.held) return waits === undefined ? undefined : this.put("waits", waits)
    if (waits !== undefined) await this.guard.browserBack(waits)
  }

  // ---- sign-ins ------------------------------------------------------------------------------

  private readonly sealer = new Sealer(() =>
    Buffer.from(
      hkdfSync(
        "sha256",
        Buffer.from(this.env.SEALING_KEY, "base64"),
        this.machine,
        "throne cloud browser sign-ins",
        32,
      ),
    ),
  )
  private kept(): Kept | undefined {
    const sealed = this.get<string>("kept")
    if (sealed === undefined) return undefined
    try {
      const kept = JSON.parse(this.sealer.open(sealed)) as Kept
      if (Date.now() < kept.at + keptMs) return kept
    } catch {
      // Sealed by another key.
    }
    this.put("kept", undefined)
    return undefined
  }
  /** Writes down the cookies there are, and what the sites on screen keep beside them. */
  private async save(): Promise<void> {
    if (!this.socket) return
    const { cookies } = await this.send("Storage.getCookies")
    const storage: Storage = { ...this.kept()?.storage, ...this.pending }
    await Promise.all(
      this.tabs.map(async (tab) => {
        const got = await inTime(this.use(tab, always, "kept"), endMs).catch(() => undefined)
        if (!got) return
        // Filed under what the page says it is only where the browser says the same.
        const { targetInfo } = await this.send("Target.getTargetInfo", { targetId: tab.target })
        if (URL.parse(targetInfo.url)?.origin !== got.origin) return
        // One whose own were not put there yet has none to write down.
        if (got.origin === "null" || this.pending[got.origin]) return
        if (got.items.length === 0) delete storage[got.origin]
        else storage[got.origin] = got.items
      }),
    )
    // Nothing is kept of who was signed in nowhere, and nobody is told that something is.
    if (cookies.length === 0 && Object.keys(storage).length === 0)
      return this.put("kept", undefined)
    this.put(
      "kept",
      this.sealer.seal(JSON.stringify(fitting({ at: Date.now(), cookies, storage }))),
    )
  }
  private async restore(again: boolean): Promise<void> {
    const kept = this.kept()
    const placed = new Set(this.get<string[]>("placed") ?? [])
    this.pending = Object.fromEntries(
      Object.entries(kept?.storage ?? {}).filter(([origin]) => !placed.has(origin)),
    )
    if (!kept || again) return
    const cookies = kept.cookies.map(({ expires, ...rest }) => ({
      // What Chrome says of one and doesn't take.
      ...Object.fromEntries(
        Object.entries(rest).filter(([name]) => name !== "size" && name !== "session"),
      ),
      // Those that end with the browser have no time of their own.
      ...(typeof expires === "number" && expires > 0 ? { expires } : {}),
    }))
    // One that this Chrome refuses takes no other with it.
    await this.send("Storage.setCookies", { cookies }).catch(async () => {
      for (const one of cookies)
        await this.send("Storage.setCookies", { cookies: [one] }).catch(() => {})
    })
  }
  /** Gives a site what it kept, as it is first opened, and has it begin again with that. */
  private async keepHere(tab: Tab, origin: string) {
    const items = this.pending[origin]
    if (!items) return
    this.putting = (async () => {
      // The page may be another by the time this is there: it takes only what is its own.
      if (!(await this.use(tab, always, "keep", origin, items))) return
      if (!this.pending[origin]) return
      delete this.pending[origin]
      this.put("placed", [...(this.get<string[]>("placed") ?? []), origin])
      const load = new Promise<void>((loaded) => this.loaded.add(loaded))
      await this.send("Page.reload", {}, tab.session)
      await Promise.race([load, rest(8000)])
    })().catch(() => {})
    await this.putting
  }
  /** Nothing of them is left, here or in the browser. */
  /** Whether sign-ins are kept. */
  keeps(): boolean {
    return this.get<string>("kept") !== undefined
  }
  async forgetSignIns(): Promise<void> {
    this.ends++
    await this.opening?.catch(() => {})
    await this.close(false)
    this.put("kept", undefined)
    this.put("url", undefined)
    this.tell()
  }

  // ---- how long it is open -------------------------------------------------------------------

  /** Counts the time since it was counted last, and answers why it may not go on. */
  private async counts(id: string, over: boolean): Promise<string | null> {
    const from = this.get<number>("counted")
    if (from === undefined) return null
    const now = Date.now()
    this.put("counted", over ? undefined : now)
    // It is looked at every minute: what is longer was a time that nobody looked, and not of use.
    return this.guard.browsed(id, Math.min(Math.max(0, now - from), 2 * times.look), over)
  }
  /** It is no more: what was open there is gone. */
  private closed(id: string) {
    this.ctx.waitUntil(this.adds().catch(() => {}))
    this.watched.clear()
    this.socket = undefined
    this.tabs = []
    this.casting = undefined
    this.hand++
    for (const one of this.answers.values()) one.fail(new Error("the browser was closed"))
    if (this.get<string>("session") !== id) return
    this.put("session", undefined)
    this.put("held", undefined)
    this.ctx.waitUntil(this.counts(id, true).catch(() => {}))
  }
  private async close(saves = true, why?: string): Promise<void> {
    const id = this.get<string>("session")
    if (saves) await inTime(this.save(), 2 * endMs).catch(() => {})
    const { socket } = this
    if (socket) this.fire("Browser.close", {})
    if (why !== undefined) this.put("why", why)
    if (id !== undefined) {
      this.closed(id)
      await this.env.BROWSER?.closeSession(id).catch((error: unknown) => {
        console.error("a browser was not closed:", String(error))
        // A network stop and a shutdown can be saving the same session at once. Keep the
        // first failure time and a single retry, or a second one can follow the final alert.
        const left = this.unclosed()
        if (!left.some((one) => one.id === id))
          this.put("left", [...left, { id, since: Date.now() }])
      })
    }
    socket?.close()
    this.tell()
    // What is kept goes by itself once nobody used it for so long.
    const kept = this.kept()
    if (kept) await this.ctx.storage.setAlarm(kept.at + keptMs)
    await this.soonAgain()
  }
  private unclosed(): Array<{ readonly id: string; readonly since: number }> {
    return this.get("left") ?? []
  }
  /** While one would not close, it is looked at again soon. */
  private async soonAgain(): Promise<void> {
    if (this.unclosed().length === 0) return
    const at = Date.now() + times.retry
    const set = await this.ctx.storage.getAlarm()
    if (set === null || set > at) await this.ctx.storage.setAlarm(at)
  }
  /**
   * Asks again to close what would not, and that alone. After ten minutes it is given up on, and the
   * deployment hears it.
   */
  private async closeLeft(): Promise<void> {
    for (const one of this.unclosed()) {
      try {
        await this.env.BROWSER?.closeSession(one.id)
      } catch (error) {
        if (Date.now() - one.since < times.giveUp) continue
        console.error("a browser was given up on:", String(error))
        await this.guard.unclosed()
      }
      this.put(
        "left",
        this.unclosed().filter(({ id }) => id !== one.id),
      )
    }
  }
  override async alarm() {
    await this.closeLeft()
    await this.looksAfter()
    await this.soonAgain()
  }
  private async looksAfter(): Promise<void> {
    const id = this.get<string>("session")
    if (id === undefined) {
      const kept = this.kept()
      if (kept) await this.ctx.storage.setAlarm(kept.at + keptMs)
      return this.tell()
    }
    // First: whatever fails below, it is looked at again.
    await this.ctx.storage.setAlarm(Date.now() + times.look)
    // One left by a restart is found again, or is gone.
    if (!this.socket) await this.open(true).catch(() => {})
    if (!this.socket) return this.tell()
    const { held } = this
    const last = Math.max(this.get<number>("last") ?? 0, held?.since ?? 0)
    if (Date.now() - last > (held ? times.held : times.idle))
      return this.close(true, "It was closed as nobody used it. It opens again when it is used.")
    const no = await this.counts(id, false)
    if (no !== null) return this.close(true, no)
    // Said now and then, so that it isn't closed under somebody who reads.
    this.fire("Browser.getVersion", {})
  }
  /** The machine rests: nobody has it now. */
  async shut(): Promise<void> {
    this.ends++
    await this.endViews()
    // One that is only just being opened as well.
    await this.opening?.catch(() => {})
    await this.close()
  }
  async endViews(): Promise<void> {
    for (const socket of this.ctx.getWebSockets("look")) {
      // What it still sends is nobody's from here on.
      ;(socket as Looking).serializeAttachment(null)
      try {
        socket.close(4401, "signed out")
      } catch {
        // It is closed.
      }
    }
  }
  /** The machine is deleted, and all of this with it. */
  async forget(): Promise<void> {
    this.ends++
    await this.endViews()
    await this.opening?.catch(() => {})
    await this.close(false)
    await this.closeLeft()
    // With all of it gone nobody would ask again: the deletion is.
    if (this.unclosed().length > 0) throw new Error("its browser is not closed yet")
    await this.ctx.storage.deleteAlarm()
    await this.ctx.storage.deleteAll()
  }

  // ---- the person's side ---------------------------------------------------------------------

  private say(viewer: WebSocket, what: object | Uint8Array) {
    try {
      viewer.send(what instanceof Uint8Array ? (what as never) : JSON.stringify(what))
    } catch {
      // It is on its way out.
    }
  }
  /** Who looks, held by the object so that it sleeps under a tab that is only open. */
  private viewers(): Array<Viewer & { readonly socket: WebSocket }> {
    return this.ctx.getWebSockets("look").flatMap((socket) => {
      const viewer = (socket as Looking).deserializeAttachment()
      return viewer ? [{ ...viewer, socket }] : []
    })
  }
  /** Those whose agent has it, who was sized last at the end: the others see nothing of the page. */
  private lookers() {
    const agent = this.lease?.agent
    return this.viewers()
      .filter((one) => one.agent === agent)
      .toSorted((a, b) => a.sized - b.sized)
  }
  private tell() {
    clearTimeout(this.telling)
    this.telling = undefined
    const { held, lease } = this
    for (const { socket, agent } of this.viewers()) {
      const mine = lease?.agent === agent
      this.say(socket, {
        open: mine && this.socket !== undefined,
        opens: mine && this.opening !== undefined,
        url: mine ? this.address() : "",
        held: mine && held !== undefined,
        other: !mine && this.socket !== undefined,
        waits: mine && this.get<string>("waits") === agent,
        kept: this.keeps(),
        why: this.get<string>("why") ?? null,
        w: this.size.w,
        h: this.size.h,
      })
    }
  }
  private telling: ReturnType<typeof setTimeout> | undefined
  /** A page may move as often as it likes, and is told of a few times a second. */
  private tellSoon() {
    this.telling ??= setTimeout(() => this.tell(), 100)
  }
  /** The page as wide as it is looked at: on a phone, as on a phone. */
  private async shape() {
    const { w, h, scale, touch } = this.size
    const front = this.tabs.at(-1)
    // Only the one in front is waited for: one behind it may stand still.
    await Promise.all(
      this.tabs.map(async (tab) => {
        const { session } = tab
        const done = Promise.all([
          this.send(
            "Emulation.setDeviceMetricsOverride",
            { width: w, height: h, deviceScaleFactor: scale, mobile: touch },
            session,
          ),
          this.send("Emulation.setTouchEmulationEnabled", { enabled: touch }, session),
        ])
        if (tab === front) await done
        else done.catch(() => {})
      }),
    )
  }

  // Pictures on their way to who looks, two at most: on a slow line fewer are made, in place of old
  // ones that wait in it.
  private casting: string | undefined
  private away = 0
  private lastPicture = ""
  private readonly owed: Array<{ frame: number; session: string }> = []
  private late: ReturnType<typeof setTimeout> | undefined
  private picture(params: { data: string; sessionId: number }, session: string) {
    const ack = () => this.fire("Page.screencastFrameAck", { sessionId: params.sessionId }, session)
    // Chrome may go on sending a page that stands still: the same picture isn't sent twice.
    if (params.data === this.lastPicture) return void setTimeout(ack, 80)
    this.lastPicture = params.data
    const bytes = new Uint8Array(Buffer.from(params.data, "base64"))
    for (const { socket } of this.lookers()) this.say(socket, bytes)
    this.away++
    this.owed.push({ frame: params.sessionId, session })
    clearTimeout(this.late)
    // Who never says that it has them (it went, or is an older page) holds up nothing for long.
    this.late = setTimeout(() => this.arrived(this.away), 1000)
    this.more()
  }
  private arrived(count: number) {
    this.away = Math.max(0, this.away - count)
    this.more()
  }
  /** Chrome makes the next picture once it hears that the last one was taken. */
  private more() {
    if (this.away > 2) return
    for (const { frame, session } of this.owed.splice(0))
      this.fire("Page.screencastFrameAck", { sessionId: frame }, session)
  }
  private showing: Promise<void> = Promise.resolve()
  private cast(): Promise<void> {
    this.showing = this.showing.then(() => this.show()).catch(() => {})
    return this.showing
  }
  private async show() {
    const front = this.tabs.at(-1)
    if (this.casting) await this.send("Page.stopScreencast", {}, this.casting).catch(() => {})
    this.casting = undefined
    this.owed.length = 0
    this.away = 0
    this.lastPicture = ""
    if (!front || this.lookers().length === 0) return
    this.casting = front.session
    await this.send("Page.bringToFront", {}, front.session)
    await this.send(
      "Page.startScreencast",
      {
        format: "jpeg",
        quality: 70,
        maxWidth: this.size.w * this.size.scale,
        maxHeight: this.size.h * this.size.scale,
      },
      front.session,
    )
  }
  private async resize() {
    const next = this.lookers().at(-1)?.size ?? this.size
    const same = JSON.stringify(next) === JSON.stringify(this.size)
    this.size = next
    if (!this.socket) return
    if (!same) await this.shape()
    await this.cast()
    this.tell()
  }
  private fieldsTimer: ReturnType<typeof setInterval> | undefined
  private lastFields = ""
  /** Which fields there are and where, a few times a second while the person has it. */
  private watchFields() {
    this.fieldsTimer ??= setInterval(() => {
      const tab = this.tabs.at(-1)
      if (!this.held || this.lookers().length === 0) {
        clearInterval(this.fieldsTimer)
        this.fieldsTimer = undefined
        return
      }
      if (!this.socket || !tab || this.looking) return
      this.looking = true
      void this.use(tab, this.persons(), "fields")
        .then(
          (fields) => {
            const text = JSON.stringify(fields)
            if (text === this.lastFields) return
            this.lastFields = text
            for (const { socket } of this.lookers()) this.say(socket, { fields })
          },
          () => {},
        )
        .finally(() => (this.looking = false))
    }, 300)
  }
  private looking = false
  private async key({ session }: Tab, name: string) {
    const keys: Record<string, [string, number, string?]> = {
      Enter: ["Enter", 13, "\r"],
      Tab: ["Tab", 9],
      Backspace: ["Backspace", 8],
      Delete: ["Delete", 46],
      Escape: ["Escape", 27],
      ArrowLeft: ["ArrowLeft", 37],
      ArrowUp: ["ArrowUp", 38],
      ArrowRight: ["ArrowRight", 39],
      ArrowDown: ["ArrowDown", 40],
      Home: ["Home", 36],
      End: ["End", 35],
      PageUp: ["PageUp", 33],
      PageDown: ["PageDown", 34],
    }
    const [bare, shift] = name.startsWith("Shift+") ? [name.slice(6), 8] : [name, 0]
    const found = Object.hasOwn(keys, bare) ? keys[bare] : undefined
    if (!found) return
    const [code, number, text] = found
    const of = { key: bare, code, windowsVirtualKeyCode: number, modifiers: shift }
    await Promise.all([
      this.send(
        "Input.dispatchKeyEvent",
        { type: text ? "keyDown" : "rawKeyDown", ...of, ...(text ? { text } : {}) },
        session,
      ),
      this.send("Input.dispatchKeyEvent", { type: "keyUp", ...of }, session),
    ])
  }
  /** What a hand has moved since Chrome last said that it is done: told as one, so none queue up. */
  private rolling = false
  private rolled: { x: number; y: number; dx: number; dy: number } | undefined
  private roll(wheel: { x: number; y: number; dx: number; dy: number }, session: string) {
    const { rolled } = this
    this.rolled = rolled
      ? { ...wheel, dx: rolled.dx + wheel.dx, dy: rolled.dy + wheel.dy }
      : { ...wheel }
    if (this.rolling) return
    this.rolling = true
    void (async () => {
      while (this.rolled) {
        const { x, y, dx, dy } = this.rolled
        this.rolled = undefined
        await this.send(
          "Input.dispatchMouseEvent",
          { type: "mouseWheel", x, y, deltaX: dx, deltaY: dy },
          session,
        )
      }
    })()
      .catch(() => {})
      .finally(() => (this.rolling = false))
  }
  /** What a hand does on the page, done at once; false for what isn't that. */
  private byHand(said: any): boolean {
    if (!(said.tap || said.drag || said.wheel || typeof said.text === "string" || said.key))
      return false
    if (!this.held || !this.socket || this.tabs.length === 0) return true
    this.touched()
    const { tab } = this
    const { session } = tab
    if (!said.wheel) {
      this.does()
      tab.touched = true
      tab.wrote.add(bare(tab.at))
    }
    if (said.wheel) this.roll(said.wheel, session)
    else if (said.tap) {
      const { x, y } = said.tap
      const at = { x, y, button: "left", clickCount: said.tap.n === 2 ? 2 : 1 }
      this.fire("Input.dispatchMouseEvent", { type: "mouseMoved", x, y }, session)
      this.fire("Input.dispatchMouseEvent", { type: "mousePressed", ...at }, session)
      this.fire("Input.dispatchMouseEvent", { type: "mouseReleased", ...at }, session)
    } else if (said.drag) {
      const { type, x, y } = said.drag
      const types = { down: "mousePressed", move: "mouseMoved", up: "mouseReleased" } as const
      if (Object.hasOwn(types, type))
        this.fire(
          "Input.dispatchMouseEvent",
          {
            type: types[type as keyof typeof types],
            x,
            y,
            button: "left",
            buttons: type === "up" ? 0 : 1,
            clickCount: 1,
          },
          session,
        )
    } else if (typeof said.text === "string")
      this.fire("Input.insertText", { text: said.text.slice(0, 10_000) }, session)
    else void this.key(this.tab, String(said.key)).catch(() => {})
    return true
  }
  private async asked(said: any, agent: string) {
    if (said.forget) return this.forgetSignIns()
    // All else is the person's only while they have it, before the agent that has it.
    if (!this.held || !this.socket || this.lease?.agent !== agent) return
    this.touched()
    const still = this.persons()
    if (typeof said.go === "string" || said.back) this.does()
    if (typeof said.go === "string") {
      const no = await this.navigate(said.go, still)
      if (no) throw new Error(no)
    } else if (said.back) {
      const { tab } = this
      const { currentIndex, entries } = await this.send(
        "Page.getNavigationHistory",
        {},
        tab.session,
      )
      still()
      if (this.tabs.length > 1 && currentIndex === 0)
        await this.send("Target.closeTarget", { targetId: tab.target })
      else if (currentIndex > 0)
        await this.send(
          "Page.navigateToHistoryEntry",
          { entryId: entries[currentIndex - 1].id },
          tab.session,
        )
    }
  }
  private sized(viewer: Looking, looks: Viewer, { w, h, scale, touch }: Size) {
    const within = (n: number, least: number, most: number) =>
      Math.round(Math.min(most, Math.max(least, Number(n) || least)))
    // Last is who sizes it.
    viewer.serializeAttachment({
      ...looks,
      sized: Date.now(),
      size: {
        w: within(w, 320, 1600),
        h: within(h, 320, 1200),
        scale: within(scale, 1, 2),
        touch: touch === true,
      },
    })
    void this.resize().catch(() => {})
  }
  /** What each who looks has asked for that takes its time, one after another. */
  private readonly lines = new WeakMap<WebSocket, { line: Promise<unknown>; busy: number }>()
  webSocketMessage(socket: WebSocket, data: string | ArrayBuffer): void {
    const looks = (socket as Looking).deserializeAttachment()
    // Signed out meanwhile.
    if (!looks || typeof data !== "string") return
    const { agent } = looks
    const said = JSON.parse(data)
    if (said.got) {
      // Of several who look, the one it is sized for sets the pace.
      if (this.lookers().at(-1)?.socket === socket) this.arrived(1)
      return
    }
    const wrong = (error: unknown) => {
      if (error instanceof WindowClosed || error instanceof Over) return
      this.say(socket, { trouble: error instanceof Error ? error.message : "it did not work" })
    }
    if (said.size) return this.sized(socket as Looking, looks, said.size as Size)
    // Neither of these waits for a page.
    if (said.take || said.done) {
      try {
        if (said.done && !(this.held && this.lease?.agent === agent)) return
        const work = said.take ? this.take(agent) : this.back()
        if (said.take) this.watchFields()
        void work.catch(wrong)
      } catch (error) {
        wrong(error)
      }
      return
    }
    const mine = () => this.lease?.agent === agent
    const its = this.lines.get(socket) ?? { line: Promise.resolve(), busy: 0 }
    this.lines.set(socket, its)
    // The first after something larger waits for it; else a hand is never behind.
    if (!its.busy && mine() && this.byHand(said)) return
    its.busy++
    its.line = its.line
      .then(() => (mine() && this.byHand(said) ? undefined : this.asked(said, agent)))
      .catch(wrong)
      .finally(() => its.busy--)
  }
  webSocketClose(socket: WebSocket): void {
    ;(socket as Looking).serializeAttachment(null)
    if (this.socket) void this.resize().catch(() => {})
  }
  webSocketError(socket: WebSocket): void {
    this.webSocketClose(socket)
  }
  /** Somebody looks. The door (worker.ts) has made sure that it is the person, at throne's own page. */
  override fetch(request: Request): Response {
    const agent = new URL(request.url).searchParams.get("agent") ?? ""
    const { 0: client, 1: server } = new WebSocketPair()
    this.ctx.acceptWebSocket(server, ["look"])
    ;(server as unknown as Looking).serializeAttachment({ size: desk, agent, sized: 0 })
    this.lastFields = ""
    if (this.held) this.watchFields()
    // One left by a restart is found again for whoever looks.
    if (!this.socket && this.get<string>("session") !== undefined)
      void this.open()
        .then(() => this.cast())
        .catch(() => {})
    this.tell()
    return new Response(null, { status: 101, webSocket: client })
  }
}
/** As much of it as is kept: first of each host, its smallest first, and then of the hosts that keep least. */
export function fitting({ at, cookies, storage }: Kept): Kept {
  const size = (of: unknown) => Buffer.byteLength(JSON.stringify(of))
  const sites = new Map<
    string,
    { bytes: number; cookies: Kept["cookies"][number][]; storage: Storage }
  >()
  const add = (
    host: string,
    bytes: number,
    put: (its: { cookies: Kept["cookies"][number][]; storage: Storage }) => void,
  ) => {
    const site = host.replace(/^\./, "")
    const its = sites.get(site) ?? { bytes: 0, cookies: [], storage: {} }
    sites.set(site, its)
    if (its.bytes + bytes > mostOfSite) return
    its.bytes += bytes
    put(its)
  }
  for (const one of cookies.toSorted((a, b) => size(a) - size(b)))
    add(String(one.domain), size(one), (its) => its.cookies.push(one))
  // A sign-in is short beside what else a site may keep.
  for (const [origin, items] of Object.entries(storage))
    for (const one of items.toSorted((a, b) => size(a) - size(b)))
      add(URL.parse(origin)?.hostname ?? "", size(one) + origin.length, (its) => {
        ;(its.storage[origin] ??= []).push(one)
      })
  const out: { cookies: Kept["cookies"][number][]; storage: Storage } = { cookies: [], storage: {} }
  let left = mostKept
  for (const one of [...sites.values()].toSorted((a, b) => a.bytes - b.bytes)) {
    if (one.bytes > left) break
    left -= one.bytes
    out.cookies.push(...one.cookies)
    Object.assign(out.storage, one.storage)
  }
  return { at, ...out }
}
const thrown = (of: { text?: string; exception?: { description?: string } }) =>
  (of.exception?.description ?? of.text ?? "nothing said").slice(0, 300)
/** Its address without the place on it. */
const bare = (url: string) => url.replace(/#.*/s, "")
class WindowClosed extends Error {}
/** Nothing came from a page in all the time it has. */
class Silent extends Error {}
/** The person gave the browser back while something of theirs was under way. */
class Over extends Error {}
const rest = (ms: number) => new Promise<void>((done) => setTimeout(done, ms))
