// The page's way to its machine: requests, streams and sockets as numbered streams of one
// session (packages/link/src/mux.ts), which the app seals before any of it leaves this computer
// (desktop/src-tauri/src/link). The page's own `fetch`, `EventSource` and `WebSocket` are put
// over it (embed/shims.ts), so the rest of the UI asks as it does everywhere.
import { type Control, Mux } from "@throne/link/mux"
import { defaultTimes } from "@throne/link/talk"
import type {
  InviteTold,
  PasskeyProof,
  SessionEnded,
  SessionOpened,
  SessionProve,
  Times,
  TimesTold,
} from "@throne/link/talk"
import type { Arrived } from "../embed/bridge.ts"

/** One session as the app gives it: plain messages, in order, both ways. */
export interface Session {
  send(plain: Uint8Array): void
  close(): void
}
export type OpenSession = (on: {
  readonly plain: (plain: Uint8Array) => void
  readonly over: () => void
}) => Promise<Session>

export type LinkState =
  | { readonly at: "opening" }
  | { readonly at: "open"; readonly machine: string; readonly version: string }
  /** Tried again by itself; `why` is the app's word for it. */
  | { readonly at: "lost"; readonly why: string }
  /** Until the person opens it again. */
  | { readonly at: "locked" }
  | { readonly at: "revoked" }
  /** This machine takes apps only, as its shell says. */
  | { readonly at: "apps-only" }
  /** The machine asks for the person's passkey: `prove` shows it. */
  | { readonly at: "passkey" }

/** The link went while something was asked: whether it was done is not known. */
export class Lost extends Error {}

interface Live {
  readonly control: (message: Control) => void
  readonly message: (message: { text: boolean; bytes: Uint8Array<ArrayBuffer> }) => void
  readonly over: (code: number) => void
}

const over_ = (why: SessionEnded["why"]) =>
  why === "revoked" || why === "apps-only" ? why : "locked"

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const bodyless = [101, 204, 205, 304]
/** The person's touch is told this often, while they touch. */
const activeMs = 20_000

export class Link {
  private mux: Mux | undefined
  private session: Session | undefined
  private readonly live = new Map<number, Live>()
  private next = 1
  private ready = Promise.withResolvers<void>()
  private touched = Date.now()
  private told = 0
  /** When this session was opened, as it was heard here. */
  private opened = 0
  private unlocked = Date.now()
  private working = false
  /** How long the machine stays open, as it said last. It is the one that counts them. */
  times: Times = defaultTimes
  people = false
  sharing = false
  private ownerReply: ((answer: Control) => void) | undefined
  private asking: Promise<void> = Promise.resolve()
  /** An answer nobody waits for any more: it names no request, so the next is not sent before it. */
  private late: Promise<void> | undefined
  /**
   * One at a time, in turn: the machine answers one, and the settings load themselves again at any
   * moment, which must not refuse a press. What waited while the link went is lost with it.
   */
  owner(
    action: string,
    args: Record<string, unknown>,
    prove: (asked: SessionProve) => Promise<PasskeyProof>,
  ): Promise<unknown> {
    const { mux } = this
    const answer = this.asking.then(() => {
      if (mux && this.mux !== mux) throw new Lost()
      return this.askOwner(mux, action, args, prove)
    })
    this.asking = answer.then(
      () => undefined,
      () => this.late,
    )
    return answer
  }

  private async askOwner(
    mux: Mux | undefined,
    action: string,
    args: Record<string, unknown>,
    prove: (asked: SessionProve) => Promise<PasskeyProof>,
  ): Promise<unknown> {
    const managingGuests = this.people && (action === "list_people" || action === "remove_person")
    if (!mux || (!this.sharing && !managingGuests && action !== "throne_updates"))
      throw new Error("Open the machine and try again.")
    const ask = (message: Control) =>
      new Promise<Control>((resolve, reject) => {
        if (this.mux !== mux) return reject(new Lost())
        const timer = setTimeout(() => {
          this.late = new Promise((come) => {
            this.ownerReply = () => {
              this.late = this.ownerReply = undefined
              come()
            }
          })
          reject(new Lost())
        }, 20000)
        this.ownerReply = (answer) => {
          clearTimeout(timer)
          resolve(answer)
        }
        mux.control(message)
      })
    try {
      let answer = await ask({ t: "owner", action, args })
      if (answer.t === "owner-prove") {
        const asked = {
          t: "prove",
          challenge: String(answer.challenge),
          passkey: String(answer.passkey),
        } as const
        // A prompt left open does not outlive its session, or the next one's requests wait for it.
        const proof = await new Promise<PasskeyProof>((resolve, reject) => {
          this.ownerReply = () => {
            if (!this.mux) reject(new Lost())
          }
          prove(asked).then(resolve, reject)
        })
        answer = await ask({ t: "owner-proof", proof })
      }
      if (answer.t === "owner-error" && !this.mux) throw new Lost()
      if (answer.t !== "owner-result")
        throw new Error(String(answer.error ?? "Check the machine and try again."))
      if (managingGuests && this.mux === mux) {
        const roster = answer.value as { sharing: boolean; people: unknown[] }
        this.sharing = roster.sharing
        this.people = roster.sharing || roster.people.length > 0
      }
      return answer.value
    } finally {
      if (!this.late) this.ownerReply = undefined
    }
  }
  private hearTimes: ((told: TimesTold) => void) | undefined
  /** The way back after a lost connection without another tap, once. */
  private ticket: string | undefined
  private hearInvite: ((told: InviteTold) => void) | undefined
  state: LinkState = { at: "opening" }

  constructor(
    private readonly dial: OpenSession,
    private readonly changed: (state: LinkState) => void,
    private readonly now: () => number = Date.now,
    /** Shows the person's passkey; only a browser is asked. */
    private readonly prove?: (asked: SessionProve) => Promise<PasskeyProof>,
    /** A browser's: what it comes back with now, and where a page loaded anew finds the next. */
    private readonly tickets?: {
      /** Asked for once, as the machine first wants it. */
      readonly first: () => Promise<string | undefined>
      readonly keep: (ticket: string) => void
      readonly drop: () => void
    },
  ) {}
  private begun = false
  /** Locked while it was being opened. */
  private stopped = false
  /** The ticket to come back with: the one of this page, or at first the one a page before it left. */
  private async spend(): Promise<string | undefined> {
    const { ticket } = this
    this.ticket = undefined
    if (ticket !== undefined || this.begun) return ticket
    this.begun = true
    return this.tickets?.first()
  }

  private set(state: LinkState) {
    this.state = state
    this.changed(state)
  }

  /** The person says it is they: opens the machine, and keeps it open through a lost connection. */
  unlock() {
    this.stopped = false
    this.unlocked = this.touched = this.now()
    void this.connect()
  }

  /** Closes it until the person opens it again. */
  lock() {
    // One that is on its way to being open doesn't get there.
    this.stopped = true
    this.ticket = undefined
    this.begun = true
    this.tickets?.drop()
    this.mux?.control({ t: "lock" })
    this.set({ at: "locked" })
    this.fell()
  }

  /** The person touched the page. */
  touch() {
    this.touched = this.now()
    if (!this.mux || this.touched - this.told < activeMs) return
    this.told = this.touched
    this.tell()
  }

  /**
   * When the person last touched the page, counted from the session's opening: the relay may hold
   * this back, and is not to make an old touch a new one by it. Before the opening is below nought.
   */
  private tell() {
    this.mux?.control({ t: "active", since: Math.round(this.touched - this.opened) })
  }

  private async connect() {
    if (this.working || this.mux) return
    this.working = true
    try {
      for (let tried = 0; ; tried++) {
        if (tried > 0) await pause(Math.min(500 * 2 ** (tried - 1), 10_000))
        const { at } = this.state
        if (at === "locked" && tried > 0) return
        if (
          this.now() - this.touched >= this.times.idle ||
          this.now() - this.unlocked >= this.times.longest
        )
          return this.set({ at: "locked" })
        if (tried === 0 && at !== "lost") this.set({ at: "opening" })
        try {
          await this.open()
          return
        } catch (error) {
          if (this.stopped) return this.set({ at: "locked" })
          if (["revoked", "apps-only", "locked"].includes(this.state.at)) return
          this.set({ at: "lost", why: error instanceof Error ? error.message : String(error) })
        }
      }
    } finally {
      this.working = false
    }
  }

  private async open() {
    const opened = Promise.withResolvers<SessionOpened>()
    let ended: SessionEnded["why"] | undefined
    let mux: Mux | undefined
    let gone = false
    const over = () => {
      if (gone) return
      gone = true
      // One that never opened: what the machine said of it stands, or it is tried again.
      if (this.mux !== mux && ended) this.set({ at: over_(ended) })
      opened.reject(new Error("unreachable"))
      if (this.mux !== mux || !mux) return
      if (ended) this.set({ at: over_(ended) })
      else if (this.state.at === "open") this.set({ at: "lost", why: "unreachable" })
      const again = this.state.at === "lost"
      this.fell()
      if (again) void this.connect()
    }
    // What comes before the session is known here is kept for it.
    const early: Uint8Array[] = []
    let timer: ReturnType<typeof setTimeout> | undefined
    const session = await this.dial({
      plain: (plain) => (mux ? mux.receive(plain) : void early.push(plain)),
      over,
    })
    const show = async (asked: SessionProve) => {
      const ticket = await this.spend()
      if (gone || this.stopped) {
        // Not shown to the machine, so it is as good as it was.
        if (!this.stopped) this.ticket ??= ticket
        return session.close()
      }
      if (ticket !== undefined) return mux!.control({ t: "resume", ticket })
      clearTimeout(timer)
      this.set({ at: "passkey" })
      void (this.prove?.(asked) ?? Promise.reject(new Error("no passkey here"))).then(
        (proof) => {
          if (this.state.at === "passkey") this.set({ at: "opening" })
          mux!.control({ t: "proof", proof })
        },
        () => {
          ended = "unproved"
          session.close()
        },
      )
    }
    mux = new Mux((plain) => session.send(plain), {
      control: (message) => {
        if (message.t === "opened") {
          this.people = message.sharing === true
          this.sharing = this.people && message.removalOnly !== true
          this.opened = this.now()
          return opened.resolve(message as unknown as SessionOpened)
        }
        if (message.t === "ended") {
          ended = message.why as SessionEnded["why"]
          this.ticket = undefined
          this.tickets?.drop()
          if (over_(ended) !== "locked") this.set({ at: over_(ended) })
          return
        }
        if (message.t === "prove") return void show(message as unknown as SessionProve)
        if (["invited", "meeting", "invite-over"].includes(message.t))
          return this.hearInvite?.(message as unknown as InviteTold)
        if (message.t.startsWith("owner-")) return this.ownerReply?.(message)
        if (message.t.startsWith("times-")) {
          const told = message as unknown as TimesTold
          if (told.t === "times-set") this.times = told.times
          return this.hearTimes?.(told)
        }
        this.live.get(Number(message.id))?.control(message)
      },
      message: (stream, message) => this.live.get(stream)?.message(message),
      over: (stream, code) => {
        const one = this.live.get(stream)
        this.live.delete(stream)
        one?.over(code)
      },
      broken: () => session.close(),
    })
    timer = setTimeout(() => opened.reject(new Error("unreachable")), 20_000)
    for (const plain of early) mux.receive(plain)
    try {
      const { name, version, ticket, spare, times } = await opened.promise
      if (this.stopped) {
        mux.control({ t: "lock" })
        this.set({ at: "locked" })
        throw new Error("locked")
      }
      this.ticket = ticket
      if (spare) this.tickets?.keep(spare)
      if (times) this.times = times
      this.mux = mux
      this.session = session
      // Numbers are a session's own.
      this.next = 1
      this.told = this.now()
      this.tell()
      this.set({ at: "open", machine: name, version })
      this.ready.resolve()
    } catch (error) {
      mux.end()
      session.close()
      throw error
    } finally {
      clearTimeout(timer)
    }
  }

  /** Everything on the session is over; what is asked from now on waits for the next. */
  private fell() {
    const { mux, session } = this
    this.mux = this.session = undefined
    this.ownerReply?.({ t: "owner-error" })
    if (!mux) return
    this.ready = Promise.withResolvers()
    const all = [...this.live.values()]
    this.live.clear()
    mux.end()
    session?.close()
    for (const one of all) one.over(1006)
  }

  /** Asks the machine for other times; longer ones take a tap, for which the press is fresh. */
  async setTimes(
    times: Times,
    prove: ((asked: SessionProve) => Promise<PasskeyProof>) | undefined,
  ): Promise<void> {
    const said = (says: Control) =>
      new Promise<TimesTold>((resolve) => {
        this.hearTimes = resolve
        this.mux?.control(says)
      })
    let told = await said({ t: "times", idle: times.idle, longest: times.longest })
    if (told.t === "times-prove") {
      const { challenge, passkey } = told
      const proof = await prove!({ t: "prove", challenge, passkey })
      told = await said({ t: "times-proof", proof } as unknown as Control)
    }
    if (told.t === "times-refused") throw new Error(told.why)
  }

  /** Lets another browser or phone in from here; what comes of it is told as it comes. */
  invite(hear: (told: InviteTold) => void) {
    this.hearInvite = hear
    this.mux?.control({ t: "invite" })
  }
  letIn(proof: PasskeyProof) {
    this.mux?.control({ t: "let-in", proof } as unknown as Control)
  }
  turnAway() {
    this.mux?.control({ t: "turn-away" })
  }

  /** `fetch` for throne's addresses. */
  async request(request: Request): Promise<Response> {
    const { pathname, search } = new URL(request.url)
    const reads = request.method === "GET" || request.method === "HEAD"
    const body = reads ? undefined : new Uint8Array(await request.arrayBuffer())
    for (let tried = 1; ; tried++) {
      if (!this.mux) {
        // A change is never kept to be sent later, when the person may no longer mean it.
        if (!reads) throw new Lost("Not connected to your machine. Nothing was changed.")
        await this.ready.promise
      }
      try {
        return await this.ask(request, pathname + search, body)
      } catch (error) {
        // Reading twice changes nothing; a change is asked for once.
        if (!(error instanceof Lost) || !reads || tried >= 3) throw error
      }
    }
  }

  private ask(request: Request, path: string, body: Uint8Array | undefined): Promise<Response> {
    const mux = this.mux!
    const id = this.next++
    const answer = Promise.withResolvers<Response>()
    let out: ReadableStreamDefaultController<Uint8Array> | undefined
    let begun = false
    const stream = new ReadableStream<Uint8Array>({
      start: (controller) => void (out = controller),
      cancel: () => {
        if (!this.live.delete(id)) return
        mux.control({ t: "close", id })
        mux.drop(id)
      },
    })
    this.live.set(id, {
      control: (message) => {
        if (message.t === "closed") {
          this.live.delete(id)
          return answer.reject(new Error("Too much is open at once. Close a page and try again."))
        }
        if (message.t !== "answer") return
        begun = true
        const status = Number(message.status)
        const bare = request.method === "HEAD" || bodyless.includes(status)
        const headers = (message.headers as Array<[string, string]>).filter(
          // The body arrives plain, whatever it was packed in at the machine.
          ([name]) => !["content-encoding", "transfer-encoding"].includes(name),
        )
        answer.resolve(new Response(bare ? null : stream, { status, headers }))
      },
      message: ({ bytes }) => out?.enqueue(bytes),
      over: (code) => {
        if (code === 1000) {
          if (!begun) answer.reject(new Error("The machine gave no answer."))
          return void out?.close()
        }
        const lost = new Lost(
          request.method === "GET" || request.method === "HEAD"
            ? "The connection was lost."
            : "The connection was lost before the machine answered. Look before you do it again.",
        )
        answer.reject(lost)
        if (begun) out?.error(lost)
      },
    })
    mux.hear(id)
    mux.control({
      t: "request",
      id,
      method: request.method,
      path,
      headers: Object.fromEntries(request.headers),
      body: body !== undefined,
    })
    if (body !== undefined) mux.send(id, body)
    return answer.promise
  }

  /** Opens a stream or a socket; what comes of it is heard until its close. */
  listen(path: string, hear: (event: Arrived) => void) {
    let id = 0
    let mux: Mux | undefined
    let over = false
    const start = () => {
      if (over) return
      if (!this.mux) return void this.ready.promise.then(start)
      mux = this.mux
      id = this.next++
      this.live.set(id, {
        control: (message) => {
          if (message.t === "began") hear({ type: "open" })
          if (message.t !== "closed") return
          this.live.delete(id)
          over = true
          hear({ type: "close", code: Number(message.code) })
        },
        message: ({ text, bytes }) =>
          hear(
            text
              ? { type: "text", data: new TextDecoder().decode(bytes) }
              : { type: "bytes", bytes },
          ),
        over: (code) => {
          over = true
          hear({ type: "close", code })
        },
      })
      mux.hear(id)
      mux.control({ t: "open", id, path })
    }
    start()
    return {
      send: (data: string | Uint8Array) => {
        if (!over && mux && mux === this.mux) mux.send(id, data)
      },
      close: () => {
        if (over) return
        over = true
        if (!mux || !this.live.delete(id)) return
        mux.control({ t: "close", id })
        mux.drop(id)
      },
    }
  }
}
