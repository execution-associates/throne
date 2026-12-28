// Letting one app in, from this machine's own shell (`throne join`). The code on the screen is
// this machine's word on its key and a secret only the app is told, by the person; the relay
// sees neither (packages/link/src/code.ts). What decides is at both screens: the same six words,
// and a yes at each. Until then nothing is kept, so one that is abandoned changes nothing.
import {
  codeMs,
  codeParts,
  type Control,
  closed,
  fromJson,
  type KeyPair,
  newCode,
  type PairingAccepted,
  type PairingOffer,
  type PairingSaid,
  type PairingTold,
  pairingPattern,
  pairingPrologue,
  Responder,
  type Secure,
  sixWords,
  toBase64url,
  tokenHash,
  toJson,
} from "@throne/link"
import type { Identity } from "./identity.ts"
import { RelayLink } from "./relay.ts"

/**
 * Wrong handshakes a code survives, so that one stray caller does not spend it. The relay knows
 * the room and can spend all five: that costs the person a new code, and lets nobody in.
 */
const triesLimit = 5

export interface Meeting {
  readonly appKey: string
  readonly appName: string
  readonly words: ReadonlyArray<string>
}

export interface PairingScreen {
  readonly code: (code: string) => void
  /** Another code's worth of trying: somebody without the code came. */
  readonly wrong: () => void
  /** Whether the person says that both screens say the same. */
  readonly ask: (meeting: Meeting) => Promise<boolean>
}

export type Paired = { readonly key: string; readonly name: string }

export class PairingError extends Error {}

/** A name another machine gave: a line of plain text, whatever it was. */
export const plainName = (given: unknown): string =>
  String(given ?? "")
    .normalize("NFKC")
    .replaceAll(/[^\p{L}\p{N} .,'()_-]/gu, "")
    .trim()
    .slice(0, 60) || "an app with no name"

/** One pairing. Resolves once both people said yes and the site keeps the machine's place. */
export const pair = (
  identity: Identity,
  keys: KeyPair,
  screen: PairingScreen,
  /** Keeps the app, after the last word was said and before the app hears so. */
  keep: (paired: Paired) => void,
  { now = Date.now }: { now?: () => number } = {},
): Promise<Paired> =>
  new Promise((resolve, reject) => {
    const { code, opening } = newCode(keys.public)
    const { room, key } = codeParts(code)
    const until = now() + codeMs
    let tries = 0
    let settled = false
    let current: { channel: number; handshake?: Responder; secure?: Secure } | undefined
    let paired: Paired | undefined
    let here = false
    let there = false
    let agreed = false

    const finish = (error?: Error) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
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
      agreed = true
      tell({ t: "agreed", tokenHash: tokenHash(`${identity.machine}.${identity.token}`) })
    }
    const refuse = (why: string) => {
      tell({ t: "refused" })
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
        paired = { key: appKey, name: plainName(fromJson<PairingAccepted>(message).name) }
        const words = sixWords({
          machineKey: keys.public,
          appKey: secure.remote,
          binding: secure.binding,
        })
        void screen.ask({ appKey, appName: paired.name, words }).then((yes) => {
          if (settled) return
          if (!yes) return refuse("Nothing was changed.")
          here = true
          settle()
        }, finish)
        return
      }
      const said = fromJson<PairingSaid>(at.secure.open(payload))
      if (said.t === "same") {
        there = true
        return settle()
      }
      if (said.t === "differ")
        return finish(new PairingError("The app says the words differ. Nothing was changed."))
      if (said.t === "kept" && agreed) {
        try {
          keep(paired!)
        } catch (error) {
          tell({ t: "refused" })
          return finish(error instanceof Error ? error : new PairingError("It could not be kept."))
        }
        tell({ t: "done" })
        return finish()
      }
      throw new Error("not in this order")
    }

    const relay = new RelayLink(identity.site, `pair?room=${room}`, undefined, {
      open: (channel) => {
        // One app at a time, and none after one that had the code.
        if (current?.secure || settled) return relay.close(channel, closed.refused)
        current = { channel }
      },
      data: (channel, payload) => {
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
          screen.wrong()
        }
      },
      close: (channel) => {
        if (current?.channel !== channel) return
        if (current.secure) finish(new PairingError("The app left. Nothing was changed."))
        current = undefined
      },
      state: (connected) => {
        if (!connected && current?.secure)
          finish(new PairingError("The connection was lost. Nothing was changed."))
        if (!connected) current = undefined
      },
    })
    screen.code(code)
  })
