// `throne tap`: the proxy a Claude Code agent throne starts sends its traffic
// through (HTTPS_PROXY), so its Chat can stream (tap.ts). It is its own
// process under its own unit (deploy/host/throne-tap.service.in), so a throne
// restart or deploy never cuts an agent's reply or its network.
//
// Claude Code's base URL stays Anthropic's: under any other its feature
// flags, and with them Remote Control, are off. Instead:
//
// - CONNECT to api.anthropic.com:443 is decrypted, with a certificate from
//   throne's own authority, which may sign for api.anthropic.com and nothing
//   else (an X.509 name constraint). Only agents throne starts trust it
//   (NODE_EXTRA_CA_CERTS); its key never leaves this folder.
//   Voice uses a WebSocket for simultaneous audio and transcripts. Only
//   that path may upgrade, so other requests go through the HTTP tap.
// - CONNECT to a host the person allow-listed for a network secret (Settings
//   › Server, network-secrets.ts) is decrypted too, with a certificate from
//   that host's own authority, which may sign for that one name. Its requests
//   go on to the host with the rule's header set to the credential throne
//   handed the tap (tap-inject.ts). Agents and bots trust these authorities
//   through one file, trust.pem, which holds api.anthropic.com's and every
//   allow-listed host's.
// - CONNECT anywhere else is a tunnel: bytes both ways, never read.
// - A plain http:// request (absolute-form) is passed on as it came.
//
// On a machine with two accounts it keeps the sessions to what they could do
// without it (tap-split.ts).
//
// It listens on loopback only. throne reads it on a socket in its state folder
// (tap.sock): whether it is up, and each session's live events; and hands it
// the network secrets' rules there, credentials included, kept in memory only.
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { join } from "node:path"
import type { Socket } from "bun"
import { agentMachine } from "./agent-machine.ts"
import {
  connectInTurn,
  Full,
  type Limits,
  remoteAddresses,
  Room,
  splitLimits,
  type TapSplit,
} from "./tap-split.ts"
import { throneVersion } from "./version.ts"
import { stateDir } from "./store.ts"
import { MaskBook, maskFile, maskSealer, unpackedLimit } from "./mask-book.ts"
import { Tap } from "./tap.ts"
import { upgradeVoice, voiceSockets } from "./tap-voice.ts"
import { anthropicHost, forwardInjected, rulesByHost, type TapRule } from "./tap-inject.ts"

/** The proxy's loopback port: `THRONE_TAP_PORT`, else this. */
export const defaultTapPort = 8380

/** `THRONE_TAP_DIR`: a dev server's own tap, beside production's (scripts/dev.ts `--tap`). */
export const tapDir = () => process.env.THRONE_TAP_DIR || join(stateDir(), "tap")
/** The socket throne reads the tap on. */
export const tapSocket = () => join(tapDir(), "tap.sock")

/**
 * What the tap says of itself: where agents reach it, the authorities they
 * trust (`ca`, for NODE_EXTRA_CA_CERTS), and, while any host is allow-listed,
 * the system's authorities with throne's (`bundle`, for clients that take one
 * file in place of the system's). `hosts` are the allow-listed hosts it
 * decrypts, and `generation` names the rules throne last handed it.
 */
export interface TapStatus {
  readonly proxy: string
  readonly ca: string
  readonly bundle?: string
  readonly hosts?: ReadonlyArray<string>
  readonly generation?: string | null
}

const anthropic = anthropicHost
/** A leaf certificate is made again this long before it runs out. */
const renewMs = 30 * 24 * 3600_000

const openssl = (args: ReadonlyArray<string>) => {
  const run = Bun.spawnSync(["openssl", ...args], { stdout: "pipe", stderr: "pipe" })
  if (run.exitCode !== 0) {
    throw new Error(`openssl ${args[0]}: ${run.stderr.toString().trim().split("\n").at(-1)}`)
  }
  return run.stdout.toString()
}

/**
 * An authority and `host`'s certificate from it, made on the first start and
 * the leaf again before it runs out. The authority may sign for that host
 * only, and is no use for any other name: api.anthropic.com's (in the tap's
 * own folder) as it always was; an allow-listed host's (in hosts/<host>) also
 * refuses the names under it, so it is exactly that host.
 */
export function ensureCertificates(
  dir: string,
  host: string = anthropic,
): { ca: string; cert: string; key: string } {
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  chmodSync(dir, 0o700)
  const path = (name: string) => join(dir, name)
  const config = path("openssl.cnf")
  writeFileSync(
    config,
    [
      "[req]",
      "distinguished_name=dn",
      "prompt=no",
      "[dn]",
      host === anthropic ? "CN=throne tap" : `CN=throne tap for ${host}`,
      "[ca]",
      "basicConstraints=critical,CA:TRUE,pathlen:0",
      "keyUsage=critical,keyCertSign,cRLSign",
      host === anthropic
        ? `nameConstraints=critical,permitted;DNS:${anthropic}`
        : `nameConstraints=critical,permitted;DNS:${host},excluded;DNS:.${host}`,
      "subjectKeyIdentifier=hash",
      "[leaf]",
      "basicConstraints=critical,CA:FALSE",
      "keyUsage=critical,digitalSignature,keyEncipherment",
      "extendedKeyUsage=serverAuth",
      `subjectAltName=DNS:${host}`,
      "",
    ].join("\n"),
  )
  const ec = ["-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:P-256", "-nodes"]
  if (!existsSync(path("ca.crt")) || !existsSync(path("ca.key"))) {
    rmSync(path("leaf.crt"), { force: true })
    openssl(
      ["req", "-x509", ...ec, "-keyout", path("ca.key"), "-out", path("ca.crt")].concat([
        "-days",
        "3650",
        "-config",
        config,
        "-extensions",
        "ca",
      ]),
    )
  }
  const leafFresh = () => {
    if (!existsSync(path("leaf.crt")) || !existsSync(path("leaf.key"))) return false
    const end = openssl(["x509", "-in", path("leaf.crt"), "-noout", "-enddate"]).split("=")[1]
    return Date.parse(end ?? "") - Date.now() > renewMs
  }
  if (!leafFresh()) {
    openssl(
      ["req", ...ec, "-keyout", path("leaf.key"), "-out", path("leaf.csr")].concat([
        "-subj",
        `/CN=${host}`,
      ]),
    )
    openssl([
      "x509",
      "-req",
      "-in",
      path("leaf.csr"),
      "-CA",
      path("ca.crt"),
      "-CAkey",
      path("ca.key"),
      "-CAcreateserial",
      "-out",
      path("leaf.crt"),
      "-days",
      "365",
      "-extfile",
      config,
      "-extensions",
      "leaf",
    ])
    rmSync(path("leaf.csr"), { force: true })
  }
  for (const key of ["ca.key", "leaf.key"]) chmodSync(path(key), 0o600)
  return { ca: path("ca.crt"), cert: path("leaf.crt"), key: path("leaf.key") }
}

/** Where an allow-listed host's authority is kept. */
export const hostDir = (dir: string, host: string) => join(dir, "hosts", host)

/** The hosts whose authorities are kept in the tap's folder. */
export function keptHosts(dir: string): ReadonlyArray<string> {
  try {
    return readdirSync(join(dir, "hosts")).filter((host) =>
      existsSync(join(hostDir(dir, host), "ca.crt")),
    )
  } catch {
    return []
  }
}

/** The system's own authorities, where this system keeps them in one file. */
const systemBundles = [
  "/etc/ssl/certs/ca-certificates.crt",
  "/etc/pki/tls/certs/ca-bundle.crt",
  "/etc/ssl/ca-bundle.pem",
  "/etc/ssl/cert.pem",
]

/** Writes a file whole, so a client starting meanwhile reads the old one or the new one. */
const replace = (path: string, text: string) => {
  writeFileSync(`${path}.new`, text, { mode: 0o644 })
  renameSync(`${path}.new`, path)
}

/**
 * The files agents and bots are told to trust: trust.pem, throne's
 * authorities (api.anthropic.com's and each allow-listed host's), and, while
 * a host is allow-listed, system-trust.pem, the system's authorities then
 * throne's, for clients (curl, Python, Go) whose setting replaces the system's.
 * That file is never taken away: it is offered to new sessions only while a
 * host is listed, but rewritten from then on, since running ones still read it.
 */
export function writeTrust(
  dir: string,
  hosts: ReadonlyArray<string>,
  system: ReadonlyArray<string> = systemBundles,
  to: string = dir,
): { ca: string; bundle?: string } {
  const pem = (path: string) => {
    const text = readFileSync(path, "utf8")
    return text.endsWith("\n") ? text : `${text}\n`
  }
  const ours =
    pem(join(dir, "ca.crt")) +
    [...hosts]
      .sort()
      .map((host) => pem(join(hostDir(dir, host), "ca.crt")))
      .join("")
  const ca = join(to, "trust.pem")
  replace(ca, ours)
  const bundle = join(to, "system-trust.pem")
  const found = system.find((path) => existsSync(path))
  // Once made it stays, kept up to date: sessions started while a host was
  // listed name it in SSL_CERT_FILE and the rest, and need it for every host.
  if (found !== undefined && (hosts.length > 0 || existsSync(bundle))) {
    replace(bundle, pem(found) + ours)
  }
  return hosts.length > 0 && existsSync(bundle) ? { ca, bundle } : { ca }
}

/** Past this much waiting for one side, the other is not read from until that is taken. */
const queueLimit = 1024 * 1024
/** How long the far side of a client that is gone has to take what is left and close. */
const leftMs = 10_000
/**
 * With two accounts, how long a side may take nothing while the other is not read from. That one
 * may be gone by then: a close is not seen while nothing is read.
 */
const stalledMs = 5 * 60_000

/** One side of a piped pair: what it could not take yet waits for its drain. */
export class Side {
  private queue: Array<Uint8Array> = []
  private queued = 0
  private ending = false
  private ended = false
  /** What is written to this side comes from here. */
  source?: Socket<unknown>
  private stalled?: ReturnType<typeof setTimeout>
  constructor(
    private readonly socket: Socket<unknown>,
    /** Cuts both sides off after so long with nothing taken; without it they wait for good. */
    private readonly stallMs?: number,
  ) {}

  /** The other side is not read from until this one has taken what waits. */
  private wait() {
    clearTimeout(this.stalled)
    this.source?.pause()
    if (this.stallMs === undefined) return
    this.stalled = setTimeout(() => {
      this.socket.terminate()
      this.source?.terminate()
    }, this.stallMs).unref()
  }

  private flow() {
    clearTimeout(this.stalled)
    this.source?.resume()
  }

  write(data: Uint8Array) {
    if (this.ended || this.ending) return
    let rest = data
    if (this.queue.length === 0) {
      const wrote = this.socket.write(data)
      if (wrote >= data.length) return
      rest = data.subarray(Math.max(0, wrote))
    }
    this.queue.push(new Uint8Array(rest))
    this.queued += rest.length
    if (this.queued > queueLimit) this.wait()
  }

  drain() {
    while (this.queue.length > 0 && !this.ended) {
      const next = this.queue[0]!
      const wrote = Math.max(0, this.socket.write(next))
      this.queued -= wrote
      // Whatever was taken, and however little waits by now, it has not stalled.
      if (wrote > 0) this.stalled?.refresh()
      if (wrote < next.length) {
        this.queue[0] = next.subarray(wrote)
        return
      }
      this.queue.shift()
    }
    if (this.ending) this.finish()
    else this.flow()
  }

  /** Ends it, once what waits for it is written. */
  end() {
    this.ending = true
    if (this.queue.length === 0) this.finish()
  }

  /** Ends the far side of a client that is gone, and cuts it off should it not close. */
  abandon() {
    this.end()
    setTimeout(() => this.socket.terminate(), leftMs).unref()
  }

  private finish() {
    if (this.ended) return
    this.ended = true
    clearTimeout(this.stalled)
    // Read again, should it be waiting on the other side, or its end is never seen.
    this.socket.resume()
    this.socket.end()
  }

  /** Its connection is gone: nothing waits for it, and nothing waits on it. */
  gone() {
    this.ended = true
    this.queue = []
    this.queued = 0
    this.flow()
  }
}

class LocalRefused extends Error {}

const full =
  "HTTP/1.1 503 Service Unavailable\r\n\r\nthrone's tap has as many connections as it takes; try again\r\n"

interface Client {
  head: Uint8Array
  /** What arrived before the far side was open. */
  early: Array<Uint8Array>
  waiting: number
  self?: Side
  peer?: Side
  state: "head" | "opening" | "piped" | "closed"
}

/** One connection the tap made: what it says goes to its client, unless it was given up on. */
interface Far {
  client: Socket<Client>
  dropped: boolean
}

const concat = (a: Uint8Array, b: Uint8Array) => {
  const out = new Uint8Array(a.length + b.length)
  out.set(a)
  out.set(b, a.length)
  return out
}

const headEnd = (bytes: Uint8Array) => {
  for (let at = 3; at < bytes.length; at++) {
    if (bytes[at - 3] === 13 && bytes[at - 2] === 10 && bytes[at - 1] === 13 && bytes[at] === 10)
      return at + 1
  }
  return -1
}

/** How the first request on a connection says where it goes. */
export function routeOf(
  head: string,
):
  | { kind: "connect"; host: string; port: number }
  | { kind: "http"; host: string; port: number; head: string }
  | undefined {
  const line = head.slice(0, head.indexOf("\r\n"))
  const connect = /^CONNECT \[?([^\]\s]+?)\]?:(\d{1,5}) HTTP\/1\.[01]$/.exec(line)
  if (connect) return { kind: "connect", host: connect[1]!, port: Number(connect[2]) }
  const plain =
    /^([A-Z]+) http:\/\/([^/\s:]+|\[[^\]\s]+\])(?::(\d{1,5}))?(\/\S*)? (HTTP\/1\.[01])$/.exec(line)
  if (!plain) return undefined
  const host = plain[2]!.replace(/^\[|\]$/g, "")
  // In origin form, and without the proxy's own header.
  const rest = head
    .slice(line.length)
    .split("\r\n")
    .filter((one) => !/^proxy-(connection|authorization):/i.test(one))
    .join("\r\n")
  return {
    kind: "http",
    host,
    port: Number(plain[3] ?? 80),
    head: `${plain[1]} ${plain[4] ?? "/"} ${plain[5]}${rest}`,
  }
}

/** A TLS server of the tap's own, as `Bun.connect` reaches it. */
type Listener = number | string

/** A TLS server on a loopback port, or, on a machine with two accounts, on a socket. */
function listenerAt(socket: string | undefined) {
  if (socket !== undefined) rmSync(socket, { force: true })
  return {
    listen: (socket === undefined ? { hostname: "127.0.0.1", port: 0 } : { unix: socket }) as {
      hostname: string
      port: number
    },
    of: (server: { readonly port?: number | undefined }): Listener => socket ?? server.port ?? 0,
  }
}

/**
 * The allow-listed hosts the tap decrypts: each its own authority and a TLS
 * server on loopback with that host's certificate, whose requests go on with
 * the host's rules (tap-inject.ts). The rules, credentials and all, live
 * here in memory only; throne hands them over again whenever the tap's
 * generation is not its own (a restart, a change in Settings).
 */
export class NetworkHosts {
  private rules: ReadonlyMap<string, ReadonlyArray<TapRule>> = new Map()
  private readonly servers = new Map<
    string,
    { server: Bun.Server<undefined>; at: Listener; cert: string }
  >()
  private served = 0
  generation: string | null = null
  trust: { ca: string; bundle?: string }

  constructor(
    private readonly dir: string,
    private readonly system?: ReadonlyArray<string>,
    /** Where a host's requests go; a test points it elsewhere. */
    private readonly origin?: (host: string) => string,
    private readonly split?: TapSplit,
    private readonly bodies?: Room,
  ) {
    // Until throne hands the rules over, the authorities kept from before are
    // trusted and nothing is decrypted: those hosts are tunnels meanwhile.
    this.trust = this.write(keptHosts(dir))
  }

  private write(hosts: ReadonlyArray<string>) {
    return writeTrust(this.dir, hosts, this.system, this.split?.trust)
  }

  /** The hosts decrypted now. */
  hosts(): ReadonlyArray<string> {
    return [...this.servers.keys()].sort()
  }

  /**
   * The loopback port (or socket) a CONNECT to `host`:443 is decrypted on, or undefined to tunnel it. One that
   * a rule names and that could not be served is tried again, and throws: a request to it would
   * go on without its credential.
   */
  portOf(host: string): Listener | undefined {
    const name = host.toLowerCase()
    if (!this.servers.has(name) && this.rules.has(name)) {
      this.serve(name)
      this.trust = this.write(this.hosts())
    }
    return this.servers.get(name)?.at
  }

  /** Serves one host with a certificate of its own, in place of what served it with an older one. */
  private serve(host: string): void {
    const certs = ensureCertificates(hostDir(this.dir, host), host)
    const cert = readFileSync(certs.cert, "utf8")
    const held = this.servers.get(host)
    if (held?.cert === cert) return
    const at = listenerAt(this.split && join(this.dir, `host-${++this.served}.sock`))
    const server = Bun.serve({
      ...at.listen,
      // An API may stream its answer for as long as it likes.
      idleTimeout: 0,
      tls: { cert, key: readFileSync(certs.key) },
      fetch: (request) =>
        forwardInjected(
          request,
          host,
          this.rules.get(host) ?? [],
          this.origin?.(host),
          this.bodies,
        ),
    })
    held?.server.stop(true)
    this.servers.set(host, { server, at: at.of(server), cert })
  }

  /**
   * Takes throne's rules: a host no rule names any more loses its authority, its key with it. One
   * host whose certificate cannot be made holds up none of the others, nor the sessions that
   * start through the tap: it alone is refused until it can be (`portOf`).
   */
  apply(generation: string, given: ReadonlyArray<TapRule>): void {
    this.rules = rulesByHost(given)
    this.generation = generation
    for (const [host, held] of this.servers) {
      if (this.rules.has(host)) continue
      held.server.stop(true)
      this.servers.delete(host)
    }
    for (const host of this.rules.keys()) {
      try {
        mkdirSync(join(this.dir, "hosts"), { recursive: true, mode: 0o700 })
        this.serve(host)
      } catch (error) {
        console.log(
          `throne tap: ${host} is not served: ${error instanceof Error ? error.message : error}`,
        )
      }
    }
    for (const host of keptHosts(this.dir)) {
      if (!this.rules.has(host)) rmSync(hostDir(this.dir, host), { recursive: true, force: true })
    }
    this.trust = this.write(this.hosts())
  }

  stop(): void {
    for (const held of this.servers.values()) held.server.stop(true)
    this.servers.clear()
  }
}

/** The rules throne hands the tap, as it hands them, or undefined when they are not that. */
export function rulesOf(body: unknown):
  | {
      generation: string
      rules: Array<TapRule>
      masks: Array<{ name: string; value: string }>
      unmasked: Record<string, Array<string>>
    }
  | undefined {
  if (typeof body !== "object" || body === null) return undefined
  const { generation, rules, masks, unmasked } = body as {
    generation?: unknown
    rules?: unknown
    masks?: unknown
    unmasked?: unknown
  }
  if (typeof generation !== "string" || generation === "" || !Array.isArray(rules)) return undefined
  const keptMasks: Array<{ name: string; value: string }> = []
  for (const one of Array.isArray(masks) ? (masks as Array<Record<string, unknown>>) : []) {
    if (typeof one?.name !== "string" || typeof one.value !== "string") return undefined
    keptMasks.push({ name: one.name, value: one.value })
  }
  const keptUnmasked: Record<string, Array<string>> = {}
  if (typeof unmasked === "object" && unmasked !== null) {
    for (const [session, names] of Object.entries(unmasked)) {
      if (!Array.isArray(names) || !names.every((one) => typeof one === "string")) return undefined
      keptUnmasked[session] = names as Array<string>
    }
  }
  const kept: Array<TapRule> = []
  for (const one of rules as Array<Record<string, unknown>>) {
    if (typeof one !== "object" || one === null) return undefined
    const { host, header, value, error } = one
    if (typeof host !== "string" || typeof header !== "string") return undefined
    if (value !== undefined && typeof value !== "string") return undefined
    if (error !== undefined && typeof error !== "string") return undefined
    kept.push({
      host,
      header,
      ...(typeof value === "string" ? { value } : {}),
      ...(typeof error === "string" ? { error } : {}),
    })
  }
  return { generation, rules: kept, masks: keptMasks, unmasked: keptUnmasked }
}

/** Just started, a request waits this long for throne to say what to hide, then is refused. */
export const masksWaitMs = 10_000

/** The process `throne tap` runs: until it is stopped. */
export async function runTap(): Promise<void> {
  // With two accounts the port is systemd's, fixed, and passed on to a socket here.
  const trust = process.env.THRONE_TAP_TRUST_DIR
  if (agentMachine && !trust) throw new Error("THRONE_TAP_TRUST_DIR is not set")
  const split = agentMachine ? { socket: join(stateDir(), "tap.sock"), trust: trust! } : undefined
  const port = split ? defaultTapPort : Number(process.env.THRONE_TAP_PORT ?? defaultTapPort)
  const book = new MaskBook({ file: maskFile(), sealer: maskSealer() }, masksWaitMs)
  startTap({
    dir: tapDir(),
    port,
    tap: new Tap(undefined, undefined, book),
    ...(split ? { split } : {}),
  })
  console.log(`throne tap: proxy on 127.0.0.1:${port}, control on ${tapSocket()}`)
  // The listeners keep the process alive.
  await new Promise(() => {})
}

/** The tap's listeners: the proxy, Anthropic decrypted behind it, and throne's socket. */
export function startTap({
  dir,
  port,
  tap,
  split,
  stallMs,
  limits,
  addressesOf = remoteAddresses,
}: {
  /** With two accounts, where a tunnel may go; a test names addresses of its own. */
  addressesOf?: (host: string) => Promise<ReadonlyArray<string> | undefined>
  /** With two accounts only: in place of `stalledMs` and `splitLimits`, as a test sets them. */
  stallMs?: number
  limits?: Partial<Limits>
  dir: string
  port: number
  tap: Tap
  split?: TapSplit
}): {
  readonly stop: () => void
} {
  const certs = ensureCertificates(dir)
  const control = join(dir, "tap.sock")
  rmSync(control, { force: true })

  // api.anthropic.com as a session reaches it, decrypted. A stream may stay
  // open for as long as a session lives (Remote Control's events): no idle limit.
  const innerAt = listenerAt(split && join(dir, "anthropic.sock"))
  const inner = Bun.serve({
    ...innerAt.listen,
    idleTimeout: 0,
    maxRequestBodySize: unpackedLimit,
    tls: { cert: readFileSync(certs.cert), key: readFileSync(certs.key) },
    websocket: voiceSockets,
    fetch: (request, server) =>
      request.headers.has("upgrade")
        ? upgradeVoice(request, server, tap)
        : tap.serve(request, new URL(request.url).pathname),
  })

  // The hosts allow-listed for network secrets, once throne hands their rules over.
  const most = split ? { ...splitLimits, ...limits } : undefined
  const cut = split ? (stallMs ?? stalledMs) : undefined
  const pending = new Room(most?.pending)
  const bodies = new Room(most?.bodies)
  tap.bodies = bodies
  let connections = 0
  const network = new NetworkHosts(dir, undefined, undefined, split, bodies)
  const status = (): TapStatus => ({
    proxy: `http://127.0.0.1:${port}`,
    ca: network.trust.ca,
    ...(network.trust.bundle ? { bundle: network.trust.bundle } : {}),
    hosts: network.hosts(),
    generation: network.generation,
  })
  const controls = Bun.serve({
    unix: control,
    fetch: async (request) => {
      const url = new URL(request.url)
      if (url.pathname === "/healthz") return Response.json(status())
      // The network secrets' rules, from throne (network-secrets.ts): never logged, never kept on disk.
      if (url.pathname === "/rules" && request.method === "PUT") {
        const given = rulesOf(await request.json().catch(() => undefined))
        if (!given) return new Response("bad rules", { status: 400 })
        try {
          // The masks first: whatever becomes of the hosts, what they hide is hidden.
          tap.book?.set(given.masks, given.unmasked)
          network.apply(given.generation, given.rules)
        } catch (error) {
          return new Response(error instanceof Error ? error.message : "could not apply", {
            status: 500,
          })
        }
        return Response.json(status())
      }
      const live = /^\/live\/([A-Za-z0-9-]{1,64})$/.exec(url.pathname)
      if (live) {
        const after = Number(url.searchParams.get("after") ?? "0")
        return Response.json(tap.read(live[1]!, Number.isFinite(after) && after >= 0 ? after : 0))
      }
      return new Response("not found", { status: 404 })
    },
  })
  chmodSync(control, 0o600)

  /** `decrypt`: the TLS server of the tap's own that reads it; else a tunnel to host:port. */
  const connect = (
    client: Socket<Client>,
    to: { hostname: string; port: number } | { unix: string },
  ) =>
    Bun.connect<Far>({
      ...(to as { hostname: string; port: number }),
      data: { client, dropped: false },
      socket: {
        data: ({ data: far }, chunk) => void (far.dropped || far.client.data.self?.write(chunk)),
        drain: ({ data: far }) => void (far.dropped || far.client.data.peer?.drain()),
        close: ({ data: far }) => {
          if (far.dropped) return
          far.client.data.peer?.gone()
          far.client.data.self?.end()
        },
        error: ({ data: far }) => void (far.dropped || far.client.data.self?.end()),
      },
    })
  const open = async (client: Socket<Client>, host: string, port: number, decrypt?: Listener) => {
    if (typeof decrypt === "string") return connect(client, { unix: decrypt })
    if (decrypt !== undefined) return connect(client, { hostname: "127.0.0.1", port: decrypt })
    if (!split) return connect(client, { hostname: host, port })
    const addresses = await addressesOf(host)
    if (!addresses) throw new LocalRefused()
    return connectInTurn(
      addresses,
      (hostname) => pending.hold(() => connect(client, { hostname, port })),
      (late) => {
        late.data.dropped = true
        late.end()
      },
      () => client.data.state === "closed",
    )
  }

  if (split) rmSync(split.socket, { force: true })
  const at = split ? { unix: split.socket } : { hostname: "127.0.0.1", port }
  const proxy = Bun.listen<Client>({
    ...(at as { hostname: string; port: number }),
    socket: {
      open(socket) {
        connections++
        socket.data = { head: new Uint8Array(0), early: [], waiting: 0, state: "head" }
        socket.data.self = new Side(socket as Socket<unknown>, cut)
      },
      async data(socket, chunk) {
        const client = socket.data
        if (client.state === "piped") return client.peer?.write(chunk)
        const early = (bytes: Uint8Array) => {
          client.early.push(new Uint8Array(bytes))
          client.waiting += bytes.length
          if (client.waiting > queueLimit) socket.pause()
        }
        if (client.state === "opening") return early(chunk)
        if (client.state === "closed") return
        client.head = concat(client.head, chunk)
        const end = headEnd(client.head)
        if (end < 0) {
          if (client.head.length > 64 * 1024)
            socket.end("HTTP/1.1 431 Request Header Fields Too Large\r\n\r\n")
          return
        }
        const head = new TextDecoder().decode(client.head.subarray(0, end))
        const after = client.head.subarray(end)
        // The updater asks whether the tap is there, as of each of the others.
        if (split && head.startsWith("GET /healthz HTTP/1.")) {
          client.state = "closed"
          const body = `throne-tap ${throneVersion}`
          socket.end(
            `HTTP/1.1 200 OK\r\nContent-Length: ${body.length}\r\nConnection: close\r\n\r\n${body}`,
          )
          return
        }
        // Past the health check, which is answered however many there are.
        if (most && connections > most.connections) {
          client.state = "closed"
          socket.end(full)
          return
        }
        const route = routeOf(head)
        if (!route || route.port < 1 || route.port > 65535) {
          client.state = "closed"
          socket.end("HTTP/1.1 400 Bad Request\r\n\r\n")
          return
        }
        client.state = "opening"
        if (after.length > 0) early(after)
        const tls = route.kind === "connect" && route.port === 443
        try {
          const decrypt = !tls
            ? undefined
            : route.host.toLowerCase() === anthropic
              ? innerAt.of(inner)
              : network.portOf(route.host)
          const far = await open(socket, route.host, route.port, decrypt)
          // Gone while it was opening: nothing would ever end the far side.
          if ((client.state as Client["state"]) === "closed") return void far.terminate()
          client.peer = new Side(far as Socket<unknown>, cut)
          client.peer.source = socket as Socket<unknown>
          client.self!.source = far as Socket<unknown>
          socket.resume()
          if (route.kind === "connect")
            client.self?.write(
              new TextEncoder().encode("HTTP/1.1 200 Connection Established\r\n\r\n"),
            )
          else client.peer.write(new TextEncoder().encode(route.head))
          for (const bytes of client.early) client.peer.write(bytes)
          client.early = []
          client.state = "piped"
        } catch (error) {
          client.state = "closed"
          socket.resume()
          socket.end(
            error instanceof LocalRefused
              ? "HTTP/1.1 403 Forbidden\r\n\r\nthrone's tap passes nothing on to this machine itself\r\n"
              : error instanceof Full
                ? full
                : "HTTP/1.1 502 Bad Gateway\r\n\r\n",
          )
        }
      },
      drain: (socket) => socket.data.self?.drain(),
      close: (socket) => {
        connections--
        socket.data.state = "closed"
        socket.data.self?.gone()
        socket.data.peer?.abandon()
      },
      error: (socket) => {
        socket.data.state = "closed"
        socket.data.self?.gone()
        socket.data.peer?.abandon()
      },
    },
  })
  if (split) chmodSync(split.socket, 0o600)
  return {
    stop: () => {
      proxy.stop(true)
      controls.stop(true)
      inner.stop(true)
      network.stop()
    },
  }
}
