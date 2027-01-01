// The guard of one account's cloud machine. Cloudflare may run many objects of a class in one
// isolate, where they share what modules keep in memory, and throne's modules are written for one
// person. So the machine is not an object of this Worker's: the guard loads throne's program into an
// isolate for this account alone, with a database of its own beside the guard's.
//
// It holds the machine's alarm too: an object inside another (a facet) can set none.
import { DurableObject } from "cloudflare:workers"
import { createHash } from "node:crypto"
import { askerOf, sealingKey } from "./address.ts"
import { Ledger } from "./agents/ledger.ts"
import { netOf } from "./shell/relay.ts"
import type { Browser } from "./browser/browser.ts"
import { Hours } from "./browser/hours.ts"
import { OwnLink, tag as ownTag } from "./browser/own.ts"
import type { Shares } from "./share/line.ts"
import { askModel, type ModelCall, type ModelEnv } from "./agents/model.ts"
import {
  type BoxTerms,
  Limits,
  type LimitsEnv,
  mostOf,
  type Refusal,
  type Seen,
  seen,
} from "./limits.ts"
import { endLive, joinLive, type Live, tellLive } from "./agents/pages.ts"
import { type Offer, ShellLink } from "./shell/link.ts"
import { type Box, boxOf } from "./box/box.ts"
import { runtime } from "./settings.ts"
import program from "./throne.txt"

export interface Env extends ModelEnv, LimitsEnv {
  readonly GUARDS: DurableObjectNamespace<Guard>
  readonly LOADER: WorkerLoader
  /** The containers that jobs' programs run in (box/box.ts). None: jobs run no programs. */
  readonly BOXES?: DurableObjectNamespace<Box>
  /** What each machine's own sealing key is made from: 32 bytes or more, in base64. */
  readonly SEALING_KEY: string
  /** The origin of the site that its machines are reached at. */
  readonly SITE: string
  /** The origin that pages' frames are loaded from, if the site gives them one; it serves nothing else. */
  readonly PAGES?: string
  /**
   * The other hosts of whoever runs this, with commas between, `*.` before a name for all under it. No
   * script reaches them, nor the shell; of SITE and PAGES a script reaches webhooks and its own pages.
   */
  readonly OWN_HOSTS?: string
  /** Which pages of those anybody reads, each a host and a path, with `*` for all under it. */
  readonly OWN_PUBLIC?: string
  /**
   * Where the site has the files of the shell that runs in a person's browser (scripts/shell.ts), as a
   * path of its own. Without it there is no shell.
   */
  readonly SHELL?: string
  /**
   * "on" where a machine's shell has the internet (shell/relay.ts), as much of it as LIMITS says
   * (`shell_…`). Without it the shell has no network.
   */
  readonly SHELL_NET?: string
  /**
   * Cloudflare's Browser Run, and the objects that hold a machine's browser (browser/browser.ts).
   * Without both, agents have none.
   */
  readonly BROWSER?: BrowserRun
  readonly BROWSERS?: DurableObjectNamespace<Browser>
  /** The id of the extension for a person's own Chrome (scripts/extension.ts). Without it there is none. */
  readonly EXTENSION?: string
  /** What shows shared pages (share/line.ts). None: a page can't be shared here. */
  readonly SHARES?: Shares
  /**
   * How often one caller may knock at one machine unknown, at a webhook or for a page's files.
   * Without them only the machine itself says when it is too much.
   */
  readonly HOOKS_LIMIT?: Limit
  readonly FRAMES_LIMIT?: Limit
}
/** Cloudflare's rate limiting binding. */
export interface Limit {
  limit(of: { key: string }): Promise<{ success: boolean }>
}

const version = createHash("sha256")
  .update(JSON.stringify(runtime))
  .update(program)
  .digest("hex")
  .slice(0, 16)
/** When to look again at a machine that could not say. */
const againMs = 60_000
/** When what could not be stopped is tried again, and for how long a browser is. */
const retryMs = 5_000
const giveUpMs = 600_000
/** How long those who read a model's answer have to say what it used, once it is ended. */
const haltMs = 2_000

const notEnded = (error: unknown) => console.error("a container was not ended:", String(error))

// A browser keeps this answer for good unless it is told not to, whoever asks there next.
const gone = () =>
  Response.json(
    { error: "this machine was deleted" },
    { status: 410, headers: { "cache-control": "no-store" } },
  )

export class Guard extends DurableObject<Env> {
  private readonly ledger = new Ledger(this.ctx.storage, this.env)
  private readonly limits = new Limits(
    this.ctx.storage,
    this.env,
    this.ctx.id.toString(),
    async (reached) => {
      if (!this.no()) await this.machine().limited(JSON.stringify(reached))
    },
    () => {
      if (!this.no())
        this.ctx.waitUntil(
          this.machine()
            .returned()
            .catch(() => undefined),
        )
    },
  )
  private readonly own = new OwnLink(this.ctx, this.ctx.id.toString())
  private readonly hours = new Hours(this.ctx.storage, this.env, this.ctx.id.toString())
  /** The calls to models under way here, and what ends each. */
  private readonly calls = new Map<string, AbortController>()

  private readonly shell = new ShellLink(
    this.ctx,
    this.ctx.storage,
    this.ctx.id.toString(),
    this.limits,
  )

  private machine() {
    return this.ctx.facets.get("throne", () => {
      const id = this.ctx.id.toString()
      // Its settings are part of the name: an isolate that is there is never given others.
      const site = new URL(this.env.SITE).origin
      const pages = new URL(this.env.PAGES ?? site).origin
      const shell = this.env.SHELL ?? ""
      const netted = netOf(this.env)
      const boxes = this.env.BOXES !== undefined
      const browser = this.browser !== undefined
      const shares = this.env.SHARES !== undefined
      const extension = this.env.EXTENSION ?? ""
      const worker = this.env.LOADER.get(
        `${id}:${version}:${site}:${pages}:${shell}:${netted}:${boxes}:${browser}:${extension}:${shares}`,
        () => ({
          ...runtime,
          mainModule: "throne.js",
          modules: { "throne.js": program },
          env: {
            SEALING_KEY: sealingKey(this.env.SEALING_KEY, id),
            MACHINE: id,
            SITE: site,
            PAGES: pages,
            SHELL: shell,
            SHELL_NET: netted,
            BOXES: boxes,
            BROWSER: browser,
            EXTENSION: extension,
            SHARES: shares,
            HOST: this.ctx.exports.Host({ props: { machine: id } }),
            AGENTS: this.ctx.exports.AgentHost({ props: { machine: id } }),
          },
          // What it fetches is what somebody typed or a connected app said: public addresses alone.
          globalOutbound: this.ctx.exports.Net({ props: { machine: id } }),
        }),
      )
      return { class: worker.getDurableObjectClass("Machine") }
    })
  }

  override async fetch(request: Request): Promise<Response> {
    // Said here: a machine that is over, or rests, is not woken to say it.
    const no = this.no()
    if (no) return no
    const own = this.env.EXTENSION ? this.own.join(request) : undefined
    if (own) return own
    if (this.env.SHELL) {
      if (this.netOff() && new URL(request.url).pathname === "/ws/relay")
        return new Response("its way to the internet is switched off", { status: 403 })
      const joined = this.shell.join(request)
      if (joined) return joined
    }
    const about = await this.aboutBrowser(request)
    if (about) return about
    return (
      (await joinLive(request, this.ctx, () => this.machine().fleet())) ??
      this.machine().fetch(request)
    )
  }

  // What the machine's agents ask through their host (agents/host.ts).
  async ask(call: ModelCall): Promise<Response> {
    const no = this.no()
    if (no) return no
    const stop = new AbortController()
    this.calls.set(call.id, stop)
    let revision = 0
    let retry: string | undefined
    return askModel(this.env, call, {
      machine: this.ctx.id.toString(),
      ledger: this.ledger,
      net: this.ctx.exports.Net({ props: { deployed: true } }) as {
        fetch(request: Request): Promise<Response>
      },
      stop,
      // A retry has its own hold. Its first id still stops it, and both are live to the ledger.
      attempt: (id) => {
        if (retry) this.calls.delete(retry)
        retry = id === call.id ? undefined : id
        if (retry) this.calls.set(retry, stop)
      },
      waiting: (queued) => {
        if (stop.signal.aborted || this.no()) return
        this.ctx.waitUntil(
          this.machine()
            .modelWaiting(call.id, queued, ++revision)
            .catch(() => undefined),
        )
      },
      over: () => {
        this.calls.delete(call.id)
        if (retry) this.calls.delete(retry)
      },
    })
  }
  /** Nobody waits for this call, or for any: each is ended, and counted by whoever has it. */
  async left(id?: string): Promise<void> {
    const live = new Set(this.calls.keys())
    for (const [one, stop] of this.calls) if (id === undefined || one === id) stop.abort()
    await this.ledger.left(id, live)
  }

  // What the machine and its host ask of its limits (limits.ts).
  /** Why a run may not begin (`begins`), or go on, now; null when it may. */
  mayRun(run: string, begins: boolean, isolate?: string): Refusal | null {
    return this.limits.run(run, begins, isolate)
  }
  may(kind: "run" | "compute"): Refusal | null {
    return this.limits.may(kind) ?? this.limits.requestsSpent()
  }
  /**
   * Why no request of the machine's, or of anything that runs for it, may go out now; null when it may,
   * and then it is counted, as a number and nothing more. Asked for each one (jobs/host.ts, `Net`), and
   * so what is switched off reaches nobody from then on, whatever still runs. `person`: it is word to
   * them.
   */
  reaches(person: boolean): string | null {
    if (this.no()) return "This machine is switched off."
    if (this.netOff()) return "This throne's way to the internet is switched off."
    return this.limits.reach(person)?.why ?? null
  }
  /** `reaches` for a job's program (box/net.ts), which none does once the day's bytes are carried. */
  programReaches(): string | null {
    if (!this.limits.carried(0))
      return "The programs of this throne have carried as much of the web today as they may."
    return this.reaches(false)
  }
  /** A job's programs carried so many bytes (box/net.ts): false once a day's are more than it may. */
  carried(bytes: number): boolean {
    return this.limits.carried(bytes)
  }
  /** Those who hold a socket or a stream open for it (jobs/host.ts, `Net`), and wait to hear. */
  private readonly holding = new Map<string, (off: boolean) => void>()
  /** Answers true once the machine reaches nobody, and false once it is let go (`release`). */
  hold(id: string): boolean | Promise<boolean> {
    if (this.no() || this.netOff()) return true
    return new Promise<boolean>((done) => this.holding.set(id, done))
  }
  release(id: string): void {
    this.holding.get(id)?.(false)
    this.holding.delete(id)
  }
  /** The pages in its browser asked for so many more (limits.ts, `browsed`). */
  browserAsked(requests: number): { left: number; minute: number; why?: string } {
    return this.limits.browsed(requests)
  }
  /** A browser would not close, and was given up on. */
  async unclosed(): Promise<void> {
    await this.limits.unclosed()
  }
  /** When a webhook that a limit refused may be asked again, in seconds; null when none did. */
  hookRetry(status: number): number | null {
    const until = status === 429 ? this.may("run")?.until : this.checkRefused
    return until && until > Date.now() ? Math.ceil((until - Date.now()) / 1000) : null
  }
  /** Until when a job's check was last refused for a limit of the day's. */
  private checkRefused = 0
  /** The machine is at one of the limits that it sees itself. */
  async atLimit(limit: Seen): Promise<void> {
    await this.limits.reached(seen[limit](mostOf(this.env, this.ctx.id.toString())))
  }
  /** Why a bot begins no turn now that the person didn't ask for; null when it may, and then it is counted. */
  mayTurn(): Refusal | null {
    return this.limits.turn()
  }
  /** Why no rule asks a model now; null when it may, and then it is counted. */
  mayDecide(): Refusal | null {
    return this.limits.decision()
  }
  /** Why agents and jobs may start no agent now; null when they may, and then it is counted. */
  mayAgent(): Refusal | null {
    return this.limits.agent()
  }
  /** Something computes in an isolate of the machine's: answers why it may not, where it is asked. */
  computes(id: string, isolate: string, most: number, ask: boolean): Refusal | null {
    if (this.no()) return { limit: "cpu_minutes", why: "this machine is switched off", until: null }
    // A part that was let go on is not asked for its computing, and may load its script a little past
    // the limit: as many as compute at once can have been let go on before it was reached.
    const no =
      (!ask
        ? null
        : isolate.startsWith("check:")
          ? this.limits.check(isolate)
          : this.limits.may("compute")) ??
      this.limits.load(isolate, ask ? 0 : mostOf(this.env, this.ctx.id.toString()).runs_at_once)
    if (!no) this.limits.begins(id, isolate, most)
    else if (isolate.startsWith("check:")) this.checkRefused = no.until ?? 0
    return no
  }
  // Of the containers that jobs' programs run in (box/box.ts).
  async mayBox(): Promise<Refusal | null> {
    return this.no() ? null : this.limits.mayBox()
  }
  async boxOpens(run: string): Promise<BoxTerms | Refusal> {
    const off: Refusal = {
      limit: "container_minutes",
      why: "this machine is switched off",
      until: null,
    }
    if (this.no()) return off
    for (;;) {
      const before = this.ended
      const terms = await this.limits.boxOpens(run)
      if (!("id" in terms)) return terms
      // Switched off while the meter was asked: what was begun for it is over, and what it said may be too.
      if (this.no() || before !== this.ended) this.limits.boxEnded(terms.id)
      else {
        await this.look()
        return terms
      }
      if (this.no()) return off
    }
  }
  /** How often all containers were ended here: one that was just beginning then is none of those that may. */
  private ended = 0
  /** Whether it is still to be started: asked by its object last of all. */
  boxStands(id: string): boolean {
    return !this.no() && this.limits.boxStands(id)
  }
  async boxEnded(id: string, at?: number): Promise<void> {
    this.limits.boxEnded(id, at)
    await this.limits.tellBoxes()
    await this.look()
  }
  /**
   * A run stopped to wait, and has another container later, or it is over (`whole`). By the books, so also
   * for one that this machine doesn't remember; what can't be ended now is asked for again by the alarm.
   */
  async boxOver(run: string, whole: boolean): Promise<void> {
    this.limits.boxesEnd(run, whole)
    if (!this.limits.boxesToEnd().some((one) => one.run === run)) return
    await this.endBox(run, whole, "It was ended with its run.").catch(notEnded)
    await this.limits.tellBoxes()
    await this.look()
  }
  /** For the site, where an account may run no programs any more. */
  async endContainers(): Promise<void> {
    if (this.gone()) return
    this.limits.boxesOff()
    await this.endBoxes(false, "Jobs may run no programs here now, and it was ended.")
    await this.limits.tellBoxes()
  }
  private async endBox(run: string, whole: boolean, why: string): Promise<void> {
    await this.env.BOXES?.getByName(boxOf(this.ctx.id.toString(), run)).end(whole, why)
    this.limits.boxesOver(run, whole)
  }
  /** Ends every container of this machine's. Fails where one may still be there. */
  private async endBoxes(whole: boolean, why: string): Promise<void> {
    this.ended++
    this.limits.boxesEnd(null, whole)
    await Promise.all(this.limits.boxesToEnd().map((one) => this.endBox(one.run, one.whole, why)))
  }
  /**
   * Looks after what is on the books: ends again what couldn't be ended, and closes those whose container
   * is gone without a word. Its object ends one there that nobody asks for any more, or whose time is up.
   */
  private async askBoxes(): Promise<void> {
    const { BOXES } = this.env
    const open = this.limits.boxesOpen()
    await Promise.all([
      ...this.limits
        .boxesToEnd()
        .map((one) => this.endBox(one.run, one.whole, "It was ended.").catch(notEnded)),
      ...open.map(async ({ id, run }) => {
        try {
          if (BOXES)
            this.limits.boxFound(
              id,
              await BOXES.getByName(boxOf(this.ctx.id.toString(), run)).look(id),
            )
        } catch (error) {
          console.error("a container was not looked at:", String(error))
        }
      }),
    ])
    this.limits.boxesLost(BOXES ? 86_400_000 : 0)
  }
  /** The alarm is no later than what the containers are looked at for. */
  private async look(): Promise<void> {
    const owes = this.limits.boxesOwe()
    if (owes === undefined) return
    const set = await this.ctx.storage.getAlarm()
    if (set === null || set > owes) await this.ctx.storage.setAlarm(owes)
  }
  computed(id: string): void {
    this.limits.over(id)
  }
  measured(isolate: string, cpuMs: number): void {
    this.limits.measured(isolate, cpuMs)
  }
  /** Ends every stream that a page of this account holds, now: whoever signed out hears no more. */
  async endStreams(): Promise<void> {
    endLive(this.ctx)
    this.shell.end("shell", "relay")
    this.own.end()
    // One that does nothing has no other, and is not begun for it.
    if (!this.no()) await this.machine().endStreams()
    // Last: should it fail, all else has ended, and the site asks again.
    await this.browser?.endViews()
  }
  /**
   * The first number that nothing has yet on any page that agents read, in the cloud's browser or in the
   * person's own Chrome: one count for both, so that a number read in one presses nothing in the other.
   */
  pageNumber(): number {
    return this.ctx.storage.kv.get<number>("page-number") ?? 1
  }
  /** Several may read at once: the highest stays. */
  tookNumbers(next: number): void {
    if (next > this.pageNumber()) this.ctx.storage.kv.put("page-number", next)
  }
  /** The page in the person's own Chrome that is asked, and a word to it (browser/own.ts). */
  ownPage(wanted?: string): string | null {
    return this.no() ? null : this.own.page(wanted)
  }
  tellOwn(page: string, text: string): boolean {
    return !this.no() && this.own.say(page, text)
  }

  // ---- its browser (browser/browser.ts) ---------------------------------------------------------

  private get browser() {
    const { BROWSER, BROWSERS } = this.env
    const id = this.ctx.id.toString()
    return BROWSER && BROWSERS && mostOf(this.env, id).browser_minutes > 0
      ? BROWSERS.getByName(id)
      : undefined
  }
  /** What Settings shows of it and does with it, for the person's own page alone. */
  private async aboutBrowser(request: Request): Promise<Response | undefined> {
    const url = new URL(request.url)
    if (!/^\/api\/browser(\/forget)?$/.test(url.pathname)) return undefined
    const { browser } = this
    if (!browser || askerOf(url) !== "person") return new Response("not found", { status: 404 })
    const forgets = url.pathname.endsWith("/forget")
    if (request.method !== (forgets ? "POST" : "GET"))
      return Response.json({ error: `${forgets ? "POST" : "GET"} only` }, { status: 405 })
    if (forgets) await browser.forgetSignIns()
    return Response.json({ ...(await this.limits.browserToday()), kept: await browser.keeps() })
  }
  /** Why nobody opens it now, or null. */
  async browses(): Promise<string | null> {
    if (this.no()) return "This machine is switched off."
    if (this.netOff()) return "This throne's way to the internet is switched off."
    return this.limits.browsed(0).why ?? this.limits.browser(0)
  }
  /** It was open for so much longer; answers why it may not go on. */
  async browsed(id: string, ms: number, over: boolean): Promise<string | null> {
    this.hours.add(id, ms, over)
    const no = await this.limits.browser(ms)
    await this.hours.tell()
    if (this.netOff()) return "This throne's way to the internet is switched off."
    return this.no() ? "This machine is switched off." : no
  }
  async browserBack(agent: string): Promise<void> {
    if (!this.no()) await this.machine().browserBack(agent)
  }
  /** At the door: whether somebody may look at it. */
  looks(): Response | null {
    return this.no() ?? (this.browser ? null : new Response("not found", { status: 404 }))
  }

  tell(live: Live, frame: string): number {
    if (this.no()) return 0
    return tellLive(this.ctx, live, frame)
  }
  shells(): Offer[] {
    return this.no() ? [] : this.shell.pages()
  }
  tellShell(page: string, text: string): boolean {
    return !this.no() && this.shell.say(page, text)
  }
  /** A page says something on the shell's socket alone; on any other nobody listens. */
  async webSocketMessage(socket: WebSocket, said: string | ArrayBuffer): Promise<void> {
    if (this.no()) return
    const page = this.own.heard(socket, said, this.ctx.getTags(socket))
    if (page !== undefined) return this.machine().ownSaid(page, said as string)
    const offer = this.shell.heard(socket, said, this.ctx.getTags(socket))
    if (offer !== undefined) await this.machine().shellSaid(offer, said as string)
  }
  /** A page that left: only of the shell's is there more to do than to be told. */
  async webSocketClose(socket: WebSocket): Promise<void> {
    const tags = this.ctx.getTags(socket)
    if (tags.includes(ownTag)) {
      const left = this.own.left(socket)
      if (left !== undefined && !this.no()) await this.machine().ownLeft(left)
    }
    if (!tags.includes("shell")) return
    const page = this.shell.left(socket)
    if (page !== undefined && !this.no()) await this.machine().shellLeft(page)
  }
  webSocketError(socket: WebSocket): Promise<void> {
    return this.webSocketClose(socket)
  }

  // ---- a whole machine, for the site (worker.ts) ----------------------------------------------

  /** Deleted, for good: nothing takes this mark away, and nothing wakes a machine that has it. */
  private gone(): boolean {
    return this.ctx.storage.kv.get<boolean>("gone") === true
  }
  private netOff(): boolean {
    return this.ctx.storage.kv.get<boolean>("net-off") === true
  }
  /** Something could not be stopped, and is to be tried again. */
  private unstopped(): boolean {
    return this.ctx.storage.kv.get<boolean>("unstopped") === true
  }
  private resting(): boolean {
    return this.ctx.storage.kv.get<boolean>("resting") === true
  }
  /** Why nothing is done here now; undefined for a machine that goes. */
  private no(): Response | undefined {
    if (this.gone()) return gone()
    return this.resting()
      ? Response.json({ error: "this machine is switched off for now" }, { status: 503 })
      : undefined
  }

  /**
   * Ends all that is under way: what its pages hear, its agents' turns, its jobs, its browser, the
   * shell's lines. What a model was asked is counted, as far as it got, and the meter told of it. False
   * while the meter has not heard. What could not be ended fails it, after all else has ended, and the
   * alarm tries again until it is (`alarm`).
   */
  private async halt(end: () => void, whole = false): Promise<boolean> {
    const failed: string[] = []
    const step = async (what: string, work: () => unknown) => {
      try {
        await work()
      } catch (error) {
        console.error(`${what} could not be stopped:`, String(error))
        failed.push(`${what}: ${String(error)}`)
      }
    }
    for (const off of this.holding.values()) off(true)
    this.holding.clear()
    await step("the open pages", () => endLive(this.ctx))
    await step("the shell's lines", () => this.shell.end("shell", "relay"))
    await step("the Chrome extension", () => this.own.end())
    for (const stop of this.calls.values()) stop.abort()
    // Beside the rest, which waits for no page.
    const shut = this.shutBrowser()
    // Each is counted by whoever reads it, who has the last word on what it used.
    for (const late = Date.now() + haltMs; this.calls.size > 0 && Date.now() < late;)
      await new Promise((done) => setTimeout(done, 20))
    await step("the machine", end)
    this.limits.cut()
    await shut
    // One that won't end fails all of it, so that whoever asked doesn't take it for done.
    await step("the containers", () =>
      this.endBoxes(whole, "This machine was switched off, and it was ended."),
    )
    if (failed.length > 0) {
      this.ctx.storage.kv.put("unstopped", true)
      await this.ctx.storage.setAlarm(Date.now() + retryMs)
      throw new Error(`not all was stopped, and is tried again: ${failed.join("; ")}`)
    }
    this.ctx.storage.kv.delete("unstopped")
    await this.ledger.left(undefined, new Set())
    await this.tells()
    return this.owes() === undefined
  }

  /**
   * Has the browser shut. One that would not close asks again itself (browser.ts); where its object
   * can't be asked, that alone is tried again, for ten minutes.
   */
  private async shutBrowser(): Promise<void> {
    const { kv } = this.ctx.storage
    try {
      await this.browser?.shut()
      kv.delete("unshut")
    } catch (error) {
      console.error("a browser could not be shut:", String(error))
      const since = kv.get<number>("unshut") ?? Date.now()
      if (Date.now() - since < giveUpMs) {
        kv.put("unshut", since)
        await this.ctx.storage.setAlarm(Date.now() + retryMs)
      } else {
        kv.delete("unshut")
        await this.limits.unclosed()
      }
    }
  }
  private unshut(): boolean {
    return this.ctx.storage.kv.get<number>("unshut") !== undefined
  }
  /** When what could not be stopped is to be tried again. */
  private again(): number {
    return this.unstopped() || this.unshut() ? Date.now() + retryMs : Infinity
  }

  /** Tells the meter what it has not heard. */
  private async tells(): Promise<void> {
    await Promise.all([this.ledger.tell(), this.hours.tell(), this.limits.tellBoxes()])
  }
  /** When the meter, or a container, is to be looked at again. */
  private owes(): number | undefined {
    const all = [this.ledger.owes(), this.hours.owes(), this.limits.boxesOwe()].filter(
      (at) => at !== undefined,
    )
    return all.length > 0 ? Math.min(...all) : undefined
  }

  /** Stops all that the machine does, or lets it go on; what it keeps stays as it is. */
  async rest(on: boolean): Promise<void> {
    if (this.gone() || (on === this.resting() && !(on && this.unstopped()))) return
    if (on) {
      // First, so that nothing begins meanwhile.
      this.ctx.storage.kv.put("resting", true)
      await this.stopAll()
    } else {
      this.ctx.storage.kv.delete("resting")
      // It says itself what is due, and when to look again.
      await this.ctx.storage.setAlarm(Date.now())
    }
  }
  private async stopAll(): Promise<void> {
    const told = await this.halt(() =>
      this.ctx.facets.abort("throne", new Error("this machine is switched off for now")),
    )
    await this.restedAlarm(told)
  }
  /** A machine that rests is woken for the meter alone, and for what is still to be stopped. */
  private async restedAlarm(told: boolean): Promise<void> {
    const next = Math.min(told ? Infinity : Date.now() + againMs, this.again())
    if (next === Infinity) await this.ctx.storage.deleteAlarm()
    else await this.ctx.storage.setAlarm(next)
  }

  /**
   * Whether the machine, its jobs, agents, shell and browser reach the internet. Switched off, what runs
   * is stopped at once, and goes on without it: the models that the deployment names are still asked.
   */
  async network(on: boolean): Promise<void> {
    if (this.gone()) return
    if (on) {
      this.ctx.storage.kv.delete("net-off")
      return
    }
    if (this.netOff() && !this.unstopped()) return
    // First, so that nothing goes out meanwhile.
    this.ctx.storage.kv.put("net-off", true)
    if (this.resting()) return
    await this.halt(() =>
      this.ctx.facets.abort("throne", new Error("its way to the internet is switched off")),
    )
    await this.ctx.storage.setAlarm(Date.now())
  }

  /** All that the machine keeps, as a file for its person (export.ts); also of one that rests. */
  async everything(): Promise<Response> {
    if (this.gone()) return gone()
    return this.machine().everything()
  }

  /**
   * Nothing of the machine is left but that it is over. What it kept goes at once; what a model still
   * has to be counted for is told first, and until it is this fails, to be asked again.
   */
  async forget(): Promise<void> {
    this.ctx.storage.kv.put("gone", true)
    // Neither can keep the other from starting. The site retries forget until both have answered.
    const forgetPages = async () => this.env.SHARES?.forget(this.ctx.id.toString())
    const forgetMachine = async () => {
      const told = await this.halt(() => this.ctx.facets.delete("throne"), true)
      // Also one that is switched off for this machine by now, and has its sign-ins still.
      await this.env.BROWSERS?.getByName(this.ctx.id.toString()).forget()
      return told
    }
    const [pages, machine] = await Promise.allSettled([forgetPages(), forgetMachine()])
    if (machine.status === "rejected") throw machine.reason
    if (pages.status === "rejected") throw pages.reason
    await this.ctx.storage.deleteAlarm()
    if (!machine.value)
      throw new Error(
        "the meter has not heard yet what the machine used, or a container is there still",
      )
    await this.ctx.storage.deleteAll()
    this.ctx.storage.kv.put("gone", true)
    this.ledger.open()
    this.hours.open()
    this.limits.open()
  }

  /** When the machine is to be woken next: its own word alone (jobs/host.ts). */
  async lookAt(at: number | null): Promise<void> {
    if (this.no()) return
    const soonest = Math.min(at ?? Infinity, this.owes() ?? Infinity, this.again())
    if (soonest === Infinity) await this.ctx.storage.deleteAlarm()
    else await this.ctx.storage.setAlarm(soonest)
  }

  /** Whether the last look of the machine at what is due failed. */
  private missed = false
  override async alarm(): Promise<void> {
    if (this.gone()) return
    if (this.unshut()) await this.shutBrowser()
    if (this.resting()) {
      // What fails of it is said by `halt`, which also sets when it is tried again.
      if (this.unstopped()) return this.stopAll().catch(() => undefined)
      // The meter is still to hear, or a container to end.
      await this.askBoxes()
      await this.tells()
      await this.restedAlarm(this.owes() === undefined)
      return
    }
    if (this.unstopped()) {
      const stopped = await this.halt(() => this.ctx.facets.abort("throne", new Error("stopped")))
        .then(() => true)
        .catch(() => false)
      if (!stopped) return
    }
    // Set first: the machine sets its own in the course of it, and this one stands if it cannot.
    await this.ctx.storage.setAlarm(Date.now() + againMs)
    // The meter is told beside it: one that does not answer holds nothing up.
    this.ctx.waitUntil(this.askBoxes().then(() => this.tells()))
    try {
      await this.machine().tick()
      this.missed = false
    } catch (error) {
      console.error("the machine did not look:", String(error))
      // What passes by itself, such as a database that is still being mended, holds its jobs up for no
      // more than a moment. One that fails again waits for the alarm above.
      if (this.missed || this.no()) return
      this.missed = true
      const set = await this.ctx.storage.getAlarm()
      const soon = Date.now() + retryMs
      if (set === null || set > soon) await this.ctx.storage.setAlarm(soon)
    }
  }
}
