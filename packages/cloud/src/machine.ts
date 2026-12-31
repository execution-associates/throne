// A cloud machine: throne's own stores, actions and MCP server over a Durable Object's SQLite. It
// is one account's alone, in an isolate of its own (guard.ts), as throne is one person's: what its
// modules keep in memory (a secret's reader, a cache) is that person's. It is given its own sealing
// key, and nothing of any other machine.
import { DurableObject } from "cloudflare:workers"
import type { Db } from "@throne/chat-server/pg"
import { cloudUpdates } from "@throne/protocol"
import type { ThroneAction } from "../../server/src/actions.ts"
import { actionTools, chatTools } from "../../server/src/actions.ts"
import { inboxTools } from "../../server/src/inbox-tools.ts"
import { agentAskTools, inboxAskTools, serveAgentAsks } from "../../server/src/agent-asks-http.ts"
import { calendarActions } from "../../server/src/api-calendar.ts"
import { docActions } from "../../server/src/api-docs.ts"
import { refusedOffLocal, toolsFor } from "../../server/src/api-server-settings.ts"
import { readCalendar, writeCalendar } from "../../server/src/calendar.ts"
import { ownerAccess } from "../../server/src/doc-access.ts"
import { type DocSocketData, DocSockets } from "../../server/src/docs-socket.ts"
import { DocStore } from "../../server/src/docs.ts"
import { gatewayInstructions } from "../../server/src/gateway/actions.ts"
import { type Admitted, actionRoutes, httpHandler, route } from "../../server/src/http.ts"
import { serveJobUi } from "../../server/src/jobs/ui.ts"
import { logActions } from "../../server/src/log/actions.ts"
import { serveMcp } from "../../server/src/mcp.ts"
import { Sealer } from "../../server/src/sealer.ts"
import type { AgentHost } from "./agents/host.ts"
import { asClient, asPage, asProgram } from "./apps/secrets.ts"
import type { Offer } from "./shell/link.ts"
import { Own } from "./browser/own.ts"
import { askedFrom, Shell } from "./shell/shell.ts"
import { askerOf, type Here } from "./address.ts"
import { asked } from "./ask.ts"
import { letsMark, letsYes } from "./agents/who.ts"
import { beyond, type Room, writing } from "./db/room.ts"
import { opened } from "./db/sqlite.ts"
import { asFile, everythingOf } from "./export.ts"
import type { Host } from "./jobs/host.ts"
import { full, type Most, type Reached } from "./limits.ts"
import type { Agents } from "./agents/agents.ts"
import { Jobs } from "./jobs/jobs.ts"
import { type Parts, parts } from "./parts.ts"
import "./thread.ts"

export interface Env {
  /** What this machine seals its secrets with: 32 bytes, in base64. */
  readonly SEALING_KEY: string
  /** Its own id, by which a webhook's address names it. */
  readonly MACHINE: string
  /** The site's own origin, where the person's page is. */
  readonly SITE: string
  /** Where the site has the shell's files; "" where it has none. */
  readonly SHELL: string
  /** Whether it reaches the internet. */
  readonly SHELL_NET: boolean
  /** Whether jobs run programs, in containers of their own. */
  readonly BOXES: boolean
  /** Whether its agents have a browser. */
  readonly BROWSER: boolean
  /** The extension for the person's own Chrome, by its id; "" where there is none. */
  readonly EXTENSION: string
  /** Whether there is a place that shows shared pages. */
  readonly SHARES: boolean
  /** Where its pages' frames are loaded from; SITE where they have no place of their own. */
  readonly PAGES: string
  /** What it cannot do itself: its alarm, and the isolates its jobs run in. */
  readonly HOST: Host
  /** The same for its agents: models, public pages, programs, and the pages that are open. */
  readonly AGENTS: AgentHost
}

const missing = () => Response.json({ error: "not found" }, { status: 404 })

/** What a page says of itself: no other page has anything to read for it. */
const silent = /^\/api\/(debug\/|appearance\/scheme$|agent-asks\/viewed$)/

/** Refused before anything of it is read, where there is no room for it: uploads, and what is sent to a webhook. */
const brings = /^(\/api\/paste-file|\/hooks\/)/

/** How near its limit a machine saves each edit of a doc before it takes it, in megabytes. */
const tightMb = 32

/** Throne as it stands once its database is open. */
interface Throne {
  readonly actions: ReadonlyArray<ThroneAction>
  readonly handle: (entry: Admitted) => Promise<Response>
  readonly sockets: DocSockets
  readonly jobs: Jobs
  readonly agents: Agents
}

export class Machine extends DurableObject<Env> {
  private throne: Promise<Throne> | undefined

  /** Opened by the first request, and by the next one again when that failed. */
  private ready(): Promise<Throne> {
    this.throne ??= this.start().catch((error: unknown) => {
      this.throne = undefined
      throw error
    })
    return this.throne
  }

  private async start(): Promise<Throne> {
    this.most = await this.env.HOST.most()
    const db = await opened(this.ctx.storage, this.room)
    const actions = await this.actionsOver(db)
    const { secrets, agents } = this.parts
    const { asks } = agents
    this.tell = async ({ limit, why, nearly }) => {
      const { ask, created } = await asks.asks.create(
        { address: "", title: "Throne" },
        {
          question: why,
          alert: true,
          dedupe_key: `limit:${limit}${nearly ? ":nearly" : ""}`,
        },
      )
      if (created) asks.filed?.(ask.id)
      agents.moved()
    }
    const jobs = this.jobs!
    const chat = this.parts.bots.serve
    const clients = (full: boolean) =>
      secrets.hidden([
        ...(full
          ? actionTools(agents.able(actions))
          : toolsFor("access", actionTools(agents.offered(actions)))),
        ...[
          ...agentAskTools(asks, () => ({
            address: "",
            title: full ? "An MCP client" : "claude.ai",
          })),
          ...(full
            ? [
                ...inboxTools({ items: this.parts.inbox, asks: asks.asks, chat }),
                ...inboxAskTools(asks),
                ...chatTools(chat),
              ]
            : []),
        ].map((tool) =>
          /^(get|list)_|^inbox$|_(list|get)$/.test(tool.name)
            ? tool
            : {
                ...tool,
                run: (args: Record<string, unknown>) => this.parts.answering(() => tool.run(args)),
              },
        ),
      ])
    const tools = clients(true)
    // A site that has no record of full consent keeps the tools it offered at connection time.
    const limited = clients(false)
    const { routes } = actionRoutes("access", actions, (_entry, run) => run())
    // What there is here, by the action's method and path: the page offers no more than that.
    const offers = agents
      .able(actions)
      // Not what it refuses its person too: the log's settings are its own shell's.
      .filter(
        (one) => !refusedOffLocal("access", one.name, true) && !one.path.startsWith("log/settings"),
      )
      .map((one) => `${one.method} ${one.path}`)
      .concat("GET throne-updates")
      .concat(this.parts.bots.offers)
      .concat(this.env.SHELL ? ["GET shell"] : [], this.env.SHELL_NET ? ["GET shell/net"] : [])
      .concat(this.env.BROWSER ? ["GET browser"] : [])
      .concat(this.env.EXTENSION ? ["GET own-chrome"] : [])
    const app = httpHandler([
      route("/api/offers", () => Response.json({ offers })),
      route("/api/throne-updates", () => Response.json(cloudUpdates()), "GET"),
      // Where its files are, and whose it is: the page has a disk for each machine, and ends its Linux
      // when this is another one than it was.
      ...(this.env.SHELL
        ? [
            route("/api/shell", () =>
              Response.json({
                files: this.env.SHELL,
                machine: this.env.MACHINE,
              }),
            ),
          ]
        : []),
      ...(this.env.EXTENSION
        ? [
            route("/api/own-chrome", () =>
              Response.json({ id: this.env.EXTENSION, machine: this.env.MACHINE }),
            ),
            // Whether what it was asked is still waited for: a page that slept may have it only now.
            route("/api/own-chrome/waits/:id", (_, { id }) =>
              Response.json({ waits: this.own?.waits(id ?? "") === true }),
            ),
          ]
        : []),
      route("/mcp", ({ request }) => {
        // The site strips the incoming header and sets this on its private machine binding only.
        const full = request.headers.get("x-throne-mcp-level") === "full"
        return asClient(full, () =>
          serveMcp(request, full ? tools : limited, () =>
            gatewayInstructions(this.parts.apps.gateway),
          ),
        )
      }),
      ...routes,
      ...this.parts.routes,
      route("/api/jobs/:name/ui", ({ request }, { name }) =>
        serveJobUi(request, jobs.store, name ?? ""),
      ),
      route("/hooks/jobs/:trigger", async ({ request }, { trigger }) => {
        const got = await jobs.hook(request, trigger ?? "")
        if (got.status !== 429 && got.status !== 503) return got
        // One that a limit of the day's refused is told when it may ask again.
        const after = await this.env.HOST.hookRetry(got.status)
        if (after === null) return got
        const headers = new Headers(got.headers)
        headers.set("retry-after", String(after))
        return new Response(got.body, { status: got.status, headers })
      }),
      route("/api/agent-asks/*", async ({ request, url }) => {
        const answer = async () => {
          await agents.answering(request, url)
          return (await serveAgentAsks(request, url, asks)) ?? missing()
        }
        return request.method === "GET" ? answer() : this.parts.answering(answer)
      }),
      route("/*", missing),
    ])
    /** By whoever asks: the person at throne's page, a program with their token, or a stranger. */
    const answered = async (entry: Admitted): Promise<Response> => {
      const { request, url } = entry
      const asker = askerOf(url)
      if (asker === "nobody" || (asker === "person" && entry.person))
        return asPage(async () => askedFrom(url.searchParams.get("shell"), () => app(entry)))
      if (asker === "person" || url.pathname === "/mcp") return asProgram(async () => app(entry))
      // Whole, or a part might end in the middle of what is to be hidden.
      const whole = new Request(request)
      whole.headers.delete("range")
      return secrets.forProgram(whole, () =>
        asProgram(async () => app({ ...entry, request: whole })),
      )
    }
    await this.parts.begin()
    this.parts.bots.jobs()
    await jobs.begin()
    await this.parts.goOn()
    return {
      actions,
      jobs,
      agents,
      handle: async (entry) => {
        const { method } = entry.request
        const no = method !== "GET" && brings.test(entry.url.pathname) && this.full()
        if (no) return Response.json({ error: no }, { status: 507 })
        // Whose word it is decides what it allows: a token's request, a page's and /mcp's are not theirs.
        const lets = entry.url.searchParams.get(letsMark)
        const answer = await agents.said(
          entry.person === true && entry.url.pathname.startsWith("/api/"),
          () => answered(entry),
          lets === null ? undefined : lets === letsYes,
        )
        if (entry.request.method !== "GET" && !silent.test(entry.url.pathname)) agents.moved()
        return answer
      },
      sockets: new DocSockets(this.docs!, ownerAccess),
    }
  }

  private shell: Shell | undefined
  private async shellOver(db: Db): Promise<Shell> {
    const { AGENTS } = this.env
    const shell = (this.shell = new Shell({
      db,
      pages: () => AGENTS.shells(),
      say: (page, text) => AGENTS.tellShell(page, text),
      changed: () => this.parts.agents.moved(),
    }))
    await shell.load()
    return shell
  }
  /** What the page with the shell says, and that it is gone (guard.ts). */
  async shellSaid(offer: Offer, said: string): Promise<void> {
    await this.ready()
    await this.shell?.heard(offer, said)
  }
  async shellLeft(page: string): Promise<void> {
    await this.ready()
    await this.shell?.left(page)
  }

  /** The person's own Chrome (browser/own.ts). */
  private readonly own = this.env.EXTENSION
    ? new Own({
        page: (wanted) => this.env.AGENTS.ownPage(wanted),
        say: (page, text) => this.env.AGENTS.tellOwn(page, text),
        next: () => this.env.AGENTS.pageNumber(),
        take: (next) => this.env.AGENTS.tookNumbers(next),
      })
    : undefined
  async ownSaid(page: string, said: string): Promise<void> {
    this.own?.heard(page, said)
  }
  /** What it was asked is not answered any more. */
  async ownLeft(page: string): Promise<void> {
    this.own?.left(page)
  }
  /** A notice only concerns a call of this running machine. */
  async modelWaiting(id: string, queued: boolean, revision: number): Promise<void> {
    if (this.throne) (await this.throne).agents.modelWaiting(id, queued, revision)
  }
  /** The person gave the browser back (browser/browser.ts). */
  async browserBack(agent: string): Promise<void> {
    await (await this.ready()).agents.browserBack(agent)
  }

  // ---- limits (limits.ts) ---------------------------------------------------------------------

  private tell: ((reached: Reached) => Promise<void>) | undefined
  /** A limit was reached: the guard says so, once a day for each. */
  async limited(reached: string): Promise<void> {
    await this.ready()
    await this.tell!(JSON.parse(reached) as Reached)
  }
  private most!: Most
  private wasFull = false
  /** Why nothing more is kept here now; undefined where there is room. */
  private full(): string | undefined {
    const now = this.ctx.storage.sql.databaseSize >= this.room.most
    if (now && !this.wasFull) this.tellFull()
    this.wasFull = now
    return now ? full(this.most).why : undefined
  }
  /** Why a step can't begin now: each that is under way may leave as much as a megabyte. */
  private async fullFor(steps: () => Promise<number>): Promise<string | undefined> {
    const no = this.full()
    if (no !== undefined) return no
    const most = this.room.most + 2 * beyond(this.room.most)
    const left = (most - this.ctx.storage.sql.databaseSize) / (1 << 20)
    // So many at once are seldom, and seldom is it so near.
    if (left > 1000 || (await steps()) + 1 <= left) return undefined
    return this.room.full()
  }
  /** Whether what is typed in a moment may be more than there is room for. */
  private tight(): boolean {
    return this.ctx.storage.sql.databaseSize > this.room.most - tightMb * (1 << 20)
  }
  /** What the database holds each of its writes to. */
  private get room(): Room {
    return {
      most: this.most.storage_mb * (1 << 20),
      full: () => {
        this.tellFull()
        return full(this.most).why
      },
    }
  }
  private tellFull(): void {
    this.ctx.waitUntil(this.env.HOST.atLimit("storage_mb").catch(() => undefined))
  }
  /** Computing that was set aside came back (guard.ts). */
  async returned(): Promise<void> {
    await (await this.ready()).jobs.returned()
  }

  private docs: DocStore | undefined
  private jobs: Jobs | undefined
  private parts!: Parts

  private async actionsOver(db: Db): Promise<ReadonlyArray<ThroneAction>> {
    const sealer = new Sealer(() => Buffer.from(this.env.SEALING_KEY, "base64"))
    const here: Here = { machine: this.env.MACHINE, key: this.env.SEALING_KEY }
    const docs = (this.docs = new DocStore(db, { writer: true, tight: () => this.tight() }))
    this.parts = await parts({
      docs,
      db,
      sealer,
      here,
      site: this.env.SITE,
      pages: this.env.PAGES,
      host: this.env.HOST,
      hold: (work) => this.ctx.waitUntil(work),
      jobs: () => this.jobs!,
      net: this.env.AGENTS,
      browser: this.env.BROWSER,
      ...(this.own ? { own: this.own } : {}),
      shares: this.env.SHARES,
      ...(this.env.SHELL ? { shell: await this.shellOver(db) } : {}),
      most: this.most,
      full: () => this.full(),
      actions: () => actions,
    })
    const { log, secrets } = this.parts
    const jobs = (this.jobs = new Jobs({
      db,
      sealer,
      secrets: secrets.secrets,
      log,
      beside: this.parts.beside,
      host: this.env.HOST,
      programs: this.env.BOXES,
      files: () => this.parts.files,
      site: this.env.SITE,
      most: this.most,
      full: () => this.full(),
      fullFor: (steps) => this.fullFor(steps),
      here,
      hold: (work) => this.ctx.waitUntil(work),
      bots: () => this.parts.bots,
      createAgent: (asked, run) => this.parts.agents.start(asked, run),
      began: (run) => this.parts.agents.began(run),
      agentIdle: (address) => this.parts.agents.idle(address),
      changed: () => this.parts.agents.moved(),
      chores: this.parts.chores,
    }))
    const actions: ReadonlyArray<ThroneAction> = [
      ...jobs.actions,
      ...logActions(log),
      ...calendarActions({
        settings: () => readCalendar(db),
        save: (settings) => writeCalendar(db, settings),
      }),
      ...secrets.actions(() => this.jobs!.using()),
      ...docActions({ docs, access: ownerAccess, caller: () => "owner" }),
      ...this.parts.actions,
    ]
    return actions
  }

  /** The guard's alarm: whatever is due. */
  async tick(): Promise<void> {
    const { jobs, agents } = await this.ready()
    await jobs.tick()
    agents.moved()
  }
  private readonly open = new Set<WebSocket>()
  /** Ends every page's live editing now (guard.ts, `endStreams`). */
  endStreams(): void {
    for (const one of this.open) one.close(4401, "signed out")
  }

  /** The fleet, for a page that opens (agents/pages.ts). */
  async fleet(): Promise<string> {
    return (await this.ready()).agents.fleet()
  }

  /**
   * All that is kept here, for its person to take away. Nothing begins for it: a machine that rests
   * is only read.
   */
  async everything(): Promise<Response> {
    const db = await opened(this.ctx.storage)
    const sealer = new Sealer(() => Buffer.from(this.env.SEALING_KEY, "base64"))
    const docs = this.docs ?? new DocStore(db, { writer: false })
    return asFile(everythingOf(this.ctx.storage, docs, (sealed) => sealer.open(sealed)))
  }

  override async fetch(request: Request): Promise<Response> {
    const entry = asked(request, {
      machine: this.env.MACHINE,
      site: this.env.SITE,
      pages: this.env.PAGES,
    })
    if (entry instanceof Response) return entry
    const throne = await this.ready()
    const { url } = entry
    const doc = /^\/ws\/docs\/([^/]+)$/.exec(url.pathname)?.[1]
    if (doc !== undefined) {
      if (request.headers.get("upgrade")?.toLowerCase() !== "websocket")
        return new Response("expected a websocket", { status: 400 })
      if (askerOf(url) !== "person")
        return new Response("a doc is edited live on throne's page alone", { status: 403 })
      return this.socket(throne.sockets, decodeURIComponent(doc))
    }
    return throne.handle(entry)
  }

  /** A doc's live editing: throne's own rules over a WebSocket of this object's. */
  private socket(sockets: DocSockets, doc: string): Response {
    const { 0: client, 1: server } = new WebSocketPair()
    server.accept()
    server.binaryType = "arraybuffer"
    const data: DocSocketData = { doc, caller: "owner" }
    const peer = {
      data,
      send: (message: string | Uint8Array) => server.send(message as string),
      close: (code?: number, reason?: string) => server.close(code, reason),
    }
    this.open.add(server)
    void sockets.open(peer)
    server.addEventListener("message", ({ data: said }) => {
      // The person's own typing goes on a little beyond the limit, and a refusal is told to them.
      void writing("person", () =>
        sockets.message(
          peer,
          typeof said === "string" ? said : Buffer.from(said as unknown as ArrayBuffer),
        ),
      )
    })
    server.addEventListener("close", () => {
      this.open.delete(server)
      void sockets.close(peer)
    })
    server.addEventListener("error", () => void sockets.close(peer))
    return new Response(null, { status: 101, webSocket: client })
  }
}
