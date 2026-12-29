// A cloud machine: throne's own stores, actions and MCP server over a Durable Object's SQLite. It
// is one account's alone, in an isolate of its own (guard.ts), as throne is one person's: what its
// modules keep in memory (a secret's reader, a cache) is that person's. It is given its own sealing
// key, and nothing of any other machine.
import { DurableObject } from "cloudflare:workers"
import type { Db } from "@throne/chat-server/pg"
import type { ThroneAction } from "../../server/src/actions.ts"
import { actionTools } from "../../server/src/actions.ts"
import { agentAskTools, serveAgentAsks } from "../../server/src/agent-asks-http.ts"
import { calendarActions } from "../../server/src/api-calendar.ts"
import { docActions } from "../../server/src/api-docs.ts"
import { toolsFor } from "../../server/src/api-server-settings.ts"
import { readCalendar, writeCalendar } from "../../server/src/calendar.ts"
import { ownerAccess } from "../../server/src/doc-access.ts"
import { type DocSocketData, DocSockets } from "../../server/src/docs-socket.ts"
import { DocStore } from "../../server/src/docs.ts"
import { gatewayInstructions } from "../../server/src/gateway/actions.ts"
import { type Admitted, actionRoutes, httpHandler, route } from "../../server/src/http.ts"
import { serveJobUi } from "../../server/src/jobs/ui.ts"
import { logActions } from "../../server/src/log/actions.ts"
import { serveMcp } from "../../server/src/mcp.ts"
import { pinActions, Pins } from "../../server/src/pins.ts"
import { Sealer } from "../../server/src/sealer.ts"
import { asClient } from "./apps/secrets.ts"
import { asked } from "./ask.ts"
import { opened } from "./db/sqlite.ts"
import type { Host } from "./jobs/host.ts"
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
  /** What it cannot do itself: its alarm, and the isolates its jobs run in. */
  readonly HOST: Host
}

const missing = () => Response.json({ error: "not found" }, { status: 404 })

/** Throne as it stands once its database is open. */
interface Throne {
  readonly actions: ReadonlyArray<ThroneAction>
  readonly handle: (entry: Admitted) => Promise<Response>
  readonly sockets: DocSockets
  readonly jobs: Jobs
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
    const actions = this.actionsOver(db)
    await this.parts.begin()
    const asks = {
      asks: this.parts.asks,
      filed: this.parts.filed,
      terminals: () => [],
      pushes: () => false,
    }
    const jobs = this.jobs!
    const tools = this.parts.secrets.hidden([
      ...toolsFor("access", actionTools(actions)),
      ...agentAskTools(asks, () => ({ address: "", title: "claude.ai" })).map((tool) =>
        /^(get|list)_/.test(tool.name)
          ? tool
          : {
              ...tool,
              run: (args: Record<string, unknown>) => this.parts.answering(() => tool.run(args)),
            },
      ),
    ])
    const { routes } = actionRoutes("access", actions, (_entry, run) => this.parts.asking(run))
    const app = httpHandler([
      route("/mcp", ({ request }) =>
        asClient(() =>
          serveMcp(request, tools, () => gatewayInstructions(this.parts.apps.gateway)),
        ),
      ),
      ...routes,
      ...this.parts.routes,
      route("/api/jobs/:name/ui", ({ request }, { name }) =>
        serveJobUi(request, jobs.store, name ?? ""),
      ),
      route("/hooks/jobs/:trigger", ({ request }, { trigger }) =>
        jobs.hook(request, trigger ?? ""),
      ),
      route("/api/agent-asks/*", async ({ request, url }) => {
        const answer = async () => (await serveAgentAsks(request, url, asks)) ?? missing()
        return request.method === "GET" ? answer() : this.parts.answering(answer)
      }),
      route("/*", missing),
    ])
    await jobs.begin()
    return {
      actions,
      jobs,
      handle: (entry) => this.parts.asking(async () => app(entry)),
      sockets: new DocSockets(this.docs!, ownerAccess),
    }
  }

  private docs: DocStore | undefined
  private jobs: Jobs | undefined
  private parts!: Parts

  private actionsOver(db: Db): ReadonlyArray<ThroneAction> {
    const sealer = new Sealer(() => Buffer.from(this.env.SEALING_KEY, "base64"))
    this.parts = parts({
      db,
      sealer,
      machine: this.env.MACHINE,
      site: this.env.SITE,
      host: this.env.HOST,
      hold: (work) => this.ctx.waitUntil(work),
      jobs: () => this.jobs!,
    })
    const { log, secrets } = this.parts
    const docs = (this.docs = new DocStore(db, { writer: true }))
    this.jobs = new Jobs({
      db,
      sealer,
      secrets: secrets.secrets,
      log,
      beside: this.parts.beside,
      host: this.env.HOST,
      machine: this.env.MACHINE,
      hold: (work) => this.ctx.waitUntil(work),
      chores: this.parts.chores,
    })
    return [
      ...this.jobs.actions,
      ...logActions(log),
      ...pinActions({
        pins: new Pins(db),
        live: () => false,
        bots: () => [],
        gone: () => () => true,
      }),
      ...calendarActions({
        settings: () => readCalendar(db),
        save: (settings) => writeCalendar(db, settings),
      }),
      ...secrets.actions(() => this.jobs!.using()),
      ...docActions({ docs, access: ownerAccess, caller: () => "owner" }),
      ...this.parts.actions,
    ]
  }

  /** The guard's alarm: whatever is due. */
  async tick(): Promise<void> {
    await (await this.ready()).jobs.tick()
  }

  override async fetch(request: Request): Promise<Response> {
    const entry = asked(request, { machine: this.env.MACHINE, site: this.env.SITE })
    if (entry instanceof Response) return entry
    const throne = await this.ready()
    const { url } = entry
    const doc = /^\/ws\/docs\/([^/]+)$/.exec(url.pathname)?.[1]
    if (doc !== undefined) {
      if (request.headers.get("upgrade")?.toLowerCase() !== "websocket")
        return new Response("expected a websocket", { status: 400 })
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
    void sockets.open(peer)
    server.addEventListener("message", ({ data: said }) => {
      void sockets.message(
        peer,
        typeof said === "string" ? said : Buffer.from(said as unknown as ArrayBuffer),
      )
    })
    server.addEventListener("close", () => void sockets.close(peer))
    server.addEventListener("error", () => void sockets.close(peer))
    return new Response(null, { status: 101, webSocket: client })
  }
}
