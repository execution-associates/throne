// The few messages both ends say before the page opens, as JSON inside the handshake or the
// channel it made. No code of the relay's reads or writes any of them.
import { type Bytes, text, utf8 } from "./bytes.ts"

/** Pairing: the machine's reply to the hello, sealed. */
export interface PairingOffer {
  readonly machine: string
  readonly name: string
  /** What opens the code's commitment to the machine's key, base64url. */
  readonly opening: string
}
/** The app's last handshake message. */
export interface PairingAccepted {
  readonly name: string
}
export type PairingSaid =
  | { readonly t: "same" }
  | { readonly t: "differ" }
  /** The site has the machine's place in the account. */
  | { readonly t: "kept" }
export type PairingTold =
  | {
      /** The person at the machine said yes. The hash is for the site, to know the machine by. */
      readonly t: "agreed"
      readonly tokenHash: string
    }
  | { readonly t: "done" }
  | { readonly t: "refused" }

/** A session: the first thing the machine says on it. */
export interface SessionOpened {
  readonly t: "opened"
  readonly session: string
  /** Epoch ms, by the machine's clock, and how long that is from now. */
  readonly until: number
  readonly lasts: number
  readonly version: string
  readonly name: string
}
/** The last. `idle` and `expired` may be opened again; `revoked` is over. */
export interface SessionEnded {
  readonly t: "ended"
  readonly why: "idle" | "expired" | "revoked"
}

/** How long a session lasts, however busy, and without its person touching the page. */
export const sessionMs = 12 * 60 * 60_000
export const idleMs = 30 * 60_000

export const toJson = (value: unknown): Bytes => utf8(JSON.stringify(value))
export const fromJson = <T>(bytes: Uint8Array): T => {
  const value: unknown = JSON.parse(text(bytes))
  if (typeof value !== "object" || value === null) throw new Error("not a message")
  return value as T
}
