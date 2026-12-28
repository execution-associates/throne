// One app's channel to this machine, from its first byte to its last. The handshake proves that
// it holds the key of a device this machine's shell let in; then every request, stream and
// socket is answered here, each against the list in routes.ts, and all of them end with the
// session. What the relay or the site says about the app counts for nothing.
import { randomBytes } from "node:crypto"
import {
  type Control,
  closed,
  fromBase64url,
  idleMs,
  type KeyPair,
  type Message,
  Mux,
  payloadLimit,
  Responder,
  same,
  type Secure,
  type SessionEnded,
  type SessionOpened,
  sessionMs,
  sessionPattern,
  sessionPrologue,
  toBase64url,
  windowBytes,
} from "@throne/link"
import type { ThroneAction } from "../actions.ts"
import type { Registered } from "../http.ts"
import type { Connection, Peer } from "../app-bridge.ts"
import { type AskAct, refusedAnswer } from "./asks.ts"
import type { Device, Identity } from "./identity.ts"
import { masked, maskedEvents } from "./masks.ts"
import { type Decision, decide, linkSocket, type Refusal } from "./routes.ts"

export interface ManagedDeps {
  /** Throne's routes for somebody who is not at this machine: the Access listener's own. */
  readonly serve: (request: Request, url: URL) => Promise<Response>
  /** Opens one of the UI's sockets, or undefined for an address that is none. */
  readonly connect: (url: URL, peer: Peer) => Connection | undefined
  readonly actions: () => ReadonlyArray<ThroneAction>
  /** Throne's own asks whose yes does something the link refuses. */
  readonly acts: ReadonlyArray<AskAct>
  /** Every route `serve` has. */
  readonly registered: () => ReadonlyArray<Registered>
  readonly version: string
  readonly now?: () => number
}

/** The channel as the relay carries it. */
export interface Wire {
  send(payload: Uint8Array): void
  close(code: number): void
}

/** The request headers the UI sets itself. */
const passed = ["accept", "content-type", "range", "if-none-match"]
/** Live at once in one open page. */
const streamLimit = 128
/** What a page may leave untaken before a socket of it is closed, for it to open anew. */
const behindLimit = 8 * 1024 * 1024
const answerPart = 256 * 1024

interface Live {
  message(message: Message): void
  /** The page let it go. */
  stop(): void
}

export interface SessionView {
  readonly id: string
  readonly device: string
  readonly name: string
  readonly startedAt: number
  readonly activeAt: number
}

export class ManagedSession {
  readonly id = toBase64url(randomBytes(9))
  device: Device | undefined
  private readonly started: number
  private active: number
  /** When the app was told that it is let in; its touches are counted from then. */
  private admitted = 0
  private touched = false
  private handshake: Responder | undefined
  private secure: Secure | undefined
  private mux: Mux | undefined
  private readonly live = new Map<number, Live>()
  private readonly used = new Set<number>()
  private over = false
  private readonly now: () => number

  constructor(
    private readonly wire: Wire,
    private readonly identity: Identity,
    private readonly keys: KeyPair,
    /** The devices let in now, which may have changed since the channel began. */
    private readonly devices: () => ReadonlyArray<Device>,
    private readonly deps: ManagedDeps,
    private readonly opened: (session: ManagedSession) => void,
  ) {
    this.now = deps.now ?? Date.now
    this.started = this.active = this.now()
  }

  view(): SessionView | undefined {
    return this.device
      ? {
          id: this.id,
          device: this.device.id,
          name: this.device.name,
          startedAt: this.started,
          activeAt: this.active,
        }
      : undefined
  }

  /** A payload from the relay: anything but the next right one ends the channel. */
  receive(payload: Uint8Array) {
    if (this.over) return
    try {
      if (payload.byteLength > payloadLimit) throw new Error("too large")
      if (this.secure) this.mux!.receive(this.secure.open(payload))
      else if (this.handshake) this.admit(payload)
      else {
        this.handshake = new Responder(sessionPattern, {
          staticKeypair: this.keys,
          prologue: sessionPrologue(this.identity.machine),
        })
        this.wire.send(this.handshake.reply(payload, new Uint8Array()))
      }
    } catch {
      this.close(closed.refused)
    }
  }

  private admit(last: Uint8Array) {
    const { secure } = this.handshake!.finish(last)
    const device = this.devices().find((one) => same(fromBase64url(one.key), secure.remote))
    // The key is real and nobody here let it in. It is told so where only its holder can read.
    this.secure = secure
    this.mux = new Mux((plain) => this.wire.send(secure.seal(plain)), {
      control: (message) => this.control(message),
      message: (stream, message) => this.live.get(stream)?.message(message),
      over: () => undefined,
      broken: () => this.close(closed.refused),
    })
    if (!device) return this.end("revoked")
    this.device = device
    this.admitted = this.now()
    this.mux.control({
      t: "opened",
      session: this.id,
      until: this.started + sessionMs,
      lasts: this.started + sessionMs - this.now(),
      version: this.deps.version,
      name: this.identity.name,
    } satisfies SessionOpened)
    this.opened(this)
  }

  /** Ends a session that has lasted as long as it may, or whose person has gone. */
  tick() {
    if (this.over || !this.device) {
      // A channel that has not shown its key by now will not.
      if (!this.over && this.now() - this.started > 15_000) this.close(closed.refused)
      return
    }
    if (this.now() - this.started >= sessionMs) this.end("expired")
    else if (this.now() - this.active >= idleMs) this.end("idle")
  }

  /** Says why, and closes everything this session has open. */
  end(why: SessionEnded["why"]) {
    if (this.over) return
    this.stopAll()
    this.mux?.control({ t: "ended", why } satisfies SessionEnded)
    this.close(closed.ended)
  }

  private stopAll() {
    for (const one of this.live.values()) one.stop()
    this.live.clear()
  }

  close(code: number) {
    if (this.over) return
    this.over = true
    this.stopAll()
    this.mux?.end()
    this.wire.close(code)
  }

  /** The relay lost it. */
  gone() {
    this.close(closed.gone)
  }

  private control(message: Control) {
    if (!this.device) return
    switch (message.t) {
      // The person touched the page: nothing else keeps a session from going idle.
      case "active":
        return this.touch(message.since)
      case "lock":
        return this.end("idle")
      case "request":
      case "open": {
        const id = Number(message.id)
        // A number is one stream's for good, so nothing said late is taken for another's.
        if (!Number.isSafeInteger(id) || id < 1 || id > 0xffffffff || this.used.has(id))
          return this.close(closed.refused)
        this.used.add(id)
        const path = String(message.path)
        if (this.live.size >= streamLimit) return this.mux!.control({ t: "closed", id, code: 1013 })
        return message.t === "open" ? this.open(id, path) : this.request(id, path, message)
      }
      case "close": {
        const id = Number(message.id)
        const one = this.live.get(id)
        this.live.delete(id)
        this.mux!.drop(id)
        return one?.stop()
      }
    }
  }

  /**
   * A touch, by how long after the opening it was. The app hears of the opening at some time after
   * it is told, so what is worked out here is never later than the touch itself, however long the
   * relay holds either message. The first one may also be from before: a page that only came back
   * is not a person who did.
   */
  private touch(since: unknown) {
    if (typeof since !== "number" || !Number.isFinite(since)) return
    const at = Math.min(this.admitted + since, this.now())
    this.active = this.touched ? Math.max(this.active, at) : at
    this.touched = true
  }

  private request(id: number, path: string, asked: Control) {
    const mux = this.mux!
    const method = String(asked.method).toUpperCase()
    const decision = decide(method, path, this.deps.actions())
    const refuse = (why: Refusal | "unknown") => {
      const error =
        why === "unknown"
          ? "not found"
          : "This can only be done at the machine itself, not over the link."
      mux.control({
        t: "answer",
        id,
        status: why === "unknown" ? 404 : 403,
        headers: [["content-type", "application/json"]],
      })
      mux.send(id, JSON.stringify({ error, reason: `link-${why}` }))
      return mux.finish(id)
    }
    if (!decision.ok) return refuse(decision.why)
    const stop = new AbortController()
    const run = async (body: Message | undefined) => {
      const headers = new Headers()
      const given = (asked.headers ?? {}) as Record<string, unknown>
      for (const name of passed) if (typeof given[name] === "string") headers.set(name, given[name])
      const request = new Request(decision.url, {
        method,
        headers,
        signal: stop.signal,
        ...(body ? { body: body.bytes } : {}),
      })
      const why = await refusedAnswer(method, decision.url, body?.bytes, this.deps.acts).catch(
        // One that cannot be looked up is not let through.
        () => "undecided" as const,
      )
      if (stop.signal.aborted) return
      if (why) {
        this.live.delete(id)
        return refuse(why)
      }
      await this.answer(id, request, decision, stop.signal)
        .catch(() => {
          if (!stop.signal.aborted) mux.finish(id, 1011)
        })
        .finally(() => this.live.delete(id))
    }
    this.live.set(id, {
      message: (message) => {
        if (asked.body !== true) return
        void run(message)
      },
      stop: () => stop.abort(),
    })
    if (asked.body === true) mux.hear(id)
    else void run(undefined)
  }

  private async answer(
    id: number,
    request: Request,
    { url, action }: Extract<Decision, { ok: true }>,
    signal: AbortSignal,
  ) {
    const mux = this.mux!
    const response = await masked(action, await this.deps.serve(request, url))
    if (signal.aborted) return void response.body?.cancel()
    if (response.headers.get("content-type")?.startsWith("text/event-stream")) {
      // A stream is opened, not requested: nobody would read this one to its end.
      void response.body?.cancel()
      mux.control({ t: "answer", id, status: 400, headers: [] })
      return mux.finish(id)
    }
    mux.control({
      t: "answer",
      id,
      status: response.status,
      headers: [...response.headers].filter(([name]) => name !== "set-cookie"),
    })
    if (response.body) await this.copy(id, response.body, signal, (part) => part)
    if (!signal.aborted) mux.finish(id)
  }

  /** A body as the page takes it: no more of it is read than is on its way. */
  private async copy(
    id: number,
    body: ReadableStream<Uint8Array>,
    signal: AbortSignal,
    as: (part: Uint8Array) => Uint8Array | string,
  ) {
    const mux = this.mux!
    const reader = body.getReader()
    const cancel = () => void reader.cancel().catch(() => undefined)
    signal.addEventListener("abort", cancel)
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done || signal.aborted) return
        for (let at = 0; at < value.byteLength; at += answerPart) {
          const part = as(value.subarray(at, at + answerPart))
          if (part.length === 0) continue
          let taken: (() => void) | undefined
          const room = new Promise<void>((resolve) => {
            taken = resolve
            signal.addEventListener("abort", () => resolve(), { once: true })
          })
          mux.send(id, part, taken)
          if (mux.behind(id) >= windowBytes) await room
          if (signal.aborted) return
        }
      }
    } finally {
      signal.removeEventListener("abort", cancel)
    }
  }

  private open(id: number, path: string) {
    const mux = this.mux!
    const url = path.startsWith("/ws/") ? new URL(path, "https://throne") : undefined
    if (url && url.host === "throne" && linkSocket(url)) return this.socket(id, url)
    const decision = url ? undefined : decide("GET", path, this.deps.actions())
    if (!decision?.ok) return mux.control({ t: "closed", id, code: 1008 })
    const stop = new AbortController()
    this.live.set(id, { message: () => undefined, stop: () => stop.abort() })
    void this.stream(id, decision.url, stop)
      .catch(() => {
        if (!stop.signal.aborted) mux.finish(id, 1011)
      })
      .finally(() => this.live.delete(id))
  }

  private async stream(id: number, url: URL, stop: AbortController) {
    const mux = this.mux!
    const request = new Request(url, {
      headers: { accept: "text/event-stream" },
      signal: stop.signal,
    })
    const response = await this.deps.serve(request, url)
    const kind = response.headers.get("content-type") ?? ""
    if (!response.ok || !response.body || !kind.startsWith("text/event-stream")) {
      void response.body?.cancel()
      return mux.control({ t: "closed", id, code: 1008 })
    }
    if (stop.signal.aborted) return void response.body.cancel()
    mux.control({ t: "began", id })
    const decoder = new TextDecoder()
    const events = maskedEvents()
    await this.copy(id, response.body, stop.signal, (part) =>
      events(decoder.decode(part, { stream: true })),
    )
    if (!stop.signal.aborted) mux.finish(id)
  }

  private socket(id: number, url: URL) {
    const mux = this.mux!
    let open = true
    let connection: Connection | undefined
    const end = () => {
      if (!open) return false
      open = false
      // As a socket does: the close is heard after whoever asked for it has returned.
      queueMicrotask(() => connection?.closed())
      return true
    }
    const peer: Peer = {
      get open() {
        return open
      },
      buffered: () => mux.behind(id),
      send: (data, delivered) => {
        if (!open) return
        mux.send(id, data, () => {
          delivered?.()
          if (open && mux.behind(id) === 0) connection?.drained?.()
        })
        if (mux.behind(id) > behindLimit) peer.close(1013)
      },
      close: (code = 1000) => {
        if (!end()) return
        this.live.delete(id)
        mux.finish(id, code)
      },
    }
    this.live.set(id, {
      message: (message) => {
        if (!open) return
        connection?.message(
          message.text ? new TextDecoder().decode(message.bytes) : Buffer.from(message.bytes),
        )
      },
      stop: end,
    })
    mux.hear(id)
    mux.control({ t: "began", id })
    connection = this.deps.connect(url, peer)
    if (!connection) peer.close(1008)
  }
}
