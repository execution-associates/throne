// The guard of one account's cloud machine. Cloudflare may run many objects of a class in one
// isolate, where they share what modules keep in memory, and throne's modules are written for one
// person. So the machine is not an object of this Worker's: the guard loads throne's program into an
// isolate for this account alone, with a database of its own beside the guard's.
//
// It holds the machine's alarm too: an object inside another (a facet) can set none.
import { DurableObject } from "cloudflare:workers"
import { createHash } from "node:crypto"
import { personRule } from "../../server/src/people.ts"
import { routesHere, socketPath, socketsHere } from "../../server/src/people-routes.ts"
import { askerOf, personOf, sealingKey } from "./address.ts"
import { Ledger } from "./agents/ledger.ts"
import { netOf } from "./shell/relay.ts"
import type { Browser } from "./browser/browser.ts"
import { Hours } from "./browser/hours.ts"
import { askModel, type ModelCall, type ModelEnv } from "./agents/model.ts"
import { Limits, type LimitsEnv, mostOf, type Refusal, type Seen, seen } from "./limits.ts"
import { endLive, joinLive, type Live, tellLive } from "./agents/pages.ts"
import { type Offer, ShellLink } from "./shell/link.ts"
import { runtime } from "./settings.ts"
import program from "./throne.txt"

export interface Env extends ModelEnv, LimitsEnv {
  readonly GUARDS: DurableObjectNamespace<Guard>
  readonly LOADER: WorkerLoader
  /** What each machine's own sealing key is made from: 32 bytes or more, in base64. */
  readonly SEALING_KEY: string
  /** The origin of the site that its machines are reached at. */
  readonly SITE: string
  /** The origin that pages' frames are loaded from, if the site gives them one; it serves nothing else. */
  readonly PAGES?: string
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
  /**
   * How often one caller may knock at one machine unknown, at a webhook or for a page's files.
   * Without them only the machine itself says when it is too much.
   */
  readonly HOOKS_LIMIT?: Limit
  readonly FRAMES_LIMIT?: Limit
}
/** Who is let in to a machine beside its owner. */
export interface PeopleHere {
  /** The owner's own name, for the others. */
  readonly owner: string
  readonly others: ReadonlyArray<{ readonly id: string; readonly name: string }>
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
/** How long those who read a model's answer have to say what it used, once it is ended. */
const haltMs = 2_000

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
      const browser = this.browser !== undefined
      const worker = this.env.LOADER.get(
        `${id}:${version}:${site}:${pages}:${shell}:${netted}:${browser}`,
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
            BROWSER: browser,
            HOST: this.ctx.exports.Host({ props: { machine: id } }),
            AGENTS: this.ctx.exports.AgentHost({ props: { machine: id } }),
          },
          // What it fetches is what somebody typed or a connected app said: public addresses alone.
          globalOutbound: this.ctx.exports.Net({}),
        }),
      )
      return { class: worker.getDurableObjectClass("Machine") }
    })
  }

  override async fetch(request: Request): Promise<Response> {
    // Said here: a machine that is over, or rests, is not woken to say it.
    const no = this.no() ?? this.stranger(request.url)
    if (no) return no
    // Whoever is let in is known there before what they ask is.
    if (personOf(new URL(request.url)) !== undefined) await this.tellPeople()
    if (this.env.SHELL) {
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

  // ---- who is let in (server/src/people.ts) ----------------------------------------------------

  private get others(): PeopleHere["others"] {
    return this.ctx.storage.kv.get<PeopleHere>("people")?.others ?? []
  }
  /** Refuses whoever is named and isn't let in, and what is not theirs yet of a socket's; null for all others. */
  stranger(address: string): Response | null {
    const url = new URL(address)
    const id = personOf(url)
    if (id === undefined) return null
    const headers = { "cache-control": "no-store" }
    if (!this.others.some((one) => one.id === id))
      return Response.json({ error: "you are not let in here" }, { status: 403, headers })
    return url.pathname.startsWith("/ws/") &&
      socketsHere.get(socketPath(url.pathname)) !== "everybody"
      ? Response.json({ error: "Only the owner has this so far." }, { status: 403, headers })
      : null
  }
  /** Who is let in from now on. Whoever is not any more hears nothing further: every page opens anew. */
  async people(people: PeopleHere): Promise<void> {
    if (this.gone()) return
    const { kv } = this.ctx.storage
    if (people.others.some(({ id }) => !personRule.test(id))) throw new Error("not a person's id")
    const stay = new Set(people.others.map(({ id }) => id))
    const left = this.others.some(({ id }) => !stay.has(id))
    kv.put("people", people)
    // Owed until the machine has it, which one that rests hears as it goes on.
    kv.put("people-owed", true)
    if (left) await this.endStreams()
    await this.tellPeople()
  }
  private async tellPeople(): Promise<void> {
    const { kv } = this.ctx.storage
    const people = kv.get<PeopleHere>("people")
    if (this.no() || !people || !kv.get<boolean>("people-owed")) return
    await this.machine().people(JSON.stringify(people))
    // Not where somebody said another list meanwhile.
    if (JSON.stringify(kv.get("people")) === JSON.stringify(people)) kv.delete("people-owed")
  }

  // What the machine's agents ask through their host (agents/host.ts).
  async ask(call: ModelCall): Promise<Response> {
    const no = this.no()
    if (no) return no
    const stop = new AbortController()
    this.calls.set(call.id, stop)
    return askModel(this.env, call, {
      machine: this.ctx.id.toString(),
      ledger: this.ledger,
      net: this.ctx.exports.Net({ props: { deployed: true } }) as {
        fetch(request: Request): Promise<Response>
      },
      stop,
      over: () => this.calls.delete(call.id),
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
  mayRun(run: string, begins: boolean): Refusal | null {
    return this.limits.run(run, begins)
  }
  may(kind: "run" | "compute"): Refusal | null {
    return this.limits.may(kind)
  }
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
    const no = !ask
      ? null
      : isolate.startsWith("check:")
        ? this.limits.check(isolate)
        : this.limits.may("compute")
    if (!no) this.limits.begins(id, isolate, most)
    return no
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
    await this.browser
      ?.endViews()
      .catch((error: unknown) => console.error("a browser's views went on:", String(error)))
    // One that does nothing has no other, and is not begun for it.
    if (!this.no()) await this.machine().endStreams()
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
    if (url.pathname !== "/api/browser" && url.pathname !== "/api/browser/forget") return undefined
    // Answered before the machine, so no route of its own asks whose it is.
    if (personOf(url) !== undefined && routesHere.get(url.pathname) !== "everybody")
      return Response.json({ error: "Only the owner has this so far." }, { status: 403 })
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
    return this.limits.browser(0)
  }
  /** It was open for so much longer; answers why it may not go on. */
  async browsed(id: string, ms: number, over: boolean): Promise<string | null> {
    this.hours.add(id, ms, over)
    const no = await this.limits.browser(ms)
    await this.hours.tell()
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
    const offer = this.shell.heard(socket, said, this.ctx.getTags(socket))
    if (offer !== undefined) await this.machine().shellSaid(offer, said as string)
  }
  /** A page that left: only of the shell's is there more to do than to be told. */
  async webSocketClose(socket: WebSocket): Promise<void> {
    if (!this.ctx.getTags(socket).includes("shell")) return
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
   * Ends all that is under way: what its pages hear, its agents' turns, its jobs. What a model was
   * asked is counted, as far as it got, and the meter told of it. False while the meter has not heard.
   */
  private async halt(end: () => void): Promise<boolean> {
    endLive(this.ctx)
    this.shell.end("shell", "relay")
    for (const stop of this.calls.values()) stop.abort()
    // Beside the rest, which waits for no page.
    const shut = this.browser
      ?.shut()
      .catch((error: unknown) => console.error("a browser was left:", String(error)))
    // Each is counted by whoever reads it, who has the last word on what it used.
    for (const late = Date.now() + haltMs; this.calls.size > 0 && Date.now() < late;)
      await new Promise((done) => setTimeout(done, 20))
    end()
    this.limits.cut()
    await shut
    await this.ledger.left(undefined, new Set())
    await this.tells()
    return this.owes() === undefined
  }

  /** Tells the meter what it has not heard. */
  private async tells(): Promise<void> {
    await Promise.all([this.ledger.tell(), this.hours.tell()])
  }
  private owes(): number | undefined {
    return this.ledger.owes() ?? this.hours.owes()
  }

  /** Stops all that the machine does, or lets it go on; what it keeps stays as it is. */
  async rest(on: boolean): Promise<void> {
    if (this.gone() || on === this.resting()) return
    if (on) {
      // First, so that nothing begins meanwhile.
      this.ctx.storage.kv.put("resting", true)
      const told = await this.halt(() =>
        this.ctx.facets.abort("throne", new Error("this machine is switched off for now")),
      )
      if (told) await this.ctx.storage.deleteAlarm()
      else await this.ctx.storage.setAlarm(Date.now() + againMs)
    } else {
      this.ctx.storage.kv.delete("resting")
      // It says itself what is due, and when to look again.
      await this.ctx.storage.setAlarm(Date.now())
    }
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
    const told = await this.halt(() => this.ctx.facets.delete("throne"))
    // Also one that is switched off for this machine by now, and has its sign-ins still.
    await this.env.BROWSERS?.getByName(this.ctx.id.toString()).forget()
    await this.ctx.storage.deleteAlarm()
    if (!told) throw new Error("the meter has not heard yet what the machine used")
    await this.ctx.storage.deleteAll()
    this.ctx.storage.kv.put("gone", true)
    this.ledger.open()
    this.hours.open()
    this.limits.open()
  }

  /** When the machine is to be woken next: its own word alone (jobs/host.ts). */
  async lookAt(at: number | null): Promise<void> {
    if (this.no()) return
    const soonest = Math.min(at ?? Infinity, this.owes() ?? Infinity)
    if (soonest === Infinity) await this.ctx.storage.deleteAlarm()
    else await this.ctx.storage.setAlarm(soonest)
  }

  override async alarm(): Promise<void> {
    if (this.gone()) return
    if (this.resting()) {
      // The meter alone is still to hear.
      await this.tells()
      if (this.owes() !== undefined) await this.ctx.storage.setAlarm(Date.now() + againMs)
      return
    }
    // Set first: the machine sets its own in the course of it, and this one stands if it cannot.
    await this.ctx.storage.setAlarm(Date.now() + againMs)
    // The meter is told beside it: one that does not answer holds nothing up.
    this.ctx.waitUntil(this.tells())
    try {
      await this.tellPeople()
      await this.machine().tick()
    } catch (error) {
      console.error("the machine did not look:", String(error))
    }
  }
}
