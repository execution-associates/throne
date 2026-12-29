// A cloud machine: throne's own stores, actions and MCP server over a Durable Object's SQLite. It
// is one account's alone, in an isolate of its own (guard.ts), as throne is one person's: what its
// modules keep in memory (a secret's reader, a cache) is that person's. It is given its own sealing
// key, and nothing of any other machine.
import { DurableObject } from "cloudflare:workers"
import type { Db } from "@throne/chat-server/pg"
import type { ThroneAction } from "../../server/src/actions.ts"
import { actionTools } from "../../server/src/actions.ts"
import { agentAskTools, serveAgentAsks } from "../../server/src/agent-asks-http.ts"
import { AgentAsks } from "../../server/src/agent-asks.ts"
import { AgentSecrets } from "../../server/src/agent-secrets.ts"
import { agentSecretActions } from "../../server/src/api-agent-secrets.ts"
import { calendarActions } from "../../server/src/api-calendar.ts"
import { docActions } from "../../server/src/api-docs.ts"
import { refusedOffLocal, toolsFor } from "../../server/src/api-server-settings.ts"
import { readCalendar, writeCalendar } from "../../server/src/calendar.ts"
import { ownerAccess } from "../../server/src/doc-access.ts"
import { type DocSocketData, DocSockets } from "../../server/src/docs-socket.ts"
import { DocStore } from "../../server/src/docs.ts"
import { type Admitted, actionRoutes, httpHandler, route } from "../../server/src/http.ts"
import { serveJobUi } from "../../server/src/jobs/ui.ts"
import { libraryActions } from "../../server/src/library.ts"
import { logActions } from "../../server/src/log/actions.ts"
import { EventLog } from "../../server/src/log/log.ts"
import { serveMcp } from "../../server/src/mcp.ts"
import { pinActions, Pins } from "../../server/src/pins.ts"
import { Sealer } from "../../server/src/sealer.ts"
import { Chores } from "./chores.ts"
import { opened } from "./db/sqlite.ts"
import { asFile, everythingOf } from "./export.ts"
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
    const asks = {
      asks: new AgentAsks(db),
      terminals: () => [],
      pushes: () => false,
    }
    const jobs = this.jobs!
    const tools = [
      ...toolsFor("access", actionTools(actions)),
      ...agentAskTools(asks, () => ({ address: "", title: "claude.ai" })).map((tool) =>
        /^(get|list)_/.test(tool.name)
          ? tool
          : { ...tool, run: (args: Record<string, unknown>) => jobs.asking(() => tool.run(args)) },
      ),
    ]
    const { routes } = actionRoutes("access", actions, (_entry, run) => run())
    // What there is here, by the action's method and path: the page offers no more than that.
    const offers = actions
      // Not what it refuses whoever asks from here: the log's settings are its own shell's.
      .filter((one) => !refusedOffLocal("access", one.name) && !one.path.startsWith("log/settings"))
      .map((one) => `${one.method} ${one.path}`)
    const app = httpHandler([
      route("/api/offers", () => Response.json({ offers })),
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
    return {
      actions,
      jobs,
      handle: (entry) => Promise.resolve(app(entry)),
      sockets: new DocSockets(this.docs!, ownerAccess),
    }
  }

  private docs: DocStore | undefined
  private jobs: Jobs | undefined

  private actionsOver(db: Db): ReadonlyArray<ThroneAction> {
    const sealer = new Sealer(() => Buffer.from(this.env.SEALING_KEY, "base64"))
    const secrets = new AgentSecrets(db, undefined, undefined, undefined, sealer)
    // What the log must never keep, read again each time a secret changes.
    const log = new EventLog(db)
    const docs = (this.docs = new DocStore(db, { writer: true }))
    this.jobs = new Jobs({
      db,
      sealer,
      secrets,
      log,
      host: this.env.HOST,
      machine: this.env.MACHINE,
      hold: (work) => this.ctx.waitUntil(work),
      chores: new Chores(db, log),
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
  }

  /** The guard's alarm: whatever is due. */
  async tick(): Promise<void> {
    await (await this.ready()).jobs.tick()
  }

  /** All that is kept here, for its person to take away. */
  async everything(): Promise<Response> {
    await this.ready()
    return asFile(everythingOf(this.ctx.storage, this.docs!))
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
