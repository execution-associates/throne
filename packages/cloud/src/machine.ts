// A cloud machine: throne's own stores, actions and MCP server over a Durable Object's SQLite. It
// is one account's alone, in an isolate of its own (guard.ts), as throne is one person's: what its
// modules keep in memory (a secret's reader, a cache) is that person's. It is given its own sealing
// key, and nothing of any other machine.
import { DurableObject } from "cloudflare:workers"
import type { Db } from "@throne/chat-server/pg"
import type { ThroneAction } from "../../server/src/actions.ts"
import { actionTools } from "../../server/src/actions.ts"
import { agentAskTools, serveAgentAsks } from "../../server/src/agent-asks-http.ts"
import { AgentSecrets } from "../../server/src/agent-secrets.ts"
import { agentSecretActions } from "../../server/src/api-agent-secrets.ts"
import { calendarActions } from "../../server/src/api-calendar.ts"
import { docActions } from "../../server/src/api-docs.ts"
import { toolsFor } from "../../server/src/api-server-settings.ts"
import { readCalendar, writeCalendar } from "../../server/src/calendar.ts"
import { ownerAccess } from "../../server/src/doc-access.ts"
import { type DocSocketData, DocSockets } from "../../server/src/docs-socket.ts"
import { DocStore } from "../../server/src/docs.ts"
import { gatewayContext } from "../../server/src/gateway/http.ts"
import { owner } from "../../server/src/gateway/registry.ts"
import { type Admitted, actionRoutes, httpHandler, route } from "../../server/src/http.ts"
import { serveJobUi } from "../../server/src/jobs/ui.ts"
import { libraryActions } from "../../server/src/library.ts"
import { logActions } from "../../server/src/log/actions.ts"
import { EventLog } from "../../server/src/log/log.ts"
import { serveMcp } from "../../server/src/mcp.ts"
import { Sealer } from "../../server/src/sealer.ts"
import { Agents } from "./agents/agents.ts"
import type { AgentHost } from "./agents/host.ts"
import { Chores } from "./chores.ts"
import { opened } from "./db/sqlite.ts"
import type { Host } from "./jobs/host.ts"
import { Jobs } from "./jobs/jobs.ts"
import "./thread.ts"

export interface Env {
  /** What this machine seals its secrets with: 32 bytes, in base64. */
  readonly SEALING_KEY: string
  /** Its own id, by which a webhook's address names it. */
  readonly MACHINE: string
  /** What it cannot do itself: its alarm, and the isolates its jobs run in. */
  readonly HOST: Host
  /** The same for its agents: models, public pages, programs, and the pages that are open. */
  readonly AGENTS: AgentHost
}

const missing = () => Response.json({ error: "not found" }, { status: 404 })

/** Whoever the site speaks for: the owner, from elsewhere. */
const theirs = { ...owner, access: true as const }
/** What a page says of itself: no other page has anything to read for it. */
const silent = /^\/api\/(debug\/|appearance\/scheme$|agent-asks\/viewed$)/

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
    const db = await opened(this.ctx.storage)
    const actions = await this.actionsOver(db)
    const jobs = this.jobs!
    const agents = this.agents!
    const { asks } = agents
    const tools = [
      ...toolsFor("access", actionTools(agents.offered(actions))),
      ...agentAskTools(asks, () => ({ address: "", title: "claude.ai" })).map((tool) =>
        /^(get|list)_/.test(tool.name)
          ? tool
          : { ...tool, run: (args: Record<string, unknown>) => jobs.asking(() => tool.run(args)) },
      ),
    ]
    const { routes } = actionRoutes("access", actions, (_entry, run) => run())
    const app = httpHandler([
      route("/mcp", ({ request }) => serveMcp(request, tools)),
      ...routes,
      route("/api/jobs/:name/ui", ({ request }, { name }) =>
        serveJobUi(request, jobs.store, name ?? ""),
      ),
      route("/hooks/jobs/:trigger", ({ request }, { trigger }) =>
        jobs.hook(request, trigger ?? ""),
      ),
      route("/api/agent-asks/*", async ({ request, url }) => {
        const answer = async () => (await serveAgentAsks(request, url, asks)) ?? missing()
        return request.method === "GET" ? answer() : jobs.asking(answer)
      }),
      route("/*", missing),
    ])
    await jobs.begin()
    await agents.begin()
    return {
      actions,
      jobs,
      agents,
      handle: async (entry) => {
        // What comes through /mcp is a client's. That the rest is the person's own is the site's word.
        const person = entry.url.pathname.startsWith("/api/")
        const answer = await agents.said(person, () =>
          gatewayContext.run(theirs, async () => app(entry)),
        )
        if (entry.request.method !== "GET" && !silent.test(entry.url.pathname)) agents.moved()
        return answer
      },
      sockets: new DocSockets(this.docs!, ownerAccess),
    }
  }

  private docs: DocStore | undefined
  private jobs: Jobs | undefined
  private agents: Agents | undefined

  private async actionsOver(db: Db): Promise<ReadonlyArray<ThroneAction>> {
    const sealer = new Sealer(() => Buffer.from(this.env.SEALING_KEY, "base64"))
    const secrets = new AgentSecrets(db, undefined, undefined, undefined, sealer)
    // What the log must never keep, read again each time a secret changes.
    const log = new EventLog(db)
    const docs = (this.docs = new DocStore(db, { writer: true }))
    const jobs = (this.jobs = new Jobs({
      db,
      sealer,
      secrets,
      log,
      host: this.env.HOST,
      machine: this.env.MACHINE,
      hold: (work) => this.ctx.waitUntil(work),
      createAgent: (asked, run) => agents.start(asked, run),
      began: (run) => agents.began(run),
      agentIdle: (address) => agents.idle(address),
      chores: new Chores(db, log, () => agents),
    }))
    const agents: Agents = (this.agents = await Agents.open({
      db,
      log,
      secrets,
      sealer,
      net: this.env.AGENTS,
      changing: (work) => jobs.changing(work),
      asking: (work) => jobs.asking(work),
      hold: (work) => this.ctx.waitUntil(work),
      idle: (agent) => jobs.happened("agent_idle", agent),
      actions: () => actions,
    }))
    const actions: ReadonlyArray<ThroneAction> = [
      ...agents.actions,
      ...jobs.actions,
      ...logActions(log),
      ...calendarActions({
        settings: () => readCalendar(db),
        save: (settings) => writeCalendar(db, settings),
      }),
      ...agentSecretActions({
        secrets,
        sessionOf: async () => undefined,
        unmask: async () => {},
        caller: () => "owner",
        usedBy: async () => new Map(),
        changed: async () => {},
      }),
      ...docActions({ docs, access: ownerAccess, caller: () => "owner" }),
      ...libraryActions(db, async () => {}),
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

  override async fetch(request: Request): Promise<Response> {
    const throne = await this.ready()
    const url = new URL(request.url)
    const doc = /^\/ws\/docs\/([^/]+)$/.exec(url.pathname)?.[1]
    if (doc !== undefined) {
      if (request.headers.get("upgrade")?.toLowerCase() !== "websocket")
        return new Response("expected a websocket", { status: 400 })
      return this.socket(throne.sockets, decodeURIComponent(doc))
    }
    return throne.handle({ request, url, caller: { email: "", commonName: "" }, link: true })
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
      void sockets.message(
        peer,
        typeof said === "string" ? said : Buffer.from(said as unknown as ArrayBuffer),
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
