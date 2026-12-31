// Letting one app or browser in, from this machine's own shell (`throne join`) or from a browser
// that is open here already, with its person's passkey (session.ts). The code on the screen is
// this machine's word on its key and a secret only the app is told, by the person; the relay
// sees neither (packages/link/src/code.ts). What decides is at both screens: the same six words,
// and a yes at each. First boot (enrol.ts) instead pins a browser and passkeys before pairing.
import {
  codeMs,
  codeParts,
  type Control,
  closed,
  fromJson,
  type KeyPair,
  newChallenge,
  newCode,
  type PairingAccepted,
  type PairingOffer,
  type PairingSaid,
  type PairingTold,
  pairingPattern,
  pairingPrologue,
  type Passkey,
  Responder,
  type Secure,
  sixWords,
  toBase64url,
  tokenHash,
  toJson,
} from "@throne/link"
import { randomBytes } from "node:crypto"
import type { Device, Identity, IdentityFile } from "./identity.ts"
import { provesPasskey } from "./passkey.ts"
import { RelayLink } from "./relay.ts"

/**
 * Wrong handshakes a code survives, so that one stray caller does not spend it. The relay knows
 * the room and can spend all five: that costs the person a new code, and lets nobody in.
 */
const triesLimit = 5

export interface Meeting {
  readonly appKey: string
  readonly appName: string
  readonly kind: "app" | "browser"
  readonly words: ReadonlyArray<string>
}

export interface PairingScreen {
  readonly code: (code: string) => void
  /** Another code's worth of trying: somebody without the code came. */
  readonly wrong: () => void
  /** Whether the person says that both screens say the same. */
  readonly ask: (meeting: Meeting) => Promise<boolean>
}

/** First boot has the ordering browser and account keys in place of a person at the shell. */
export interface Enrolment {
  readonly secret: string
  readonly browserKey: string
  readonly passkeys: ReadonlyArray<Passkey>
  readonly expiresAt: number
}

export interface Paired {
  readonly key: string
  readonly name: string
  readonly kind?: "browser"
  readonly passkey?: Passkey
  /** What opens a browser's first session, kept by its hash. */
  readonly first?: { readonly hash: string; readonly at: number }
}

export class PairingError extends Error {}

/** A name another machine gave: a line of plain text, whatever it was. */
export const plainName = (given: unknown): string =>
  String(given ?? "")
    .normalize("NFKC")
    .replaceAll(/[^\p{L}\p{N} .,'()_-]/gu, "")
    .trim()
    .slice(0, 60) || "an app with no name"

/** How long a code waits for the relay before it is shown all the same. */
const showMs = 5000

/** One pairing. Resolves once both people said yes and the site keeps the machine's place. */
export const pair = (
  identity: Identity,
  keys: KeyPair,
  screen: PairingScreen | Enrolment,
  /** Keeps the app, after the last word was said and before the app hears so. */
  keep: (paired: Paired) => void,
  {
    now = Date.now,
    signal,
  }: {
    now?: () => number
    /** Ends it from outside, with nothing changed. */
    signal?: AbortSignal
  } = {},
): Promise<Paired> =>
  new Promise((resolve, reject) => {
    const { code, opening } =
      "secret" in screen ? { code: screen.secret, opening: new Uint8Array() } : newCode(keys.public)
    const { room, key } = codeParts(code)
    const until = "secret" in screen ? screen.expiresAt : now() + codeMs
    let tries = 0
    let settled = false
    let current: { channel: number; handshake?: Responder; secure?: Secure } | undefined
    let paired: Paired | undefined
    let here = false
    let there = false
    let agreed = false
    /** What the browser's passkey is to sign, from when both people said yes. */
    let challenge: string | undefined

    const finish = (error?: Error) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      clearTimeout(unheard)
      // What was said last is on its way before the socket goes.
      setTimeout(() => relay.stop(), 200)
      if (error) reject(error)
      else resolve(paired!)
    }
    const timer = setTimeout(
      () => finish(new PairingError("The code has expired. Run throne join again for a new one.")),
      until - now(),
    )
    const tell = (message: PairingTold) =>
      current?.secure &&
      relay.send(current.channel, current.secure.seal(toJson(message as Control)))
    const settle = () => {
      if (!here || !there || agreed) return
      if (paired?.kind === "browser" && !paired.passkey) {
        if (challenge) return
        challenge = newChallenge("pair", identity.machine, current!.secure!.binding)
        return tell({ t: "passkey", challenge })
      }
      agreed = true
      tell({ t: "agreed", tokenHash: tokenHash(`${identity.machine}.${identity.token}`) })
    }
    const refuse = (why: string, said?: "apps-only" | "passkey") => {
      tell({ t: "refused", ...(said ? { why: said } : {}) })
      finish(new PairingError(why))
    }

    const take = (channel: number, payload: Uint8Array) => {
      const at = current
      if (!at || at.channel !== channel) return
      if (!at.handshake) {
        at.handshake = new Responder(pairingPattern, {
          staticKeypair: keys,
          preSharedKeys: [key],
          prologue: pairingPrologue,
        })
        const offer: PairingOffer = {
          machine: identity.machine,
          name: identity.name,
          opening: toBase64url(opening),
        }
        return relay.send(channel, at.handshake.reply(payload, toJson(offer)))
      }
      if (!at.secure) {
        const { secure, message } = at.handshake.finish(payload)
        at.secure = secure
        // From here on it is somebody with the code, and the code is spent.
        const appKey = toBase64url(secure.remote)
        const accepted = fromJson<PairingAccepted>(message)
        const kind = accepted.kind === "browser" ? "browser" : "app"
        paired = {
          key: appKey,
          name: plainName(accepted.name),
          ...(kind === "browser" ? { kind } : {}),
        }
        if (kind === "browser" && identity.appsOnly)
          return refuse(
            "A browser has the code, and this machine takes apps only. Nothing was changed.",
            "apps-only",
          )
        if ("secret" in screen) {
          if (kind !== "browser" || appKey !== screen.browserKey)
            return refuse("This is not the browser that requested setup.")
          here = true
          return
        }
        const words = sixWords({
          machineKey: keys.public,
          appKey: secure.remote,
          binding: secure.binding,
        })
        screen
          .ask({ appKey, appName: paired.name, kind, words })
          .then((yes) => {
            if (settled) return
            if (!yes) return refuse("Nothing was changed.")
            here = true
            settle()
          })
          .catch((error: unknown) =>
            finish(error instanceof Error ? error : new PairingError("It could not be asked.")),
          )
        return
      }
      const said = fromJson<PairingSaid>(at.secure.open(payload))
      if (said.t === "same") {
        there = true
        return settle()
      }
      if (said.t === "differ")
        return finish(new PairingError("The app says the words differ. Nothing was changed."))
      if (said.t === "passkey" && challenge && !agreed && !paired!.passkey) {
        const { id, publicKey } = said.passkey
        const passkey = { id: String(id), publicKey: String(publicKey) }
        if (
          "secret" in screen &&
          !screen.passkeys.some((one) => one.id === id && one.publicKey === publicKey)
        )
          return refuse("Unknown setup passkey.", "passkey")
        const asked = challenge
        // Once: a second answer finds no challenge.
        challenge = undefined
        provesPasskey(said.proof, {
          challenge: asked,
          passkey,
          site: identity.site,
          passkeys: identity.passkeys,
        })
          .then((yes) => {
            if (settled) return
            if (!yes)
              return refuse(
                "The browser's passkey did not check out. Nothing was changed.",
                "passkey",
              )
            paired = { ...paired!, passkey }
            settle()
          })
          .catch(finish)
        return
      }
      if (said.t === "kept" && agreed) {
        const ticket = paired!.kind === "browser" ? toBase64url(randomBytes(32)) : undefined
        try {
          keep(ticket ? { ...paired!, first: { hash: tokenHash(ticket), at: now() } } : paired!)
        } catch (error) {
          tell({ t: "refused" })
          return finish(error instanceof Error ? error : new PairingError("It could not be kept."))
        }
        tell({ t: "done", ...(ticket ? { ticket } : {}) })
        return finish()
      }
      throw new Error("not in this order")
    }

    let shown = false
    /** Once: an app that asks before the relay has this machine's socket is told of no machine. */
    const show = () => {
      if (shown || settled) return
      shown = true
      clearTimeout(unheard)
      if ("code" in screen) screen.code(code)
    }
    // A relay that is not to be had is said by nobody else: the code then stands as it did.
    const unheard = setTimeout(show, showMs)
    const relay = new RelayLink(identity.site, `pair?room=${room}`, undefined, {
      open: (channel) => {
        // One app at a time, and none after one that had the code.
        if (current?.secure || settled) return relay.close(channel, closed.refused)
        current = { channel }
      },
      data: (channel, payload) => {
        if (settled) return
        try {
          take(channel, payload)
        } catch {
          relay.close(channel, closed.refused)
          if (current?.channel !== channel) return
          if (current.secure)
            return finish(
              new PairingError("The app said something it may not. Nothing was changed."),
            )
          current = undefined
          if (++tries >= triesLimit)
            return finish(
              new PairingError("Too many tries with a wrong code. Run throne join again."),
            )
          if ("wrong" in screen) screen.wrong()
        }
      },
      close: (channel) => {
        if (current?.channel !== channel) return
        if (current.secure) finish(new PairingError("The app left. Nothing was changed."))
        current = undefined
      },
      state: (connected) => {
        if (connected) show()
        if (!connected && current?.secure)
          finish(new PairingError("The connection was lost. Nothing was changed."))
        if (!connected) current = undefined
      },
    })
    const stop = () => finish(new PairingError("It was called off. Nothing was changed."))
    if (signal?.aborted) return stop()
    signal?.addEventListener("abort", stop, { once: true })
  })

/** Keeps what was paired in this machine's file. */
export const admit = (
  file: IdentityFile,
  started: Identity | undefined,
  joining: Identity,
  paired: Paired,
): void => file.admit(started, joining, deviceOf(paired))

export const deviceOf = ({ key, name, kind, passkey, first }: Paired): Device => ({
  id: `d_${toBase64url(randomBytes(6))}`,
  name,
  key,
  addedAt: Date.now(),
  ...(kind ? { kind } : {}),
  ...(passkey ? { passkey } : {}),
  ...(first ? { first } : {}),
})
