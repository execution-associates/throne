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
import { toolsFor } from "../../server/src/api-server-settings.ts"
import { readCalendar, writeCalendar } from "../../server/src/calendar.ts"
import { ownerAccess } from "../../server/src/doc-access.ts"
import { type DocSocketData, DocSockets } from "../../server/src/docs-socket.ts"
import { DocStore } from "../../server/src/docs.ts"
import { type Admitted, actionRoutes, httpHandler, route } from "../../server/src/http.ts"
import { libraryActions } from "../../server/src/library.ts"
import { logActions } from "../../server/src/log/actions.ts"
import { EventLog } from "../../server/src/log/log.ts"
import { serveMcp } from "../../server/src/mcp.ts"
import { pinActions, Pins } from "../../server/src/pins.ts"
import { Sealer } from "../../server/src/sealer.ts"
import { opened } from "./db/sqlite.ts"
import "./thread.ts"

export interface Env {
  /** What this machine seals its secrets with: 32 bytes, in base64. */
  readonly SEALING_KEY: string
}

const missing = () => Response.json({ error: "not found" }, { status: 404 })

/** Throne as it stands once its database is open. */
interface Throne {
  readonly actions: ReadonlyArray<ThroneAction>
  readonly handle: (entry: Admitted) => Promise<Response>
  readonly sockets: DocSockets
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
    const tools = [
      ...toolsFor("access", actionTools(actions)),
      ...agentAskTools(asks, () => ({ address: "", title: "claude.ai" })),
    ]
    const { routes } = actionRoutes("access", actions, (_entry, run) => run())
    const app = httpHandler([
      route("/mcp", ({ request }) => serveMcp(request, tools)),
      ...routes,
      route(
        "/api/agent-asks/*",
        async ({ request, url }) => (await serveAgentAsks(request, url, asks)) ?? missing(),
      ),
      route("/*", missing),
    ])
    return {
      actions,
      handle: (entry) => Promise.resolve(app(entry)),
      sockets: new DocSockets(this.docs!, ownerAccess),
    }
  }

  private docs: DocStore | undefined

  private actionsOver(db: Db): ReadonlyArray<ThroneAction> {
    const sealer = new Sealer(() => Buffer.from(this.env.SEALING_KEY, "base64"))
    const secrets = new AgentSecrets(db, undefined, undefined, undefined, sealer)
    // What the log must never keep, read again each time a secret changes.
    const log = new EventLog(db)
    const docs = (this.docs = new DocStore(db, { writer: true }))
    return [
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
