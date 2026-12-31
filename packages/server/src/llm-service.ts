import { agentMachine } from "./agent-machine.ts"
// Throne's model gateway in a process of its own: `throne llm`, under
// throne-llm.service. Sessions on a gateway model, and the subagents the mod
// routes to one (an Astra reviewer), talk to it straight, so a throne restart
// or deploy never cuts a reply off. infra/deploy.ts restarts it only when
// the gateway's own code changed.
//
// Throne sends sessions here while it answers, and to the gateway it still
// serves itself at /llm when it does not (a host without the unit, the unit
// down): both read the same providers from the same database.
import { createHash } from "node:crypto"
import { chmodSync, mkdirSync, rmSync } from "node:fs"
import { dirname, join } from "node:path"
import { refuse } from "./guard.ts"
import { AgentSecrets } from "./agent-secrets.ts"
import { fileSealer } from "./sealer-file.ts"
import { useOnePasswordCli } from "./onepassword-cli.ts"
import { serveLlm } from "./llm/gateway.ts"
import { MaskBook, maskFile, maskSealer } from "./mask-book.ts"
import { masksWaitMs, rulesOf } from "./tap-proxy.ts"
import { schemaReady } from "./schema.ts"
import { readKeptSecrets } from "./secrets.ts"
import { startSettings } from "./server-settings.ts"
import { databaseUrl, openStore, stateDir } from "./store.ts"

/** Its loopback port: `THRONE_LLM_PORT`, else this. */
export const defaultLlmPort = 8381

/**
 * What its /healthz answers: its name and which database it reads, so throne
 * never sends sessions to another server on the port, nor to a gateway of
 * another throne's (another THRONE_DATABASE_URL) with that throne's keys.
 */
export const llmHealth = (url: string | undefined = databaseUrl()): string =>
  `throne-llm ${createHash("sha256")
    .update(url ?? "")
    .digest("hex")
    .slice(0, 16)}`

export const llmServiceUrl = (): string =>
  `http://127.0.0.1:${Number(process.env.THRONE_LLM_PORT ?? defaultLlmPort)}`

/** Where throne tells the gateway's process what to hide. */
export const llmSocket = () => join(stateDir(), "llm.sock")

/** The socket's one address: which masks are held, and new ones. Their values are never answered. */
export const serveMasks = (socket: string, book: MaskBook) => {
  let generation: string | null = null
  mkdirSync(dirname(socket), { recursive: true, mode: 0o700 })
  rmSync(socket, { force: true })
  const server = Bun.serve({
    unix: socket,
    fetch: async (request) => {
      if (request.method === "PUT") {
        const given = rulesOf(await request.json().catch(() => undefined))
        if (!given) return new Response("bad masks", { status: 400 })
        book.set(given.masks, given.unmasked)
        generation = given.generation
      }
      return Response.json({ generation })
    },
  })
  chmodSync(socket, 0o600)
  return server
}

/**
 * Until throne has made the tables this reads: on a new machine, and at a release that adds some,
 * both start at once, and only throne makes them.
 */
export const untilTables = async (ready: () => Promise<boolean>, everyMs = 250): Promise<void> => {
  if (await ready()) return
  console.log("throne llm: waiting for throne to make its tables")
  while (!(await ready())) await Bun.sleep(everyMs)
}

/** Keep the mask socket and database available to requests already streaming. */
export function drainLlmOnTerm(server: Bun.Server<undefined>, timeoutMs = 30_000) {
  let draining = false
  process.on("SIGTERM", () => {
    if (draining) return
    draining = true
    setTimeout(() => process.exit(0), timeoutMs)
    // Idle keep-alive sockets have no reply to finish.
    server.closeIdleConnections()
    void server.stop(false).then(() => process.exit(0))
  })
}

export async function runLlm(): Promise<void> {
  // A reader beside the throne that owns the database, as a dev server is.
  const store = await openStore({ owner: false }).catch((error: unknown) => {
    console.error(`throne llm: ${error instanceof Error ? error.message : error}`)
    process.exit(1)
  })
  await untilTables(() => schemaReady(store))
  // The settings it reads (THRONE_LLM_LOG, THRONE_LLM_CAPTURE, env: keys) are the
  // database's, read again each minute: Settings changes them while throne runs.
  await startSettings(store, process.env, false)
  setInterval(() => void startSettings(store, process.env, false).catch(() => undefined), 60_000)
  // A provider connected in the setup has its key among the secrets kept for agents.
  useOnePasswordCli()
  const secrets = new AgentSecrets(
    store,
    undefined,
    undefined,
    undefined,
    fileSealer(join(stateDir(), "alert-secrets.key")),
  )
  readKeptSecrets((name) => secrets.one(name, "throne's model gateway"))
  // What to hide from the models, from throne over a socket of its own, as the tap is told.
  const book = new MaskBook({ file: maskFile(), sealer: maskSealer() }, masksWaitMs)
  serveMasks(llmSocket(), book)
  const health = llmHealth()
  const port = Number(process.env.THRONE_LLM_PORT ?? defaultLlmPort)
  const unix = agentMachine ? join(stateDir(), "models.sock") : undefined
  if (unix) rmSync(unix, { force: true })
  const server = Bun.serve({
    ...(unix ? { unix } : { hostname: "127.0.0.1", port, idleTimeout: 0 }),
    // A reply may stream for as long as a model takes; the gateway pings it.
    fetch(request, server) {
      if (unix) server.timeout(request, 0)
      // The local guard throne's own listener runs first: this machine's names
      // only, and no request a browser sends from another site.
      const refusal = refuse(request, true)
      if (refusal) return refusal
      const path = new URL(request.url).pathname
      if (path === "/healthz") return new Response(health)
      if (path.startsWith("/llm/")) return serveLlm(request, path.slice(4), { db: store, book })
      return new Response("not found", { status: 404 })
    },
  })
  drainLlmOnTerm(server)
  console.log(`throne llm: the model gateway on ${llmServiceUrl()}/llm`)
  // The listener keeps the process alive; main.ts goes no further.
  await new Promise(() => {})
}

/**
 * Whether `throne llm` answers on this machine, checked now and then. Until the
 * first check, and whenever one fails, sessions go to throne's own /llm.
 */
export class LlmService {
  private up = false
  constructor(
    readonly url: string = llmServiceUrl(),
    private readonly fetchFn: typeof fetch = fetch,
    /** The answer of a gateway on this throne's database. */
    private readonly expected: string = llmHealth(),
  ) {}

  async check(): Promise<boolean> {
    try {
      const answer = await this.fetchFn(`${this.url}/healthz`, {
        signal: AbortSignal.timeout(1000),
      })
      this.up = answer.ok && (await answer.text()) === this.expected
    } catch {
      this.up = false
    }
    return this.up
  }

  /** Checks every `everyMs` from now on. */
  watch(everyMs = 5000): void {
    setInterval(() => void this.check(), everyMs).unref()
  }

  /** The service's address while it answers. */
  current(): string | undefined {
    return this.up ? this.url : undefined
  }
}

/** The gateway a session on this machine is pointed at: the service's while it answers, else throne's own. */
export const sessionGateway = (
  own: string | undefined,
  service: string | undefined,
): string | undefined => (own === undefined ? undefined : service ? `${service}/llm` : own)
