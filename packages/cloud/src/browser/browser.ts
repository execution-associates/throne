// The browser of a machine's agents: Chrome at Cloudflare (Browser Run), driven through DevTools, one
// for each machine and one agent's at a time. The person watches it in a tab beside the agent, and
// takes it over with one press: then the agent neither touches nor sees it until it is given back.
//
// A page's words may mislead the agent that reads them, and what it does here it does with whatever
// sign-ins the person has made. So it types no password, code or card number, gives no file, reaches
// public sites alone and never throne's own; what it does is on the person's screen as it does it. What the
// person types goes to the page alone: it is not kept, logged or shown to a model.
//
// It is an object of its own beside the guard, as pictures of the page pass here many times a second.
// Its sign-ins are sealed as it closes, by a key made for this machine that the machine itself has not.
import { DurableObject } from "cloudflare:workers"
import { hkdfSync } from "node:crypto"
import { Sealer } from "../../../server/src/sealer.ts"
import type { Env } from "../guard.ts"
import { isPublic } from "../public.ts"
import { type Hands, hands, type What } from "./hands.ts"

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
}
/** How long DevTools may take to answer: a page that computes without end answers nothing. */
const answerMs = 15_000
const world = "throne"
const mostTabs = 10
const keptDays = 30
/** What is kept of sign-ins at most, as text. */
const mostKept = 1_000_000

const taken =
  "The person has the browser now, and you neither see nor touch it until they give it back. You get a message then: do something else, or say that you wait and end your turn."
const theirs =
  "Say what is needed, ask them to press Take over in the browser's tab beside you, to do it there and to give the browser back, and end your turn: you get a message then."

type Dialled = WebSocket & { accept(): void }
interface Tab {
  readonly target: string
  readonly session: string
  context?: number | undefined
}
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
  size: Size
  readonly agent: string
}

export class Browser extends DurableObject<Env> {
  private socket: WebSocket | undefined
  private opening: Promise<void> | undefined
  private readonly answers = new Map<
    number,
    { session: string | undefined; done: (value: any) => void; fail: (error: Error) => void }
  >()
  private count = 0
  /** The open pages, the one in front last: a sign-in may open a window of its own. */
  private tabs: Tab[] = []
  private readonly viewers = new Map<WebSocket, Viewer>()
  private size: Size = desk
  /** It changes as the browser changes hands: what was begun before sees and does nothing more. */
  private hand = 0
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

  // ---- DevTools ------------------------------------------------------------------------------

  private send<T = any>(method: string, params: object = {}, session?: string): Promise<T> {
    const { socket } = this
    if (!socket) return Promise.reject(new Error("the browser is closed"))
    const id = ++this.count
    return new Promise((done, fail) => {
      const late = setTimeout(() => {
        this.answers.delete(id)
        fail(new Error("the page does not answer"))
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
  private async dial(): Promise<{ socket: Dialled; id: string; again: boolean }> {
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
    for (let tries = 0; ; tries++) {
      const made = await run.acquire({ keepAlive: times.held }).catch((error: unknown) => {
        // So many may begin in a second, for all machines together.
        if (tries < 3) return undefined
        console.error("no browser was to be had:", String(error))
        throw new Error("There is no browser free just now. Try again in a minute.")
      })
      if (!made) {
        await rest(1000 * 2 ** tries * (1 + Math.random()))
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
  private open(): Promise<void> {
    if (this.socket) return Promise.resolve()
    this.opening ??= (async () => {
      const no = await this.guard.browses()
      if (no) throw new Error(no)
      const { socket, id, again } = await this.dial()
      socket.accept()
      this.socket = socket
      this.put("session", id)
      if (!again) this.put("counted", Date.now())
      this.last = 0
      this.touched()
      this.put("why", undefined)
      const gone = () => {
        if (this.socket !== socket) return
        this.closed(id)
        this.tell()
      }
      socket.addEventListener("close", gone)
      socket.addEventListener("error", gone)
      socket.addEventListener("message", ({ data }) => this.heard(JSON.parse(String(data))))
      await this.ctx.storage.setAlarm(Date.now() + times.look)
      if (!again) await this.restore()
      await this.send("Browser.setDownloadBehavior", { behavior: "deny" })
      await this.send("Target.setDiscoverTargets", { discover: true })
      const { targetInfos } = await this.send("Target.getTargets")
      const page = targetInfos.find((one: any) => one.type === "page")
      await this.join(page?.targetId ?? (await this.blank()))
    })()
      .catch(async (error: unknown) => {
        // One that is half open is of no use, and costs as much.
        if (this.socket) await this.close()
        throw error
      })
      .finally(() => (this.opening = undefined))
    return this.opening
  }
  private async blank(): Promise<string> {
    return (await this.send("Target.createTarget", { url: "about:blank" })).targetId
  }
  private async join(target: string) {
    if (this.tabs.some((tab) => tab.target === target)) return
    const { sessionId } = await this.send("Target.attachToTarget", {
      targetId: target,
      flatten: true,
    })
    if (this.tabs.some((tab) => tab.target === target)) return
    this.tabs.push({ target, session: sessionId })
    if (this.tabs.length > mostTabs)
      this.fire("Target.closeTarget", { targetId: this.tabs[0]!.target })
    await this.send("Page.enable", {}, sessionId)
    await this.send("Runtime.enable", {}, sessionId)
    await this.shape()
    await this.cast()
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
    if (method === "Page.screencastFrame") this.picture(params, sessionId)
    else if (method === "Target.targetCreated") {
      // A window that a page opened is in front of it.
      const { type, openerId, targetId } = params.targetInfo
      if (type === "page" && openerId)
        void this.join(targetId).then(
          () => this.tell(),
          () => {},
        )
    } else if (method === "Target.targetDestroyed") this.lost(params.targetId)
    else if (method === "Target.targetInfoChanged") {
      const { targetId, url } = params.targetInfo
      if (targetId !== this.tabs.at(-1)?.target) return
      if (/^https?:/.test(url)) this.put("url", url)
      this.tell()
    } else if (method === "Page.frameNavigated" && !params.frame.parentId && tab)
      void this.keepHere(tab, params.frame.securityOrigin).catch(() => {})
    else if (method === "Page.loadEventFired") {
      for (const one of this.loaded) one()
      this.loaded.clear()
    } else if (method === "Runtime.executionContextsCleared" && tab) tab.context = undefined
    else if (method === "Page.javascriptDialogOpening")
      // A page's own box: a plain notice is closed, a question is answered no.
      this.fire(
        "Page.handleJavaScriptDialog",
        { accept: params.type === "alert" || params.type === "beforeunload" },
        sessionId,
      )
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
    void (async () => {
      const { targetInfo } = await this.send("Target.getTargetInfo", { targetId: this.tab.target })
      this.put("url", targetInfo.url)
      await this.cast()
      this.tell()
    })().catch(() => {})
  }
  /** Calls the hands (hands.ts), in a world of their own beside the page's scripts. */
  private async use<K extends keyof Hands>(
    tab: Tab,
    name: K,
    ...args: Parameters<Hands[K]>
  ): Promise<ReturnType<Hands[K]>> {
    const go = async () => {
      if (tab.context === undefined) {
        const { frameTree } = await this.send("Page.getFrameTree", {}, tab.session)
        const made = await this.send(
          "Page.createIsolatedWorld",
          { frameId: frameTree.frame.id, worldName: world },
          tab.session,
        )
        tab.context = made.executionContextId as number
        // Given to the page once, then only called.
        await this.send(
          "Runtime.evaluate",
          { expression: `(${hands.toString()})();0`, contextId: tab.context },
          tab.session,
        )
      }
      const said = await this.send(
        "Runtime.evaluate",
        {
          expression: `__throneHands.${name}(${args.map((one) => JSON.stringify(one)).join(",")})`,
          contextId: tab.context,
          returnByValue: true,
          timeout: answerMs - 2000,
        },
        tab.session,
      )
      if (said.exceptionDetails) throw new Error("the page could not be read")
      return said.result.value
    }
    try {
      return await go()
    } catch (error) {
      // The page went on to another one meanwhile.
      if (!/context|Cannot find|could not be read/i.test(String(error))) throw error
      tab.context = undefined
      return go()
    }
  }
  /** Waits until the page has come and is still for a moment, eight seconds at most. */
  private async settle(first = 350) {
    let done = () => {}
    const load = new Promise<void>((loaded) => this.loaded.add((done = loaded)))
    try {
      await rest(first)
      const { result } = await this.send(
        "Runtime.evaluate",
        { expression: "document.readyState", returnByValue: true },
        this.tab.session,
      ).catch(() => ({ result: { value: "loading" } }))
      if (result.value !== "complete") await Promise.race([load, rest(8000)])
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
    const own = [this.env.SITE, this.env.PAGES ?? this.env.SITE].map((one) => new URL(one).host)
    return own.includes(url.host) ? "Throne's own pages can't be opened here." : null
  }
  private async navigate(to: string): Promise<string | undefined> {
    const named = /^[a-z][a-z\d+.-]*:(?!\d)/i.test(to)
    const url = URL.parse(named ? to : `https://${to}`)
    const no = this.no(url)
    if (no) return no
    const go = () => this.send("Page.navigate", { url: url!.href }, this.tab.session)
    let { errorText } = await go().catch(async (error: unknown) => {
      if (!/does not answer/.test(String(error))) throw error
      // A page that computes without end holds its window: it goes with it.
      const { target } = this.tab
      const next = await this.blank()
      await this.join(next)
      this.fire("Target.closeTarget", { targetId: target })
      return go()
    })
    // Few sites are without TLS, and nobody said that this one is.
    if (!named && /ERR_(SSL|CONNECTION)/.test(errorText ?? "")) {
      url!.protocol = "http:"
      ;({ errorText } = await go())
    }
    if (errorText) return `It would not open: ${errorText}`
    this.put("url", url!.href)
    return undefined
  }

  // ---- the agent's side ----------------------------------------------------------------------

  private line: Promise<unknown> = Promise.resolve()
  /**
   * What an agent does, one after another. `still` is asked before each step that touches the page or
   * tells of it: the person may have taken the browser meanwhile.
   */
  private as<A>(agent: string, opens: boolean, work: (still: () => void) => Promise<A>) {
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
          "The browser is closed, as nobody used it for a while. Open the page again with browser_open.",
        )
      if (lease?.agent !== agent) await this.passes(agent)
      const { hand } = this
      const still = () => {
        if (this.hand === hand && !this.held) return
        if (!this.held)
          throw new Error("The browser was closed or given back meanwhile. Read it again.")
        this.put("waits", agent)
        throw new Error(taken)
      }
      this.touched()
      await this.open()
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
  private async passes(agent: string) {
    this.hand++
    this.put("lease", { agent, last: Date.now() } satisfies Lease)
    this.put("url", undefined)
    this.put("waits", undefined)
    if (!this.socket) return this.tell()
    const before = this.tabs
    await this.join(await this.blank())
    for (const { target } of before) this.fire("Target.closeTarget", { targetId: target })
    await this.resize()
  }
  private async seen(still: () => void): Promise<string> {
    const no = this.no(await this.at())
    if (no) return no
    const text = await this.use(this.tab, "read")
    still()
    return text
  }
  go(agent: string, url: string): Promise<string> {
    return this.as(agent, true, async (still) => {
      const no = await this.navigate(url)
      if (no) return no
      await this.settle()
      return this.seen(still)
    })
  }
  read(agent: string): Promise<string> {
    return this.as(agent, false, (still) => this.seen(still))
  }
  private async looks(ref: number): Promise<What | string> {
    const no = this.no(await this.at())
    if (no) return no
    return (
      (await this.use(this.tab, "what", ref)) ?? "That isn't on the page any more. Read it again."
    )
  }
  press(agent: string, ref: number): Promise<string> {
    return this.as(agent, false, async (still) => {
      const what = await this.looks(ref)
      if (typeof what === "string") return what
      if (what.theirs === "file") return this.refuse(agent, "Only the person gives files.")
      still()
      const { session } = this.tab
      const at = { x: what.x, y: what.y, button: "left", clickCount: 1 }
      // At once, so that nobody takes the browser with its button half pressed.
      const steps = [
        ["mouseMoved", { x: what.x, y: what.y }],
        ["mousePressed", at],
        ["mouseReleased", at],
      ] as const
      await Promise.all(
        steps.map(([type, of]) =>
          this.send("Input.dispatchMouseEvent", { type, ...of }, session).catch((error) => {
            if (!(error instanceof WindowClosed)) throw error
          }),
        ),
      )
      await this.settle()
      return this.seen(still)
    })
  }
  type(agent: string, ref: number, text: string, enter: boolean): Promise<string> {
    return this.as(agent, false, async (still) => {
      const what = await this.looks(ref)
      if (typeof what === "string") return what
      if (what.theirs === "secret")
        return this.refuse(agent, "Only the person types passwords, codes and card numbers.")
      still()
      if (what.takes === "choice") {
        if (!(await this.use(this.tab, "choose", ref, text))) return "The list has no such choice."
      } else {
        if (!(await this.use(this.tab, "focus", ref))) return "Nothing can be typed there."
        still()
        await this.send("Input.insertText", { text }, this.tab.session)
      }
      if (enter) {
        still()
        await this.key("Enter")
      }
      await this.settle(enter ? 350 : 100)
      return this.seen(still)
    })
  }
  /** As a JPEG, in base64. */
  shot(agent: string): Promise<{ picture: string } | { no: string }> {
    return this.as(agent, false, async (still) => {
      const no = this.no(await this.at())
      if (no) return { no }
      const { data } = await this.send(
        "Page.captureScreenshot",
        { format: "jpeg", quality: 80 },
        this.tab.session,
      )
      still()
      return { picture: data as string }
    })
  }
  private refuse(agent: string, why: string): string {
    this.put("waits", agent)
    return `${why} ${theirs}`
  }

  // ---- taken and given back ------------------------------------------------------------------

  private async take(agent: string) {
    const { lease } = this
    if (lease && lease.agent !== agent) {
      if (this.held || (this.socket && Date.now() - lease.last < times.lease))
        throw new Error("Another agent has the browser now. Take it over there.")
      await this.passes(agent)
    }
    const url = this.get<string>("url")
    const lost = !this.socket && this.get<string>("session") === undefined
    // First, so that nothing the agent began goes on meanwhile.
    this.hand++
    this.put("held", { since: Date.now() } satisfies Held)
    if (!lease) this.put("lease", { agent, last: Date.now() } satisfies Lease)
    this.last = 0
    this.touched()
    this.tell()
    try {
      await this.open()
      if (lost && url) await this.navigate(url)
    } catch (error) {
      this.put("held", undefined)
      throw error
    }
    this.tell()
  }
  private async back() {
    this.hand++
    this.put("held", undefined)
    const agent = this.lease?.agent
    const waits = this.get<string>("waits")
    this.put("waits", undefined)
    if (agent) this.put("lease", { agent, last: Date.now() } satisfies Lease)
    this.last = 0
    this.touched()
    this.tell()
    await this.save().catch(() => {})
    // Only one that waits for it is told: another would begin to work again unasked.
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
      if (Date.now() - kept.at < keptDays * 86_400_000) return kept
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
    for (const tab of this.tabs) {
      const { targetInfo } = await this.send("Target.getTargetInfo", { targetId: tab.target })
      const origin = URL.parse(targetInfo.url)?.origin
      // One whose own were not put there yet has none to write down.
      if (!origin || origin === "null" || this.pending[origin]) continue
      const items = await this.use(tab, "kept").catch(() => undefined)
      if (items?.length === 0) delete storage[origin]
      else if (items) storage[origin] = items
    }
    let kept: Kept = { at: Date.now(), cookies, storage }
    if (JSON.stringify(kept).length > mostKept) kept = { ...kept, storage: {} }
    if (JSON.stringify(kept).length > mostKept) return
    this.put("kept", this.sealer.seal(JSON.stringify(kept)))
  }
  private async restore(): Promise<void> {
    const kept = this.kept()
    this.pending = { ...kept?.storage }
    if (!kept) return
    const cookies = kept.cookies.map(({ size: _, session: __, expires, ...rest }) => ({
      ...rest,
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
    delete this.pending[origin]
    this.putting = (async () => {
      await this.use(tab, "keep", items)
      const load = new Promise<void>((loaded) => this.loaded.add(loaded))
      await this.send("Page.reload", {}, tab.session)
      await Promise.race([load, rest(8000)])
    })().catch(() => {})
    await this.putting
  }
  /** Nothing of them is left, here or in the browser. */
  async forgetSignIns(): Promise<void> {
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
    return this.guard.browsed(id, Math.max(0, now - from), over)
  }
  /** It is no more: what was open there is gone. */
  private closed(id: string) {
    this.socket = undefined
    this.tabs = []
    this.casting = undefined
    this.hand++
    for (const one of [...this.answers.values()]) one.fail(new Error("the browser was closed"))
    if (this.get<string>("session") !== id) return
    this.put("session", undefined)
    this.put("held", undefined)
    this.ctx.waitUntil(this.counts(id, true).catch(() => {}))
  }
  private async close(saves = true, why?: string): Promise<void> {
    const id = this.get<string>("session")
    if (saves) await this.save().catch(() => {})
    const { socket } = this
    if (socket) await this.send("Browser.close").catch(() => {})
    if (why !== undefined) this.put("why", why)
    if (id !== undefined) {
      this.closed(id)
      await this.env.BROWSER?.closeSession(id).catch(() => {})
    }
    socket?.close()
    this.tell()
  }
  override async alarm() {
    const id = this.get<string>("session")
    if (id === undefined) return
    // One left by a restart is found again, or is gone.
    if (!this.socket) await this.open().catch(() => {})
    if (!this.socket) return
    const { held } = this
    const last = Math.max(this.get<number>("last") ?? 0, held?.since ?? 0)
    if (Date.now() - last > (held ? times.held : times.idle))
      return this.close(true, "It was closed as nobody used it. It opens again when it is used.")
    const no = await this.counts(id, false)
    if (no !== null) return this.close(true, no)
    // Said now and then, so that it isn't closed under somebody who reads.
    this.fire("Browser.getVersion", {})
    await this.ctx.storage.setAlarm(Date.now() + times.look)
  }
  /** The machine rests, or its person signed out everywhere: nobody has it now. */
  async shut(): Promise<void> {
    this.endViews()
    // One that is only just being opened as well.
    await this.opening?.catch(() => {})
    await this.close()
  }
  endViews(): void {
    for (const one of this.viewers.keys()) one.close(4401, "signed out")
    this.viewers.clear()
  }
  /** The machine is deleted, and all of this with it. */
  async forget(): Promise<void> {
    this.endViews()
    await this.opening?.catch(() => {})
    await this.close(false)
    await this.ctx.storage.deleteAlarm()
    await this.ctx.storage.deleteAll()
  }

  // ---- the person's side ---------------------------------------------------------------------

  private say(viewer: WebSocket, what: object | Uint8Array) {
    try {
      viewer.send(what instanceof Uint8Array ? (what as never) : JSON.stringify(what))
    } catch {
      this.viewers.delete(viewer)
    }
  }
  /** Those whose agent has it: the others see that it is another's, and nothing of the page. */
  private get lookers(): WebSocket[] {
    const agent = this.lease?.agent
    return [...this.viewers].filter(([, one]) => one.agent === agent).map(([socket]) => socket)
  }
  private tell() {
    const { held, lease } = this
    for (const [viewer, { agent }] of this.viewers) {
      const mine = lease?.agent === agent
      this.say(viewer, {
        open: mine && this.socket !== undefined,
        url: mine ? (this.get<string>("url") ?? "") : "",
        held: mine && held !== undefined,
        other: !mine && this.socket !== undefined,
        kept: this.get<string>("kept") !== undefined,
        why: this.get<string>("why") ?? null,
        w: this.size.w,
        h: this.size.h,
      })
    }
  }
  /** The page as wide as it is looked at: on a phone, as on a phone. */
  private async shape() {
    const { w, h, scale, touch } = this.size
    for (const { session } of this.tabs) {
      await this.send(
        "Emulation.setDeviceMetricsOverride",
        { width: w, height: h, deviceScaleFactor: scale, mobile: touch },
        session,
      )
      await this.send("Emulation.setTouchEmulationEnabled", { enabled: touch }, session)
    }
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
    for (const viewer of this.lookers) this.say(viewer, bytes)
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
    if (!front || this.lookers.length === 0) return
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
    const last = this.lookers.at(-1)
    const next = (last && this.viewers.get(last)?.size) ?? this.size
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
      if (this.viewers.size === 0) {
        clearInterval(this.fieldsTimer)
        this.fieldsTimer = undefined
        return
      }
      const tab = this.tabs.at(-1)
      if (!this.held || !this.socket || !tab) return
      void this.use(tab, "fields").then(
        (fields) => {
          const text = JSON.stringify(fields)
          if (text === this.lastFields || !this.held) return
          this.lastFields = text
          for (const viewer of this.lookers) this.say(viewer, { fields })
        },
        () => {},
      )
    }, 300)
  }
  private async key(name: string) {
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
    const { session } = this.tab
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
    const { session } = this.tab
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
    else void this.key(String(said.key)).catch(() => {})
    return true
  }
  private async asked(said: any, viewer: WebSocket) {
    const looks = this.viewers.get(viewer)
    if (!looks) return
    if (said.size) {
      const { w, h, scale, touch } = said.size as Size
      const within = (n: number, least: number, most: number) =>
        Math.round(Math.min(most, Math.max(least, Number(n) || least)))
      // Last is who sizes it.
      this.viewers.delete(viewer)
      this.viewers.set(viewer, {
        ...looks,
        size: {
          w: within(w, 320, 1600),
          h: within(h, 320, 1200),
          scale: within(scale, 1, 2),
          touch: touch === true,
        },
      })
      return this.resize()
    }
    if (said.take) return this.take(looks.agent)
    if (said.forget) return this.forgetSignIns()
    // All else is the person's only while they have it, before the agent that has it.
    if (!this.held || !this.socket || this.lease?.agent !== looks.agent) return
    this.touched()
    const { session } = this.tab
    if (said.done) await this.back()
    else if (typeof said.go === "string") {
      const no = await this.navigate(said.go)
      if (no) throw new Error(no)
    } else if (said.back) {
      const { currentIndex, entries } = await this.send("Page.getNavigationHistory", {}, session)
      if (this.tabs.length > 1 && currentIndex === 0)
        await this.send("Target.closeTarget", { targetId: this.tab.target })
      else if (currentIndex > 0)
        await this.send(
          "Page.navigateToHistoryEntry",
          { entryId: entries[currentIndex - 1].id },
          session,
        )
    }
  }
  /** Somebody looks. The door (worker.ts) has made sure that it is the person, at throne's own page. */
  override fetch(request: Request): Response {
    const agent = new URL(request.url).searchParams.get("agent") ?? ""
    const { 0: client, 1: server } = new WebSocketPair()
    server.accept()
    this.viewers.set(server, { size: desk, agent })
    this.watchFields()
    // One after another, as they were done.
    let line: Promise<unknown> = Promise.resolve()
    let busy = 0
    server.addEventListener("message", ({ data }) => {
      const said = JSON.parse(String(data))
      if (said.got) {
        // Of several who look, the one it is sized for sets the pace.
        if (this.lookers.at(-1) === server) this.arrived(1)
        return
      }
      const mine = () => this.lease?.agent === agent
      // The first after something larger waits for it; else a hand is never behind.
      if (!busy && mine() && this.byHand(said)) return
      busy++
      line = line
        .then(() => (mine() && this.byHand(said) ? undefined : this.asked(said, server)))
        .catch((error: unknown) => {
          if (error instanceof WindowClosed) return
          this.say(server, { trouble: error instanceof Error ? error.message : "it did not work" })
        })
        .finally(() => busy--)
    })
    const gone = () => {
      this.viewers.delete(server)
      void this.resize().catch(() => {})
    }
    server.addEventListener("close", gone)
    server.addEventListener("error", gone)
    this.lastFields = ""
    // One left by a restart is found again for whoever looks.
    if (!this.socket && this.get<string>("session") !== undefined)
      line = this.open()
        .then(() => this.cast())
        .catch(() => {})
    this.tell()
    return new Response(null, { status: 101, webSocket: client })
  }
}
class WindowClosed extends Error {}
const rest = (ms: number) => new Promise<void>((done) => setTimeout(done, ms))
