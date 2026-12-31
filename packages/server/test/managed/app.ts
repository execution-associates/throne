// The app's half for tests, over packages/link: what desktop/src-tauri/src/link does in Rust and
// packages/ui/src/linked/wire.ts in the page.
import {
  codeParts,
  commits,
  type Control,
  fromBase64url,
  fromJson,
  Initiator,
  type KeyPair,
  type Message,
  Mux,
  newKeyPair,
  type PairingOffer,
  pairingPattern,
  pairingPrologue,
  type PairingTold,
  type Passkey,
  type PasskeyProof,
  sessionPattern,
  sessionPrologue,
  type SessionProve,
  type SessionShown,
  sixWords,
  toJson,
} from "@throne/link"

const none = new Uint8Array()

/** A socket's payloads, one after another; null once it is over. */
export const payloads = (socket: WebSocket) => {
  socket.binaryType = "arraybuffer"
  const come: Array<Uint8Array | null> = []
  const waiting: Array<(one: Uint8Array | null) => void> = []
  const put = (one: Uint8Array | null) => {
    const next = waiting.shift()
    if (next) next(one)
    else come.push(one)
  }
  socket.addEventListener("message", ({ data }) => {
    if (typeof data !== "string") put(new Uint8Array(data as ArrayBuffer))
  })
  let code = 0
  socket.addEventListener("close", (event) => {
    code = event.code
    put(null)
  })
  return {
    next: () =>
      come.length > 0
        ? Promise.resolve(come.shift()!)
        : new Promise<Uint8Array | null>((resolve) => waiting.push(resolve)),
    opened: new Promise<void>((resolve, reject) => {
      socket.addEventListener("open", () => resolve())
      socket.addEventListener("error", () => reject(new Error("refused")))
    }),
    code: () => code,
  }
}

const dial = (site: string, path: string) =>
  new WebSocket(`${site.replace("http", "ws")}/api/link/app/${path}`)

export interface PinnedMachine {
  readonly id: string
  readonly key: Uint8Array
  readonly app: KeyPair
  /** What a browser's first session opens with. */
  readonly ticket?: string
}

/** Meets the machine that shows `code`; `compare` decides at the app's screen. */
export async function pairWith(
  site: string,
  code: string,
  {
    name = "test app",
    compare = () => true,
    app = newKeyPair(),
    browser,
    enrol = false,
  }: {
    enrol?: boolean
    name?: string
    compare?: (words: ReadonlyArray<string>) => boolean | Promise<boolean>
    app?: KeyPair
    /** A browser's: its passkey, or what it answers when it is asked for one. */
    browser?: (challenge: string) => { passkey: Passkey; proof: PasskeyProof }
  } = {},
): Promise<PinnedMachine> {
  const { room, key } = codeParts(code)
  const socket = dial(site, `pair?room=${room}`)
  const coming = payloads(socket)
  try {
    await coming.opened
    const handshake = new Initiator(pairingPattern, {
      staticKeypair: app,
      preSharedKeys: [key],
      prologue: pairingPrologue,
    })
    socket.send(handshake.hello())
    const reply = await coming.next()
    if (!reply) throw new Error("no machine with that code")
    const { message, remote } = handshake.read(reply)
    const offer = fromJson<PairingOffer>(message)
    if (enrol ? offer.opening !== "" : !commits(code, remote, fromBase64url(offer.opening)))
      throw new Error("not the code's machine")
    const { secure, last } = handshake.finish(
      toJson({ name, ...(browser ? { kind: "browser" } : {}) }),
    )
    socket.send(last)
    const words = sixWords({ machineKey: remote, appKey: app.public, binding: secure.binding })
    const same = await compare(words)
    socket.send(secure.seal(toJson({ t: same ? "same" : "differ" })))
    if (!same) throw new Error("differ")
    const told = async () => {
      const sealed = await coming.next()
      if (!sealed) throw new Error("the machine left")
      return fromJson<PairingTold>(secure.open(sealed))
    }
    let agreed = await told()
    if (agreed.t === "passkey" && browser) {
      socket.send(secure.seal(toJson({ t: "passkey", ...browser(agreed.challenge) })))
      agreed = await told()
    }
    if (agreed.t !== "agreed") throw new Error(agreed.t)
    socket.send(secure.seal(toJson({ t: "kept" })))
    const done = await told()
    if (done.t !== "done") throw new Error(done.t)
    return {
      id: offer.machine,
      key: remote,
      app,
      ...(done.ticket ? { ticket: done.ticket } : {}),
    }
  } finally {
    socket.close()
  }
}

/** One session, as the page has it. */
export class TestApp {
  readonly said: Control[] = []
  private readonly streams = new Map<
    number,
    {
      control: (message: Control) => void
      message: (message: Message) => void
      over: (code: number) => void
    }
  >()
  private next = 1
  /** This channel's handshake, which a challenge on it is bound to. */
  binding: Uint8Array = none
  private constructor(
    private readonly socket: WebSocket,
    readonly mux: Mux,
    readonly closed: Promise<number>,
  ) {}

  static async open(
    site: string,
    { id, key, app }: PinnedMachine,
    {
      as = id,
      prove,
      says,
      told,
      ready: opened,
    }: {
      as?: string
      /** What the handshake's last message carries. */
      says?: Uint8Array
      /** Every control message, with the channel it came on. */
      told?: (message: Control, app: TestApp) => void
      /** Once the channel is sealed, before anything comes back on it. */
      ready?: (app: TestApp) => void
      /** A browser's answer to what it is asked before it is let in; undefined says nothing. */
      prove?: (asked: SessionProve, app: TestApp) => SessionShown | undefined
    } = {},
  ): Promise<TestApp> {
    const socket = dial(site, `connect?machine=${id}`)
    const coming = payloads(socket)
    await coming.opened
    const handshake = new Initiator(sessionPattern, {
      staticKeypair: app,
      remoteStaticPublicKey: key,
      prologue: sessionPrologue(as),
    })
    socket.send(handshake.hello())
    const reply = await coming.next()
    if (!reply) throw new Error("refused")
    handshake.read(reply)
    const { secure, last } = handshake.finish(says ?? none)
    socket.send(last)
    const ready = Promise.withResolvers<void>()
    const over = Promise.withResolvers<number>()
    const one: { app?: TestApp } = {}
    const mux = new Mux((plain) => socket.send(secure.seal(plain)), {
      control: (message) => {
        one.app!.said.push(message)
        told?.(message, one.app!)
        if (message.t === "opened") ready.resolve()
        if (message.t === "prove") {
          const shown = prove?.(message as unknown as SessionProve, one.app!)
          if (shown) one.app!.control(shown as Control)
        }
        one.app!.streams.get(Number(message.id))?.control(message)
      },
      message: (stream, message) => one.app!.streams.get(stream)?.message(message),
      over: (stream, code) => one.app!.streams.get(stream)?.over(code),
      broken: () => socket.close(),
    })
    const made = (one.app = new TestApp(socket, mux, over.promise))
    made.binding = secure.binding
    opened?.(made)
    void (async () => {
      for (;;) {
        const sealed = await coming.next()
        if (!sealed) break
        mux.receive(secure.open(sealed))
      }
      const why = made.said.find((message) => message.t === "ended")?.why
      ready.reject(new Error(`refused${why ? `: ${String(why)}` : ""}`))
      // As the page's end does: what was open ends with the channel (linked/wire.ts).
      for (const stream of made.streams.values()) stream.over(1006)
      over.resolve(coming.code())
    })()
    await ready.promise
    return made
  }

  control(message: Control) {
    this.mux.control(message)
  }

  async request(method: string, path: string, body?: unknown, closeOnReply = false) {
    const id = this.next++
    const answered = Promise.withResolvers<{ status: number; headers: Headers }>()
    const parts: Uint8Array[] = []
    const over = Promise.withResolvers<void>()
    this.streams.set(id, {
      control: (message) =>
        message.t === "answer"
          ? answered.resolve({
              status: Number(message.status),
              headers: new Headers(message.headers as Array<[string, string]>),
            })
          : answered.reject(new Error("refused")),
      message: ({ bytes }) => {
        parts.push(bytes)
        if (closeOnReply) {
          // A stateless site closes as soon as it has the answer, before acknowledging it.
          this.mux.end()
          this.close()
          over.resolve()
        }
      },
      over: (code) => {
        answered.reject(new Error("ended"))
        if (code === 1000) over.resolve()
        else over.reject(new Error("ended"))
      },
    })
    over.promise.catch(() => undefined)
    this.mux.hear(id)
    this.mux.control({
      t: "request",
      id,
      method,
      path,
      headers: body === undefined ? {} : { "content-type": "application/json" },
      body: body !== undefined,
    })
    if (body !== undefined) this.mux.send(id, JSON.stringify(body))
    const answer = await answered.promise
    await over.promise
    const text = Buffer.concat(parts).toString()
    return { ...answer, text, json: <T>() => JSON.parse(text) as T }
  }

  /** A socket or a stream: what it said so far, and a way to speak. */
  open(path: string) {
    const id = this.next++
    const heard: string[] = []
    const over = Promise.withResolvers<number>()
    this.streams.set(id, {
      control: (message) => message.t === "closed" && over.resolve(Number(message.code)),
      message: ({ bytes }) => void heard.push(Buffer.from(bytes).toString()),
      over: (code) => over.resolve(code),
    })
    this.mux.hear(id)
    this.mux.control({ t: "open", id, path })
    return {
      heard: () => heard.join(""),
      over: over.promise,
      send: (data: string | Uint8Array) => this.mux.send(id, data),
      close: () => this.mux.control({ t: "close", id }),
    }
  }

  close() {
    this.socket.close()
  }
}
