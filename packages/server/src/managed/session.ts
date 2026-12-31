// One app's channel to this machine, from its first byte to its last. The handshake proves that
// it holds the key of a device this machine let in, and a browser shows its person's passkey as
// well; then every request, stream and
// socket is answered here, each against the list in routes.ts, and all of them end with the
// session. What the relay or the site says about the app counts for nothing.
import { randomBytes } from "node:crypto"
import {
  type AssistantIn,
  type AssistantLevel,
  type Control,
  challengeMs,
  closed,
  fromBase64url,
  type InviteTold,
  type KeyPair,
  type Message,
  assistantMessageLimit,
  Mux,
  newChallenge,
  type PasskeyProof,
  payloadLimit,
  readTimes,
  Responder,
  same,
  type Secure,
  type SessionEnded,
  type SessionOpened,
  type SessionProve,
  sessionPattern,
  sessionPrologue,
  type Times,
  type TimesTold,
  toBase64url,
  windowBytes,
  type JoinTold,
  sixWords,
  type Passkey,
} from "@throne/link"
import { changePeople, roster } from "./owner.ts"
import { IdentityError, isSame } from "./identity.ts"
import { fromProof } from "../people.ts"
import { runAction, type ThroneAction } from "../actions.ts"
import type { Registered } from "../http.ts"
import type { Connection, Peer } from "../app-bridge.ts"
import { fromDoor, type Person } from "../people.ts"
import { type AskAct, refusedAnswer } from "./asks.ts"
import type { Device, Identity } from "./identity.ts"
import { masked, maskedEvents } from "./masks.ts"
import { type AssistantDeps, serveAssistant } from "./assistant.ts"
import { type Paired, type PairingScreen, plainName } from "./pairing.ts"
import { provesPasskey } from "./passkey.ts"
import { type Decision, decide, linkSocket, type Refusal } from "./routes.ts"
import type { Span, Tickets } from "./tickets.ts"

/** Whether the handshake's last message says that the app comes with an invitation. */
const asksToJoin = (message: Uint8Array) => {
  try {
    return (JSON.parse(new TextDecoder().decode(message)) as { t?: unknown }).t === "join"
  } catch {
    return false
  }
}

export interface ManagedDeps {
  /** Only after a fresh passkey assertion for this exact update request. */
  readonly update: (body: unknown) => Promise<unknown>
  /**
   * Says who is let in beside the owner, as the machine's file has it now. It holds as this is called:
   * what one of them asks may be served in the same turn.
   */
  readonly letIn: (others: NonNullable<Identity["people"]>) => Promise<void>
  /** Throne's own MCP tools, for an assistant. */
  readonly assistant: AssistantDeps

  /** Throne's routes for somebody who is not at this machine: the Access listener's own. */
  readonly serve: (request: Request, url: URL, who: Person) => Promise<Response>
  /** Opens one of the UI's sockets, or undefined for an address that is none. */
  readonly connect: (url: URL, peer: Peer, who: Person) => Connection | undefined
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

/** An answer that nobody will read. One that failed on its way fails here too. */
const letGo = (response: Response) => void response.body?.cancel().catch(() => undefined)

interface Inviting {
  readonly stop: AbortController
  asked?: { readonly challenge: string; readonly answer: (yes: boolean) => void } | undefined
}

interface Live {
  acceptPart?: (bytes: number) => boolean
  message(message: Message): void
  /** The page let it go. */
  stop(cancel?: boolean): void
}

/** What this machine decided, as it is now: it may have changed since a channel began. */
export interface Trust {
  readonly current: () => Identity | undefined
  readonly guestStatus: () => string | undefined
  readonly change: (apply: (now: Identity) => Identity) => void
  readonly devices: () => ReadonlyArray<Device>
  /** Whose one of them is; undefined for somebody who is not let in. */
  readonly whose: (device: Device) => Person | undefined
  readonly appsOnly: () => boolean
  /** This machine's own, as they are now: a change counts for what is open too. */
  readonly times: () => Times
  /** Changes them; longer ones only once the passkey signed for exactly those. */
  readonly setTimes: (times: Times) => void
  readonly tickets: Tickets
  /** Ends everything one unlock opened, in whichever tab. */
  readonly lock: (span: Span) => void
  /** Takes the ticket a browser was given as it was let in: once, and soon after. */
  readonly first: (device: Device, ticket: string) => Span | undefined
  /** Lets an assistant in, which the person's passkey has just signed for. */
  readonly assistant: (device: Device) => void
  readonly grantSignal: (key: string) => AbortSignal
  readonly pending: (key: string) => Device | undefined
  readonly confirm: (device: Device) => boolean
  /** Shared by every assistant channel on this machine, from request through reply. */
  readonly reserveAssistant: () =>
    | {
        acceptPart(bytes: number): boolean
        start(): boolean
        answer(bytes: number, signal: AbortSignal): Promise<boolean>
        release(): void
      }
    | undefined
  /** Lets one more in, as `throne join` does, from here; undefined while another is being let in. */
  readonly invite: (screen: PairingScreen, signal: AbortSignal) => Promise<Paired> | undefined
  /** Whether an invitation could be opened now, and whose this proof of one is. */
  readonly invited: () => boolean
  readonly invitation: (mac: string, binding: Uint8Array) => { readonly id: string } | undefined
  /** Keeps whoever opened one as waiting for the owner; throws where it is gone. */
  readonly waits: (
    invitation: string,
    asked: { key: string; passkey: Passkey; words: ReadonlyArray<string> },
  ) => void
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
  /** Whose that device is: whom all that is asked here is for. */
  private who: Person | undefined
  /** A browser that has shown its key, and is still to show its person's passkey. */
  private proving:
    | {
        readonly device: Device
        readonly challenge: string
        readonly until: number
        used: boolean
        /** What the passkey is asked for instead of opening. */
        readonly assistant?: { key: string; name: string; level: AssistantLevel }
      }
    | undefined
  /** Owned by the consent channel. Never written to disk before the site confirms. */
  pendingAssistant: Device | undefined
  private span: Span | undefined
  private inviting: Inviting | undefined
  private lengthening: { readonly challenge: string; readonly times: Times } | undefined
  /** When the app was told that it is let in; its touches are counted from then. */
  private admitted = 0
  private touched = false
  private handshake: Responder | undefined
  private secure: Secure | undefined
  private mux: Mux | undefined
  private readonly live = new Map<number, Live>()
  private readonly used = new Set<number>()
  private over = false
  /** What it was opened by, which other tabs of the same browser may share. */
  opens(span: Span): boolean {
    return this.span === span
  }

  /** When the channel came. */
  private readonly began: number
  private readonly now: () => number

  constructor(
    private readonly wire: Wire,
    private readonly identity: Identity,
    private readonly keys: KeyPair,
    private readonly trust: Trust,
    private readonly deps: ManagedDeps,
    private readonly opened: (session: ManagedSession) => void,
  ) {
    this.now = deps.now ?? Date.now
    this.began = this.now()
  }

  view(): SessionView | undefined {
    return this.device && this.span
      ? {
          id: this.id,
          device: this.device.id,
          name: this.device.name,
          startedAt: this.span.started,
          activeAt: this.span.active,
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

  /** Opening an invitation: nothing of the machine is theirs to ask for. */
  private joining:
    | { invitation?: string; challenge?: string; readonly until: number; busy?: boolean }
    | undefined

  private async join(message: Control) {
    const asked = this.joining!
    if (asked.busy) return this.close(closed.refused)
    if (message.t === "join" && !asked.invitation) {
      const found = this.trust.invitation(String(message.mac), this.secure!.binding)
      if (!found) return this.end("revoked")
      asked.invitation = found.id
      asked.challenge = newChallenge("join", this.identity.machine, this.secure!.binding)
      return this.mux!.control({ t: "join-prove", challenge: asked.challenge } satisfies JoinTold)
    }
    if (message.t !== "join-proof" || !asked.challenge) return this.close(closed.refused)
    asked.busy = true
    const given = (message.passkey ?? {}) as { id?: unknown; publicKey?: unknown }
    const passkey = { id: String(given.id), publicKey: String(given.publicKey) }
    if (!/^[\w-]{1,1400}$/.test(passkey.id) || !/^[\w-]{1,4096}$/.test(passkey.publicKey))
      return this.end("unproved")
    const yes =
      this.now() < asked.until &&
      (await provesPasskey(message.proof as PasskeyProof, {
        challenge: asked.challenge,
        passkey,
        site: this.identity.site,
        passkeys: this.identity.passkeys,
      }))
    if (this.over) return
    if (!yes || this.now() >= asked.until) return this.end("unproved")
    const appKey = this.secure!.remote
    try {
      this.trust.waits(asked.invitation!, {
        key: toBase64url(appKey),
        passkey,
        words: sixWords({
          machineKey: this.keys.public,
          appKey,
          binding: this.secure!.binding,
        }),
      })
    } catch {
      return this.end("revoked")
    }
    this.mux!.control({
      t: "waiting",
      name: this.identity.name,
      admitted: this.trust.devices().some((one) => one.key === toBase64url(appKey)),
    } satisfies JoinTold)
    this.close(closed.gone)
  }

  private admit(last: Uint8Array) {
    const { secure, message } = this.handshake!.finish(last)
    const device =
      this.trust.devices().find((one) => same(fromBase64url(one.key), secure.remote)) ??
      this.trust.pending(toBase64url(secure.remote))
    // The key is real and nobody here let it in. It is told so where only its holder can read.
    this.secure = secure
    this.mux = new Mux(
      (plain) => this.wire.send(secure.seal(plain)),
      {
        control: (message) => this.control(message),
        message: (stream, message) => this.live.get(stream)?.message(message),
        over: () => undefined,
        broken: () => this.close(closed.refused),
        ...(device?.kind === "assistant"
          ? {
              acceptPart: (id: number, bytes: number) =>
                this.live.get(id)?.acceptPart?.(bytes) ?? false,
              busy: (id: number) => this.busy(id),
              oversized: (id: number) =>
                this.rejectAssistant(
                  id,
                  413,
                  "The request exceeds the 4 MiB limit. Send less at once.",
                ),
            }
          : {}),
      },
      device?.kind === "assistant" ? assistantMessageLimit : undefined,
    )
    const who = device && this.trust.whose(device)
    if (!device && asksToJoin(message) && this.trust.invited() && !this.trust.appsOnly()) {
      this.joining = { until: this.now() + challengeMs }
      return
    }
    if (!device || !who) return this.end("revoked")
    this.who = who
    if (device.kind && this.trust.appsOnly()) return this.end("apps-only")
    if (device.kind !== "browser") {
      const now = this.now()
      return this.let(device, { device: device.id, started: now, active: now })
    }
    // Its key alone opens nothing: whoever copied the browser's files may have that.
    if (!device.passkey) return this.end("revoked")
    const { machine } = this.identity
    const challenge = newChallenge("open", machine, secure.binding)
    this.proving = { device, challenge, until: this.now() + challengeMs, used: false }
    this.mux.control({
      t: "prove",
      challenge,
      passkey: device.passkey.id,
      fullAssistant: true,
      ...(!who.owner ? { guest: true } : {}),
    } satisfies SessionProve)
  }

  /** Whether what was asked of a device still stands: an answer takes a while, and it may be gone. */
  private stands({ id, key, person }: Device): boolean {
    const now = this.trust.devices().find((one) => one.id === id && one.key === key)
    return now !== undefined && now.person === person && this.trust.whose(now) !== undefined
  }

  private let(device: Device, span: Span) {
    if (!this.stands(device) && this.trust.pending(device.key) !== device)
      return this.end("revoked")
    this.proving = undefined
    this.device = device
    this.span = span
    this.admitted = this.now()
    const current = this.trust.current()
    this.mux!.control({
      t: "opened",
      ...(this.who?.owner &&
      device.kind === "browser" &&
      (current?.sharing || current?.people?.length)
        ? { sharing: true, removalOnly: !current.sharing }
        : {}),
      session: this.id,
      until: span.started + this.trust.times().longest,
      lasts: span.started + this.trust.times().longest - this.now(),
      idle: this.trust.times().idle,
      times: this.trust.times(),
      version: this.deps.version,
      name: this.identity.name,
      ...(device.kind === "browser"
        ? { ticket: this.trust.tickets.issue(span), spare: this.trust.tickets.issue(span) }
        : {}),
    } satisfies SessionOpened)
    this.opened(this)
  }

  /** The site returns over the key signed for here. The browser must still be present. */
  confirmAssistant(device: Device): boolean {
    const asked = this.proving
    if (
      device !== this.pendingAssistant ||
      !asked ||
      this.now() >= asked.until ||
      !this.stands(asked.device) ||
      this.over
    )
      return false
    this.trust.assistant(device)
    this.pendingAssistant = undefined
    // Keep the consent channel alive until the browser receives the redirect, even
    // if the initial handshake was minutes ago. Its challenge is already spent.
    this.proving = { ...asked, until: this.now() + 20_000 }
    return true
  }

  /** What a browser shows before anything of this machine is its to ask for: one answer. */
  private async shown(message: Control) {
    const asked = this.proving
    if (!asked || asked.used) return this.close(closed.refused)
    if (message.t === "resume") {
      const ticket = String(message.ticket)
      const taken = this.trust.tickets.take(ticket, asked.device.id)
      // Shown twice: a copy of it is about, or an answer was lost. What it opened ends, and the
      // person says who they are.
      if (taken?.again) this.trust.lock(taken.span)
      const span =
        taken && !taken.again
          ? taken.span
          : taken
            ? undefined
            : this.trust.first(asked.device, ticket)
      // One that is spent or too old costs a tap, no more.
      if (span) {
        // It goes on from its person's last touch, and a later one is news.
        this.touched = true
        return this.let(asked.device, span)
      }
      return this.mux!.control({
        t: "prove",
        challenge: asked.challenge,
        passkey: asked.device.passkey!.id,
      } satisfies SessionProve)
    }
    if (message.t === "assistant" && !asked.assistant) return this.askForAssistant(asked, message)
    if (message.t !== "proof") return this.close(closed.refused)
    asked.used = true
    const yes =
      this.now() < asked.until &&
      (await provesPasskey(message.proof as PasskeyProof, {
        challenge: asked.challenge,
        passkey: asked.device.passkey!,
        site: this.identity.site,
        passkeys: this.identity.passkeys,
      }))
    if (this.over) return
    if (!yes) return this.end("unproved")
    if (asked.assistant) {
      if (!this.stands(asked.device)) return this.end("revoked")
      // The browser wanted no more than this: nothing of the machine is opened to it.
      try {
        const id = `d_${toBase64url(randomBytes(6))}`
        const device: Device = { ...asked.assistant, id, addedAt: this.now(), kind: "assistant" }
        if (device.level === "full") {
          this.pendingAssistant = device
          // Time spent choosing the passkey does not count against the site's confirmation.
          this.proving = { ...asked, until: device.addedAt + challengeMs }
        } else this.trust.assistant(device)
        this.mux!.control({ t: "assistant-in", id } satisfies AssistantIn)
      } catch {
        return this.end("unproved")
      }
      if (!this.pendingAssistant) this.proving = undefined
      return
    }
    const now = this.now()
    this.let(asked.device, { device: asked.device.id, started: now, active: now })
  }

  /** The one tap that lets an assistant in: over this channel, and naming it, its level and its key. */
  private askForAssistant(
    { device, until }: { readonly device: Device; readonly until: number },
    message: Control,
  ) {
    if (!this.who?.owner || device.person !== undefined) return this.end("revoked")
    const { key, level } = message
    const name = plainName(message.name)
    if (
      typeof key !== "string" ||
      !/^[\w-]{43}$/.test(key) ||
      (level !== "read" && level !== "act" && level !== "full") ||
      this.trust.pending(key) ||
      this.trust.devices().some((one) => one.key === key)
    )
      return this.close(closed.refused)
    const { machine } = this.identity
    const challenge = newChallenge("assistant", machine, this.secure!.binding, key, name, level)
    this.proving = { device, challenge, until, used: false, assistant: { key, name, level } }
    this.mux!.control({
      t: "prove",
      challenge,
      passkey: device.passkey!.id,
    } satisfies SessionProve)
  }

  /** Ends a session that has lasted as long as it may, or whose person has gone. */
  tick() {
    if (this.over || !this.device) {
      // A channel that has not shown its key by now will not.
      const until = this.joining?.until ?? this.proving?.until ?? this.began + 15_000
      if (!this.over && this.now() > until) this.close(closed.refused)
      return
    }
    const { started, active } = this.span!
    const { idle, longest } = this.trust.times()
    if (this.now() - started >= longest) this.end("expired")
    else if (this.now() - active >= idle) this.end("idle")
  }

  /** Says why, and closes everything this session has open. */
  end(why: SessionEnded["why"]) {
    if (this.over) return
    if (this.span) this.trust.tickets.drop(this.span)
    this.stopAll()
    this.mux?.control({ t: "ended", why } satisfies SessionEnded)
    this.close(closed.ended)
  }

  private stopAll() {
    for (const one of this.live.values()) one.stop()
    this.live.clear()
    this.inviting?.stop.abort()
    this.inviting = undefined
  }

  close(code: number) {
    if (this.over) return
    this.over = true
    this.pendingAssistant = undefined
    this.stopAll()
    this.mux?.end()
    this.wire.close(code)
  }

  /** The relay lost it. */
  gone() {
    this.close(closed.gone)
  }

  /**
   * Work that goes on after the message that began it. What another end said may make any of it
   * fail, and a failure that nobody hears ends the whole of throne: it ends this channel instead.
   */
  private follow(work: Promise<unknown>) {
    work.catch(() => this.close(closed.refused))
  }

  private pendingOwner?:
    | {
        challenge: string
        until: number
        action: string
        args: Record<string, unknown>
        state: string
      }
    | undefined

  /** Only the owner's linked browser sees these fields. Never expose the process environment. */
  private async accessView() {
    const get = this.deps.actions().find((one) => one.name === "get_server_settings")
    if (!get) return this.mux!.control({ t: "owner-error" })
    const view = (await runAction(get, {})) as {
      settings: Array<{ localOnly: boolean }>
      accessListener?: unknown
    }
    if (!this.over)
      this.mux!.control({
        t: "owner-result",
        value: {
          settings: view.settings.filter((one) => one.localOnly),
          accessListener: view.accessListener,
          process: [],
        },
      })
  }

  private async owner(message: Control) {
    const reply = (value: unknown) => this.mux!.control({ t: "owner-result", value })
    const refuse = (error = "Only the owner's paired browser can do this.") =>
      this.mux!.control({ t: "owner-error", error })
    const device = this.device!
    const current = this.trust.current()
    if (
      this.over ||
      !current ||
      !this.who?.owner ||
      device.kind !== "browser" ||
      !device.passkey ||
      !this.stands(device) ||
      !isSame(current, this.identity)
    )
      return refuse()
    const stateOf = (identity: Identity) =>
      JSON.stringify([
        identity.sharing,
        identity.people,
        identity.waiting,
        identity.invitations?.map((one) => one.id),
        identity.devices.find((one) => one.id === device.id),
      ])
    const state = stateOf(current)
    const pending = this.pendingOwner
    this.pendingOwner = undefined
    // A proof answers the stored request. Turning sharing off leaves existing guests in place.
    const requested = message.t === "owner" ? message.action : pending?.action
    const managingGuests =
      current.people?.length && (requested === "list_people" || requested === "remove_person")
    if (!current.sharing && !managingGuests && requested !== "throne_updates") return refuse()
    if (message.t === "owner") {
      const action = String(message.action)
      if (action === "list_people")
        return reply({ ...roster(current), notice: this.trust.guestStatus() })
      if (action === "access_view") return this.accessView()
      const args = (message.args ?? {}) as Record<string, unknown>
      const challenge = newChallenge(
        "owner",
        current.machine,
        this.secure!.binding,
        action,
        JSON.stringify(args),
        state,
      )
      this.pendingOwner = { challenge, action, args, state, until: this.now() + challengeMs }
      return this.mux!.control({ t: "owner-prove", challenge, passkey: device.passkey.id })
    }
    if (
      !pending ||
      pending.state !== state ||
      pending.until <= this.now() ||
      !(await provesPasskey(message.proof as PasskeyProof, {
        challenge: pending.challenge,
        passkey: device.passkey,
        site: current.site,
        passkeys: current.passkeys,
      }))
    )
      return refuse("The passkey was not accepted.")
    const latest = this.trust.current()
    if (
      this.over ||
      !latest ||
      !isSame(latest, current) ||
      stateOf(latest) !== state ||
      pending.until <= this.now()
    )
      return refuse()
    const { action, args } = pending
    try {
      if (action === "throne_updates") {
        const result = await fromProof(this.who, () => this.deps.update(args))
        if (!this.over) reply(result)
        return
      }
      if (action === "set_access_settings" || action === "connect_access") {
        const one = this.deps.actions().find((one) => one.name === action)
        if (!one) return refuse()
        await fromProof(this.who, () => runAction(one, args))
        if (!this.over) await this.accessView()
        return
      }
      let link: string | undefined
      this.trust.change((now) => {
        if (!isSame(current, now) || stateOf(now) !== state)
          throw new IdentityError("The list changed. Check it again.")
        const changed = changePeople(now, action, args)
        link = changed.link
        return changed.identity
      })
      return reply({ link, ...roster(this.trust.current()!), notice: this.trust.guestStatus() })
    } catch (error) {
      return refuse(
        error instanceof IdentityError
          ? error.message
          : "The change failed. Check the settings and try again.",
      )
    }
  }

  private control(message: Control) {
    if (this.joining) return this.follow(this.join(message))
    if (!this.device) return this.follow(this.shown(message))
    // An assistant asks and lets go: nothing else of what a person's page may say is its to say.
    if (this.device.kind === "assistant" && !["request", "close"].includes(message.t))
      return this.close(closed.refused)
    switch (message.t) {
      // The person touched the page: nothing else keeps a session from going idle.
      case "active":
        return this.touch(message.since)
      case "lock":
        return this.trust.lock(this.span!)
      case "times":
        return this.times(message)
      case "times-proof":
        return this.follow(this.longer(message.proof as PasskeyProof))
      case "owner":
      case "owner-proof":
        return this.follow(this.owner(message))
      case "invite":
        return this.invite()
      case "let-in":
        return this.follow(this.letIn(message.proof as PasskeyProof))
      case "turn-away":
        return this.inviting?.stop.abort()
      case "request":
      case "open": {
        const id = Number(message.id)
        // A number is one stream's for good, so nothing said late is taken for another's.
        if (!Number.isSafeInteger(id) || id < 1 || id > 0xffffffff || this.used.has(id))
          return this.close(closed.refused)
        this.used.add(id)
        const path = String(message.path)
        if (this.live.size >= streamLimit) return this.mux!.control({ t: "closed", id, code: 1013 })
        if (this.device.kind === "assistant") return this.assist(id, path, message)
        return message.t === "open" ? this.open(id, path) : this.request(id, path, message)
      }
      case "close": {
        const id = Number(message.id)
        const one = this.live.get(id)
        this.live.delete(id)
        this.mux!.drop(id)
        return one?.stop(true)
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
    const span = this.span!
    span.active = this.touched ? Math.max(span.active, at) : at
    this.trust.tickets.touched()
    this.touched = true
  }

  /** Shorter times count at once. Longer ones are the person's to say, and the site can't for them. */
  private times(message: Control) {
    const mux = this.mux!
    const times = readTimes(message)
    const refuse = (why: "passkey" | "browsers-only" | "bad" | "owner") =>
      mux.control({ t: "times-refused", why } satisfies TimesTold)
    if (!times) return refuse("bad")
    if (!this.who!.owner) return refuse("owner")
    const now = this.trust.times()
    if (times.idle <= now.idle && times.longest <= now.longest) return this.setTimes(times)
    const { passkey } = this.device!
    if (!passkey) return refuse("browsers-only")
    const challenge = newChallenge(
      "times",
      this.identity.machine,
      this.secure!.binding,
      String(times.idle),
      String(times.longest),
    )
    this.lengthening = { challenge, times }
    mux.control({ t: "times-prove", challenge, passkey: passkey.id } satisfies TimesTold)
  }

  private setTimes(times: Times) {
    this.trust.setTimes(times)
    this.mux!.control({ t: "times-set", times } satisfies TimesTold)
  }

  private async longer(proof: PasskeyProof) {
    const asked = this.lengthening
    this.lengthening = undefined
    if (!asked || !this.device?.passkey) return
    const yes = await provesPasskey(proof, {
      challenge: asked.challenge,
      passkey: this.device.passkey,
      site: this.identity.site,
      passkeys: this.identity.passkeys,
    })
    if (this.over) return
    if (yes) this.setTimes(asked.times)
    else this.mux!.control({ t: "times-refused", why: "passkey" } satisfies TimesTold)
  }

  /**
   * Another browser or phone, let in from here: the same pairing as at the shell, with the code and
   * the words on this page, and this person's passkey for exactly the one that came. An app has no
   * passkey to show, so it lets nobody in.
   */
  private invite() {
    const mux = this.mux!
    const own = this.device!
    const over = (told: Omit<Extract<InviteTold, { t: "invite-over" }>, "t">) =>
      this.over || mux.control({ t: "invite-over", ...told } satisfies InviteTold)
    // Whom to let in is the owner's to say alone.
    if (!this.who!.owner) return void over({ why: "owner" })
    if (own.kind !== "browser" || !own.passkey) return void over({ why: "browsers-only" })
    if (this.inviting) return void over({ why: "busy" })
    const inviting: Inviting = { stop: new AbortController() }
    const paired = this.trust.invite(
      {
        code: (code) => this.over || mux.control({ t: "invited", code } satisfies InviteTold),
        wrong: () => undefined,
        ask: (meeting) =>
          new Promise((resolve) => {
            const challenge = newChallenge(
              "let-in",
              this.identity.machine,
              this.secure!.binding,
              meeting.appKey,
              ...meeting.words,
            )
            inviting.asked = { challenge, answer: resolve }
            mux.control({
              t: "meeting",
              name: meeting.appName,
              kind: meeting.kind,
              words: meeting.words,
              challenge,
              passkey: own.passkey!.id,
            } satisfies InviteTold)
          }),
      },
      inviting.stop.signal,
    )
    if (!paired) return void over({ why: "busy" })
    this.inviting = inviting
    this.follow(
      paired
        .then(
          ({ name }) => over({ name }),
          (error: unknown) => over({ why: error instanceof Error ? error.message : "" }),
        )
        .finally(() => {
          if (this.inviting === inviting) this.inviting = undefined
        }),
    )
  }

  private async letIn(proof: PasskeyProof) {
    const inviting = this.inviting
    const asked = inviting?.asked
    if (!inviting || !asked) return
    inviting.asked = undefined
    const yes = await provesPasskey(proof, {
      challenge: asked.challenge,
      passkey: this.device!.passkey!,
      site: this.identity.site,
      passkeys: this.identity.passkeys,
    })
    asked.answer(yes && !this.over)
  }

  private busy(id: number) {
    this.rejectAssistant(id, 429, "This machine is busy. Try again in a second.")
  }

  private rejectAssistant(id: number, status: number, error: string) {
    this.live.get(id)?.stop()
    this.live.delete(id)
    this.mux!.control({
      t: "answer",
      id,
      status,
      headers: [
        ["content-type", "application/json"],
        ...(status === 429 ? [["retry-after", "1"]] : []),
      ],
    })
    this.mux!.send(id, JSON.stringify({ error }))
    this.mux!.finish(id)
  }

  /** An assistant asks for its tools and calls them. No route of throne's is within its reach. */
  private assist(id: number, path: string, asked: Control) {
    const mux = this.mux!
    const device = this.device!
    const stop = new AbortController()
    const method = `${String(asked.method).toUpperCase()} ${path}`
    const cancel = new AbortController()
    const slot = this.trust.reserveAssistant()
    if (!slot) return this.busy(id)
    let working = false
    const done = () => {
      this.live.delete(id)
      slot.release()
    }
    const serve = async (body: Message | undefined) => {
      if (method === "POST /confirm") {
        return this.trust.confirm(device)
          ? { status: 200, answer: { confirmed: true } }
          : { status: 403, answer: { error: "This grant expired." } }
      }
      if (
        !this.stands(device) &&
        !(method === "GET /tools" && this.trust.pending(device.key) === device)
      )
        return { status: 403, answer: { error: "This assistant is not connected." } }
      return serveAssistant(device.level ?? "read", method, body?.bytes, {
        ...this.deps,
        device: device.id,
        who: this.who!,
        signal: stop.signal,
        admitted: () => this.stands(device),
        flightSignal: () => AbortSignal.any([this.trust.grantSignal(device.key), cancel.signal]),
      })
    }
    const run = async (body: Message | undefined) => {
      working = true
      if (!slot.start()) {
        // Let a running request finish before returning a retryable error.
        await Bun.sleep(150)
        if (stop.signal.aborted) return done()
        if (!slot.start()) {
          working = false
          return this.busy(id)
        }
      }
      const { status, answer } = await serve(body).catch(() => ({
        status: 500,
        answer: { error: "it failed" },
      }))
      working = false
      if (stop.signal.aborted) return done()
      let json = JSON.stringify(answer)
      if (Buffer.byteLength(json) > assistantMessageLimit)
        json = JSON.stringify({
          isError: true,
          content: [
            { type: "text", text: "The answer exceeds the 4 MiB limit. Ask for a smaller result." },
          ],
        })
      const room = await slot.answer(Buffer.byteLength(json), stop.signal)
      if (stop.signal.aborted) return
      if (!room) {
        // Never invite a retry of a tool that may already have acted.
        if (method === "GET /tools") return this.busy(id)
        json = JSON.stringify({
          isError: true,
          content: [
            {
              type: "text",
              text: "The tool ran, but the machine is busy sending large answers. Check the result before repeating it.",
            },
          ],
        })
      }
      mux.control({
        t: "answer",
        id,
        status,
        bytes: Buffer.byteLength(json),
        headers: [["content-type", "application/json"]],
      })
      // Hold the slot while the receiver drains its window. Without this, a slow
      // receiver can leave any number of large answers queued on the machine.
      mux.send(id, json, () =>
        queueMicrotask(() => {
          if (stop.signal.aborted) return
          done()
          mux.finish(id)
        }),
      )
    }
    this.live.set(id, {
      acceptPart: slot.acceptPart,
      message: (message) => {
        // A request has exactly one body. Ignore additional messages while its tool runs.
        mux.drop(id)
        this.follow(run(message))
      },
      stop: (explicit) => {
        if (explicit) cancel.abort()
        stop.abort()
        // Non-cancellable work still counts until it actually returns.
        if (!working) done()
      },
    })
    if (asked.body === true) mux.hear(id)
    else this.follow(run(undefined))
  }

  private request(id: number, path: string, asked: Control) {
    const mux = this.mux!
    const method = String(asked.method).toUpperCase()
    const decision = decide(method, path, this.deps.actions(), !this.who!.owner)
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
    const serve = async (body: Message | undefined) => {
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
      if (why) return refuse(why)
      await this.answer(id, request, decision, stop.signal)
    }
    const run = (body: Message | undefined) =>
      this.follow(
        serve(body)
          .catch(() => {
            if (!stop.signal.aborted) mux.finish(id, 1011)
          })
          .finally(() => this.live.delete(id)),
      )
    this.live.set(id, {
      message: (message) => {
        if (asked.body === true) run(message)
      },
      stop: () => stop.abort(),
    })
    if (asked.body === true) mux.hear(id)
    else run(undefined)
  }

  private async answer(
    id: number,
    request: Request,
    { url, action }: Extract<Decision, { ok: true }>,
    signal: AbortSignal,
  ) {
    const mux = this.mux!
    const response = await masked(action, await this.deps.serve(request, url, this.who!))
    if (signal.aborted) return letGo(response)
    if (response.headers.get("content-type")?.startsWith("text/event-stream")) {
      // A stream is opened, not requested: nobody would read this one to its end.
      letGo(response)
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
    this.follow(
      this.stream(id, decision.url, stop)
        .catch(() => {
          if (!stop.signal.aborted) mux.finish(id, 1011)
        })
        .finally(() => this.live.delete(id)),
    )
  }

  private async stream(id: number, url: URL, stop: AbortController) {
    const mux = this.mux!
    const request = new Request(url, {
      headers: { accept: "text/event-stream" },
      signal: stop.signal,
    })
    const response = await this.deps.serve(request, url, this.who!)
    const kind = response.headers.get("content-type") ?? ""
    if (!response.ok || !response.body || !kind.startsWith("text/event-stream")) {
      letGo(response)
      return mux.control({ t: "closed", id, code: 1008 })
    }
    if (stop.signal.aborted) return letGo(response)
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
    const who = this.who!
    let open = true
    let connection: Connection | undefined
    const end = () => {
      if (!open) return false
      open = false
      // As a socket does: the close is heard after whoever asked for it has returned.
      queueMicrotask(() => fromDoor(who, () => connection?.closed()))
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
          if (open && mux.behind(id) === 0) fromDoor(who, () => connection?.drained?.())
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
        fromDoor(who, () =>
          connection?.message(
            message.text ? new TextDecoder().decode(message.bytes) : Buffer.from(message.bytes),
          ),
        )
      },
      stop: end,
    })
    mux.hear(id)
    mux.control({ t: "began", id })
    connection = fromDoor(who, () => this.deps.connect(url, peer, who))
    if (!connection) peer.close(1008)
  }
}
