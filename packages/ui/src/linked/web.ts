// The page in an ordinary browser, at the site that carries its messages. It speaks the same
// sealed channel as the desktop app does, from its first byte to its last, with keys the site
// never sees; what the site serves besides the relay is this page itself (docs/development.md,
// The link: what that means).
import {
  type AssistantLevel,
  codeParts,
  commits,
  deadMs,
  fromBase64url,
  fromJson,
  Initiator,
  type KeyPair,
  newKeyPair,
  type PairingOffer,
  type PairingSaid,
  type PairingTold,
  pairingPattern,
  pairingPrologue,
  type Passkey,
  type PasskeyProof,
  ping,
  pingMs,
  randomBytes,
  readCode,
  type Secure,
  type SessionProve,
  sessionPattern,
  sessionPrologue,
  sixWords,
  toBase64url,
  toJson,
  tokenHash,
} from "@throne/link"
import { type Control, Mux } from "@throne/link/mux"
import {
  type Address,
  type Assistants,
  type CloudSite,
  type Host,
  type Machine,
  passkeyKey,
  type Seen,
} from "./host.ts"
import {
  dropMachine,
  dropOrder,
  dropToken,
  dropTickets,
  keepMachine,
  keepTicket,
  keepToken,
  machinesOf,
  newOwnKey,
  orderOf,
  type OwnKey,
  type PendingOrder,
  place,
  prepareOrder,
  takeTicket,
  tokenOf,
  usable,
} from "./keep.ts"
import { onSite, whyFrom } from "./why.ts"
import type { OpenSession, Session } from "./wire.ts"

/** This browser's other tabs of the page: signed out in one is signed out in all. */
const otherTabs =
  typeof BroadcastChannel === "undefined" ? undefined : new BroadcastChannel("throne-signed-out")

/** The browser's own ways, from before the page's are put over the link. */
const ask = window.fetch.bind(window)
const Socket = window.WebSocket

const assistantFailure = async (response: Response) => {
  const body = (await response.json().catch(() => null)) as { code?: unknown } | null
  if (body?.code === "machine_address" || body?.code === "expired") return new Error(body.code)
  return new Error("unreachable")
}

const json = async <T>(path: string, init: RequestInit = {}): Promise<T> => {
  let answer: Response
  try {
    answer = await ask(path, { ...init, signal: AbortSignal.timeout(20_000) })
  } catch {
    throw new Error("unreachable")
  }
  if (answer.status === 401) throw new Error("signed-out")
  // The site's own words for it, where it has some.
  if (answer.status === 402) {
    const { why } = (await answer.json().catch(() => ({}))) as { why?: unknown }
    const said = whyFrom(why)
    if (said) throw new Error(`${said.title}. ${said.text}`)
  }
  if (!answer.ok && path.startsWith("/api/assistant/")) throw await assistantFailure(answer)
  if (!answer.ok) throw new Error(answer.status === 409 ? "other-account" : "unreachable")
  return (await answer.json()) as T
}
const post = (body: unknown): RequestInit => ({
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
})

/** To the site itself, by the browser's own way and with its session, never through a machine. */
const feedback: NonNullable<Host["feedback"]> = async (said, cloudId) => {
  const init = post(said)
  const answer = await ask("/api/feedback", {
    ...(cloudId ? named(cloudId, init) : init),
    redirect: "error",
    signal: AbortSignal.timeout(20_000),
  }).catch(() => undefined)
  if (answer?.ok) return null
  if (answer?.status === 401) return "You are signed out. Sign in again, then send it."
  if (answer?.status === 409) return "Your account changed. Sign back in to send this feedback."
  if (answer?.status === 429) return "That is a lot at once. Send it again in a while."
  return "It didn't reach us. Try again in a moment."
}

interface User {
  readonly id: string
  readonly email: string
}
/** Who is signed in at the site here. Kept after that has ended: the relay's token is its own. */
const lastUser = "throne-open-user"
const user = async (): Promise<User | null> => {
  const told = await json<{ user: User | null }>("/api/me").catch((error: unknown) => {
    if ((error as Error).message === "signed-out") return { user: null }
    throw error
  })
  if (told.user) localStorage.setItem(lastUser, told.user.id)
  return told.user
}
const here = () => localStorage.getItem(lastUser) ?? ""

const token = async () => {
  const kept = await tokenOf(here())
  if (!kept) throw new Error("signed-out")
  return kept.token
}
const authorized = async (init: RequestInit = {}): Promise<RequestInit> => ({
  ...init,
  headers: {
    ...(init.headers as Record<string, string>),
    authorization: `Bearer ${await token()}`,
  },
  credentials: "omit",
})

/** What this browser calls itself, for the lists it shows up in. */
export const browserName = (agent = navigator.userAgent): string => {
  const of = (pairs: ReadonlyArray<readonly [RegExp, string]>) =>
    pairs.find(([pattern]) => pattern.test(agent))?.[1]
  const browser =
    of([
      [/Edg/, "Edge"],
      [/Firefox|FxiOS/, "Firefox"],
      [/Chrome|CriOS/, "Chrome"],
      [/Safari/, "Safari"],
    ]) ?? "A browser"
  const system = of([
    [/iPhone/, "iPhone"],
    [/iPad/, "iPad"],
    [/Android/, "Android"],
    [/Mac/, "Mac"],
    [/Windows/, "Windows"],
    [/Linux/, "Linux"],
  ])
  return system ? `${browser} on ${system}` : browser
}

/** Payloads from the relay, one after another; null once it is over. */
const connect = async (path: string) => {
  const url = new URL(path, location.href)
  url.protocol = url.protocol.replace("http", "ws")
  // A page can send no header with a socket but this one, and an address would be logged.
  const socket = new Socket(url, ["throne-link", await token()])
  socket.binaryType = "arraybuffer"
  const come: Array<Uint8Array | null> = []
  let hear: ((payload: Uint8Array | null) => void) | undefined
  let heard = Date.now()
  const put = (payload: Uint8Array | null) => (hear ? hear(payload) : void come.push(payload))
  const beat = setInterval(() => {
    if (Date.now() - heard > deadMs) return socket.close()
    if (socket.readyState === 1) socket.send(ping)
  }, pingMs)
  socket.addEventListener("message", ({ data }) => {
    heard = Date.now()
    if (typeof data !== "string") put(new Uint8Array(data as ArrayBuffer))
  })
  socket.addEventListener("close", () => {
    clearInterval(beat)
    put(null)
  })
  await new Promise<void>((resolve, reject) => {
    socket.addEventListener("open", () => resolve())
    // Why is not said to a page.
    socket.addEventListener("error", () => reject(new Error("refused")))
  })
  return {
    send: (payload: Uint8Array<ArrayBuffer>) => socket.send(payload),
    close: () => socket.close(),
    next: () =>
      come.length > 0
        ? Promise.resolve(come.shift()!)
        : new Promise<Uint8Array | null>((resolve) => {
            hear = (payload) => {
              hear = undefined
              resolve(payload)
            }
          }),
    /** From now on each as it comes. */
    each: (take: (payload: Uint8Array | null) => void) => {
      hear = take
      for (const payload of come.splice(0)) take(payload)
    },
  }
}
type Line = Awaited<ReturnType<typeof connect>>

const within = async <T>(ms: number, work: Promise<T>): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("unreachable")), ms)
      }),
    ])
  } finally {
    clearTimeout(timer)
  }
}

/** Where the person's passkey is at home: the sign-in's own address, or this one. */
let home: Promise<string> | undefined
const passkeysAt = () =>
  (home ??= json<{ passkeys?: string }>("/.well-known/throne").then(
    ({ passkeys }) => passkeys ?? location.origin,
    () => {
      home = undefined
      return location.origin
    },
  ))

/**
 * For a browser that shows a passkey only on its own site: a small window there asks for it and
 * hands back what it signed. The machine takes it from that address as from this one.
 */
const signElsewhere = (at: string, challenge: string, ids: ReadonlyArray<string>) =>
  new Promise<PasskeyProof>((resolve, reject) => {
    const id = toBase64url(randomBytes(9))
    const opened = window.open(`${at}/sign`, "throne-passkey", "popup,width=440,height=560")
    if (!opened) return reject(new Error("no-window"))
    const done = (settle: () => void) => {
      clearInterval(watch)
      window.removeEventListener("message", hear)
      opened.close()
      settle()
    }
    const hear = ({ origin, source, data }: MessageEvent) => {
      if (origin !== at || source !== opened) return
      const said = data as { type?: unknown; id?: unknown; credential?: PasskeyProof }
      if (said.type === "passkey-ready")
        return opened.postMessage({ type: "passkey-sign", id, challenge, allow: ids }, at)
      if (said.id !== id) return
      if (said.type === "passkey-signed" && said.credential) done(() => resolve(said.credential!))
      if (said.type === "passkey-failed")
        done(() => reject(new DOMException("closed", "NotAllowedError")))
    }
    const watch = setInterval(() => {
      if (opened.closed) done(() => reject(new DOMException("closed", "NotAllowedError")))
    }, 500)
    window.addEventListener("message", hear)
  })

/** The person's passkey over one challenge of a machine's. Needs a press in some browsers. */
const sign = async (challenge: string, ids: ReadonlyArray<string>): Promise<PasskeyProof> => {
  const at = await passkeysAt()
  let given: PublicKeyCredential | null
  try {
    given = (await navigator.credentials.get({
      publicKey: {
        challenge: fromBase64url(challenge),
        rpId: new URL(at).hostname,
        userVerification: "required",
        timeout: 110_000,
        allowCredentials: ids.map((id) => ({ type: "public-key", id: fromBase64url(id) })),
      },
    })) as PublicKeyCredential | null
  } catch (error) {
    // This browser does not know that the two addresses belong together.
    if (at !== location.origin && error instanceof DOMException && error.name === "SecurityError")
      return signElsewhere(at, challenge, ids)
    throw error
  }
  if (!given) throw new Error("no-passkey")
  const { clientDataJSON, authenticatorData, signature } =
    given.response as AuthenticatorAssertionResponse
  const text = (bytes: ArrayBuffer) => toBase64url(new Uint8Array(bytes))
  return {
    id: given.id,
    rawId: given.id,
    type: "public-key",
    response: {
      clientDataJSON: text(clientDataJSON),
      authenticatorData: text(authenticatorData),
      signature: text(signature),
    },
    clientExtensionResults: {},
  }
}

/** One handshake, until both ends have kept their keys. */
interface Meeting {
  readonly order?: string
  readonly user: string
  readonly line: Line
  readonly secure: Secure
  readonly machine: {
    readonly id: string
    readonly name: string
    readonly key: Uint8Array<ArrayBuffer>
  }
  readonly own: OwnKey
}
let meeting: Meeting | undefined

const pair: Host["pair"] = async (typed) => {
  const code = readCode(typed)
  if (!code) throw new Error("wrong-code")
  return meet(code, await newOwnKey())
}

const meet = async (code: string, own: OwnKey, pending?: PendingOrder) => {
  const account = here()
  if (pending && pending.user !== account) throw new Error("other-account")
  const { room, key } = codeParts(code)
  const held = await usable(own)
  let line: Line
  try {
    line = await connect(`/api/link/app/pair?room=${room}`)
  } catch (error) {
    if ((error as Error).message === "signed-out") throw error
    // Nobody is in that room, or the site is not there at all.
    const { why } = await json<{ why?: unknown }>("/api/link/app/me", await authorized())
    const said = whyFrom(why)
    throw new Error(said ? `${said.title}. ${said.text}` : "wrong-code")
  }
  try {
    const handshake = new Initiator(pairingPattern, {
      staticKeypair: held,
      preSharedKeys: [key],
      prologue: pairingPrologue,
    })
    line.send(handshake.hello())
    const reply = await within(20_000, line.next())
    if (!reply) throw new Error("wrong-code")
    const { message, remote } = handshake.read(reply)
    const offer = fromJson<PairingOffer>(message)
    if (pending ? offer.opening !== "" : !commits(code, remote, fromBase64url(offer.opening)))
      throw new Error("The machine that answered is not the one with that code.")
    // Before anything is kept, and before the machine is told who this is.
    const name = place(await machinesOf(account), {
      id: offer.machine,
      name: offer.name,
      key: remote,
    })
    await handshake.prepare()
    const { secure, last } = handshake.finish(toJson({ name: browserName(), kind: "browser" }))
    line.send(last)
    meeting = {
      line,
      secure,
      own,
      user: account,
      ...(pending ? { order: pending.order } : {}),
      machine: { id: offer.machine, name, key: remote },
    }
    return {
      name,
      words: sixWords({ machineKey: remote, appKey: held.public, binding: secure.binding }),
    }
  } catch (error) {
    line.close()
    throw error
  }
}

const say = ({ line, secure }: Meeting, said: PairingSaid) => line.send(secure.seal(toJson(said)))

const answer: Host["answer"] = async (same) => {
  if (meeting) say(meeting, { t: same ? "same" : "differ" })
}

const paired: Host["paired"] = async (tap) => {
  const at = meeting
  if (!at) throw new Error("differ")
  const told = async (): Promise<PairingTold> => {
    const sealed = await at.line.next()
    if (!sealed) throw new Error("differ")
    return fromJson<PairingTold>(at.secure.open(sealed))
  }
  const refused = (one: PairingTold) => {
    const why = one.t === "refused" ? one.why : undefined
    return new Error(why ?? "differ")
  }
  let kept = false
  try {
    let next = await told()
    if (at.order && next.t !== "passkey") throw refused(next)
    if (next.t === "passkey") {
      const { challenge } = next
      // The machine checks these against what the passkey signs, so a wrong one lets nobody in.
      const known = await json<ReadonlyArray<Passkey>>("/api/link/passkeys")
      await new Promise<void>((resolve) =>
        tap(async () => {
          const proof = await sign(
            challenge,
            known.map((one) => one.id),
          )
          const passkey = known.find((one) => one.id === proof.id)
          if (!passkey) throw new Error("no-passkey")
          say(at, { t: "passkey", passkey, proof })
          resolve()
        }),
      )
      next = await told()
    }
    if (next.t !== "agreed") throw refused(next)
    const { machine, own, order } = at
    if (here() !== at.user) throw new Error("other-account")
    const claim = await authorized(
      post({ id: machine.id, name: machine.name, tokenHash: next.tokenHash, order }),
    )
    const register = () => json("/api/link/app/machines", claim)
    await register().catch((error: unknown) => {
      if (!order || !(error instanceof Error) || error.message !== "unreachable") throw error
      return register()
    })
    await keepMachine({ user: at.user, ...machine, own, ...(order ? { order } : {}) })
    kept = true
    say(at, { t: "kept" })
    const done = await told()
    if (done.t !== "done") throw refused(done)
    kept = false
    if (order) await dropOrder(at.user, order)
    // Asked for once there is something to lose: some browsers clear what a site kept.
    void navigator.storage?.persist?.().catch(() => false)
    const { ticket } = done
    return { id: machine.id, name: machine.name, ...(ticket ? { ticket } : {}) }
  } finally {
    // The machine did not take it after all.
    // Enrolment is one-shot. If the last reply was lost, this may be our only way back in.
    if (kept && !at.order) await dropMachine(at.user, at.machine.id)
    meeting = undefined
    at.line.close()
  }
}

/**
 * An assistant's way in: a key made here, which the machine is asked to let in with one tap, and
 * the site then holds sealed, so that only the assistant's own token opens it.
 */
const letIn = async (
  machine: Machine,
  key: KeyPair,
  name: string,
  level: AssistantLevel,
  approve: () => Promise<string>,
) => {
  let session: Session | undefined
  const end = Promise.withResolvers<string>()
  let grant: string | undefined
  let first = true
  const early: Uint8Array[] = []
  let mux: Mux | undefined
  session = await sessions(machine.id)({
    plain: (plain) => (mux ? mux.receive(plain) : void early.push(plain)),
    over: () => end.reject(new Error("unreachable")),
  })
  mux = new Mux((plain) => session!.send(plain), {
    control: (message) => {
      // A new key stays pending until the site has accepted this connection. Closing the
      // channel on refusal or interruption discards the pending key on the machine.
      if (message.t === "assistant-in" && grant === undefined) {
        grant = String(message.id)
        void approve()
          .then(end.resolve)
          .catch((error: unknown) => {
            if (error instanceof Error && ["machine_address", "expired"].includes(error.message))
              return end.reject(error)
            end.reject(
              new Error("The site could not connect this assistant. Try connecting again."),
            )
          })
        return
      }
      if (message.t === "ended")
        return end.reject(new Error(message.why === "unproved" ? "passkey" : String(message.why)))
      if (message.t !== "prove") return
      if (first) {
        if (message.guest === true)
          return end.reject(new Error("Only the owner can connect an assistant to this machine."))
        if (level === "full" && message.fullAssistant !== true)
          return end.reject(
            new Error("Update Throne on this machine before connecting an assistant."),
          )
        first = false
        return mux!.control({ t: "assistant", key: toBase64url(key.public), name, level })
      }
      const { challenge, passkey } = message as unknown as SessionProve
      sign(challenge, [passkey]).then(
        (proof) => mux!.control({ t: "proof", proof } as unknown as Control),
        (error: unknown) => end.reject(error),
      )
    },
    message: () => undefined,
    over: () => undefined,
    broken: () => session!.close(),
  })
  for (const plain of early) mux.receive(plain)
  try {
    return await end.promise
  } finally {
    mux.end()
    session.close()
  }
}

/** The sign-in, and back to where this page is. */
const toSignIn = () =>
  location.assign(`/api/signin/start?to=${encodeURIComponent(location.pathname + location.search)}`)

const assistants: Assistants = {
  ask: async (request) => {
    // Signed in where assistants ask, and not yet here: that takes no tap.
    if (!(await user())) {
      toSignIn()
      return new Promise<never>(() => undefined)
    }
    return json("/api/assistant/ask", post({ request }))
  },
  allow: async (request, machine, name, level) => {
    const kept = (await machinesOf(here())).find((one) => one.id === machine.id)
    if (!kept) throw new Error("signed-out")
    const key = newKeyPair()
    return letIn(machine, key, name, level, async () => {
      const { url } = await json<{ url: string }>(
        "/api/assistant/allow",
        post({
          request,
          level,
          machine: machine.id,
          machineName: machine.name,
          machineKey: toBase64url(kept.key),
          key: toBase64url(key.secret),
        }),
      )
      return url
    })
  },
  allowCloud: async (request) => {
    const answer = await ask("/api/assistant/allow-cloud", post({ request, level: "full" }))
    if (answer.ok) {
      sessionStorage.removeItem(passkeyKey)
      return ((await answer.json()) as { url: string }).url
    }
    if (answer.status === 403 || answer.status === 423) {
      sessionStorage.setItem(passkeyKey, request)
      location.assign(
        `/api/signin/start?fresh&to=${encodeURIComponent(location.pathname + location.search)}`,
      )
      return new Promise<never>(() => undefined)
    }
    throw await assistantFailure(answer)
  },
  refuse: async (request) => {
    const { url } = await json<{ url: string }>("/api/assistant/refuse", post({ request }))
    sessionStorage.removeItem(passkeyKey)
    return url
  },
}

const seen = async (): Promise<ReadonlyArray<Seen>> =>
  json("/api/link/app/machines", await authorized())

const sessions =
  (id: string): OpenSession =>
  async ({ plain, over }) => {
    const machine = (await machinesOf(here())).find((one) => one.id === id)
    if (!machine) throw new Error("signed-out")
    let line: Line
    try {
      line = await connect(`/api/link/app/connect?machine=${id}`)
    } catch (error) {
      if ((error as Error).message === "signed-out") throw error
      // A socket that was refused says nothing: the site is asked.
      throw new Error(
        (await seen()).find((one) => one.id === id)?.online ? "unreachable" : "offline",
      )
    }
    try {
      const handshake = new Initiator(sessionPattern, {
        staticKeypair: await usable(machine.own),
        remoteStaticPublicKey: machine.key,
        prologue: sessionPrologue(id),
      })
      line.send(handshake.hello())
      const reply = await within(20_000, line.next())
      if (!reply) throw new Error("offline")
      handshake.read(reply)
      await handshake.prepare()
      const { secure, last } = handshake.finish(new Uint8Array())
      line.send(last)
      let open = true
      const end = () => {
        if (!open) return
        open = false
        line.close()
        over()
      }
      line.each((sealed) => {
        if (!open) return
        if (!sealed) return end()
        try {
          plain(secure.open(sealed))
        } catch {
          // Changed, repeated or left out on its way: nothing after it is worth hearing.
          end()
        }
      })
      return {
        send: (one) => open && line.send(secure.seal(one)),
        // What was said last goes first: the word that a page is locked, say.
        close: () => setTimeout(end, 50),
      }
    } catch (error) {
      line.close()
      throw error
    }
  }

/** The same, of this machine alone: the site does nothing to another (machines/cloud.ts, `names`). */
const named = (id: string, init: RequestInit): RequestInit => {
  const headers = new Headers(init.headers)
  headers.set("throne-machine", id)
  return { ...init, headers }
}
const cloud: CloudSite = {
  about: async () => {
    const answer = await ask("/api/cloud", { signal: AbortSignal.timeout(20_000) })
    // A site that knows of no cloud machines has none.
    if (answer.status === 404) return null
    if (!answer.ok) throw new Error("unreachable")
    return (
      ((await answer.json()) as { machine?: Awaited<ReturnType<CloudSite["about"]>> }).machine ??
      null
    )
  },
  touch: (id) => json("/api/cloud/touch", named(id, post({}))),
  lock: async (id) => {
    const answer = await ask("/api/cloud/lock", { ...named(id, post({})), keepalive: true })
    // Whoever is signed out, or has none any more or another, has it closed as well.
    if (answer.status >= 500) throw new Error("unreachable")
  },
  setTimes: async (id, times) => {
    const answer = await ask("/api/cloud/times", named(id, post(times)))
    if (answer.status === 403) throw new Error("fresh")
    if (!answer.ok) throw new Error("unreachable")
    return (await answer.json()) as typeof times
  },
  unlock: () => {
    const to = location.pathname + location.search + location.hash
    location.assign(`/api/signin/start?fresh&to=${encodeURIComponent(to)}`)
  },
  fetch: ask,
  Socket,
}

const registerBrowser = async (one: User) => {
  const made = toBase64url(randomBytes(32))
  await json("/api/link/browser", post({ request: tokenHash(made), name: browserName() }))
  await keepToken({ user: one.id, token: made })
}

/** Only the site's explicit setup links can enter the wordless pairing flow. */
export const setupOrder = async (query: URLSearchParams, tap: Parameters<Host["paired"]>[0]) => {
  const prepare = query.has("prepare")
  const order = query.get(prepare ? "prepare" : "enrol")
  if (!order || query.size !== 1 || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(order))
    throw new Error("invalid-order")
  const one = await user()
  if (!one) return toSignIn()
  if (prepare) {
    const { own, secret } = await prepareOrder(one.id, order)
    const fragment = new URLSearchParams({
      browserKey: toBase64url((await usable(own)).public),
      secret,
      room: codeParts(secret).room,
    })
    return location.replace(`/start/setup?order=${order}#${fragment}`)
  }
  const pending = await orderOf(one.id, order)
  // A lost final reply can leave the machine enrolled and its invitation spent.
  // Check the pinned machine itself before discarding a still-live invitation.
  const saved = (await machinesOf(one.id)).find((machine) => machine.order === order)
  if (saved && (await tokenOf(one.id))) {
    const session = await sessions(saved.id)({ plain: () => {}, over: () => {} }).catch(
      () => undefined,
    )
    if (session) {
      session.close()
      await dropOrder(one.id, order)
      return { id: saved.id, name: saved.name }
    }
  }
  if (!pending) throw new Error("missing-order")
  if (!(await tokenOf(one.id))) await registerBrowser(one)
  try {
    await meet(pending.secret, pending.own, pending)
    await answer(true)
    return await paired(tap)
  } catch (error) {
    // A revoked relay token should not strand this order on every retry.
    if (error instanceof Error && error.message === "signed-out") await dropToken(one.id)
    throw error
  }
}

export const web: Host = {
  addresses: async () => (await json<{ addresses: Address[] }>("/api/link/addresses")).addresses,
  name: "browser",
  feedback,
  signIn: {
    at: "here",
    who: async () => (await user())?.email ?? null,
    start: async () => {
      const one = await user()
      if (!one) {
        toSignIn()
        return new Promise<never>(() => undefined)
      }
      await registerBrowser(one)
    },
  },
  state: async () => {
    await user().catch(() => null)
    const own = here()
    return {
      site: location.origin,
      signed_in: own !== "" && (await tokenOf(own)) !== undefined,
      machines: (await machinesOf(own)).map(({ id, name }): Machine => ({ id, name })),
      keys: null,
    }
  },
  signOut: async () => {
    // What would open a machine again without the passkey goes first, wherever this is asked from.
    const own = here()
    for (const { id } of await machinesOf(own)) await dropTickets(id)
    const out = await ask("/api/signin/out", {
      ...post({}),
      signal: AbortSignal.timeout(20_000),
    }).catch(() => undefined)
    // Out is what the site says is out: its yes, nobody signed in (401), or, where it has no such
    // address, nobody that it knows.
    const gone =
      out?.ok === true ||
      out?.status === 401 ||
      (out?.status === 404 && (await user().catch(() => undefined)) === null)
    if (!gone) throw new Error("unreachable")
    // The place at the relay is this browser's own, and may be over already.
    try {
      await json("/api/link/app/leave", await authorized({ method: "POST" }))
    } catch {
      // It is worth nothing without what is dropped here.
    }
    await dropToken(own)
    otherTabs?.postMessage("out")
  },
  onSignedOut: (then) => {
    if (otherTabs) otherTabs.onmessage = then
  },
  // Each page that opens writes down who it found (`user`), and the browser tells the others.
  onAnother: (then) =>
    window.addEventListener("storage", ({ key, oldValue, newValue }) => {
      if (key === lastUser && oldValue !== null && newValue !== null && oldValue !== newValue)
        then()
    }),
  seen,
  visit: (path) => {
    const url = onSite(path, location.origin)
    if (url) location.assign(url)
  },
  forget: async (id) => {
    await dropTickets(id)
    await dropMachine(here(), id)
  },
  pair,
  answer,
  paired,
  sessions,
  prove: ({ challenge, passkey }) => sign(challenge, [passkey]),
  tickets: { take: takeTicket, keep: keepTicket, drop: dropTickets },
  assistants,
  cloud,
}

/** Pin the offered machine, then prove the secret only inside its sealed channel. */
export async function joinGuest(fragment: string) {
  const { m: id, k, s } = fromJson<{ m: string; k: string; s: string }>(fromBase64url(fragment))
  const key = fromBase64url(k),
    secret = fromBase64url(s)
  if (key.length !== 32 || secret.length !== 32 || !/^m_[\w-]{16}$/.test(id))
    throw new Error("Invalid invitation.")
  const account = await user()
  if (!account) throw new Error("Sign in and open the invitation again.")
  const kept = await machinesOf(account.id)
  if (kept.some((one) => one.id === id))
    throw new Error("This browser already knows the machine. Open it from Your machines.")
  if (!(await tokenOf(account.id)) && web.signIn.at === "here") await web.signIn.start()
  const known = await json<ReadonlyArray<Passkey>>("/api/link/passkeys")
  if (!known.length) throw new Error("Add a passkey to your account first.")
  const own = await newOwnKey(),
    held = await usable(own)
  const line = await connect(`/api/link/app/connect?machine=${id}`)
  try {
    const handshake = new Initiator(sessionPattern, {
      staticKeypair: held,
      remoteStaticPublicKey: key,
      prologue: sessionPrologue(id),
    })
    line.send(handshake.hello())
    const reply = await within(20000, line.next())
    if (!reply) throw new Error("The machine is offline.")
    handshake.read(reply)
    await handshake.prepare()
    const { secure, last } = handshake.finish(toJson({ t: "join" }))
    line.send(last)
    const macKey = await crypto.subtle.importKey(
      "raw",
      secret,
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    )
    const mac = toBase64url(
      new Uint8Array(await crypto.subtle.sign("HMAC", macKey, new Uint8Array(secure.binding))),
    )
    const exchange = async (message: Control) => {
      const result = Promise.withResolvers<Control>()
      const fail = () =>
        result.reject(
          new Error(
            "This invitation is unavailable. Check your account and ask the owner for a fresh link.",
          ),
        )
      const mux = new Mux((plain) => line.send(secure.seal(plain)), {
        control: result.resolve,
        message: fail,
        over: fail,
        broken: fail,
      })
      mux.control(message)
      const data = await within(20000, line.next())
      if (!data) fail()
      else mux.receive(secure.open(data))
      return within(20000, result.promise)
    }
    const asked = await exchange({ t: "join", mac })
    if (asked.t !== "join-prove") throw new Error("This invitation is expired or already used.")
    const proof = await sign(
      String(asked.challenge),
      known.map((one) => one.id),
    )
    const passkey = known.find((one) => one.id === proof.id)
    if (!passkey) throw new Error("Use your account's passkey.")
    const result = await exchange({ t: "join-proof", passkey, proof })
    if (result.t !== "waiting" || (await user())?.id !== account.id)
      throw new Error("The machine declined this request.")
    const name = place(kept, { id, key, name: String(result.name ?? "Shared machine") })
    await keepMachine({ user: account.id, id, name, key, own })
    return {
      id,
      name,
      admitted: result.admitted === true,
      words: sixWords({ machineKey: key, appKey: held.public, binding: secure.binding }),
    }
  } finally {
    line.close()
  }
}
