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
  /** A page in an ordinary browser says so: it opens the machine with a passkey each time. */
  readonly kind?: "browser"
}

/** What a passkey signed, as the browser gives it (WebAuthn's own JSON). */
export interface PasskeyProof {
  readonly id: string
  readonly rawId: string
  readonly type: "public-key"
  readonly response: {
    readonly clientDataJSON: string
    readonly authenticatorData: string
    readonly signature: string
    readonly userHandle?: string | undefined
  }
  readonly clientExtensionResults: Record<string, unknown>
}
/** A passkey the machine knows: its public key as COSE, base64url. */
export interface Passkey {
  readonly id: string
  readonly publicKey: string
}

export type PairingSaid =
  /** The person's passkey, by its signature over this very pairing. */
  | { readonly t: "passkey"; readonly passkey: Passkey; readonly proof: PasskeyProof }
  | { readonly t: "same" }
  | { readonly t: "differ" }
  /** The site has the machine's place in the account. */
  | { readonly t: "kept" }
export type PairingTold =
  /** Both people said yes, and a browser is to show its person's passkey. */
  | { readonly t: "passkey"; readonly challenge: string }
  | {
      /** The person at the machine said yes. The hash is for the site, to know the machine by. */
      readonly t: "agreed"
      readonly tokenHash: string
    }
  /** A browser gets a ticket for its first opening: its person has just shown the passkey here. */
  | { readonly t: "done"; readonly ticket?: string }
  | { readonly t: "refused"; readonly why?: "apps-only" | "passkey" }

/** A session: the first thing the machine says on it. */
export interface SessionOpened {
  readonly t: "opened"
  readonly session: string
  /** Epoch ms, by the machine's clock, and how long that is from now. */
  readonly until: number
  readonly lasts: number
  readonly version: string
  readonly name: string
  /** A browser's way back after a lost connection, once, without the passkey. Kept in memory alone. */
  readonly ticket?: string
}
/** Before that, to a browser: the passkey that opens it, over this channel and no other. */
export interface SessionProve {
  readonly t: "prove"
  readonly challenge: string
  readonly passkey: string
}
/** What the browser answers. */
export type SessionShown =
  | { readonly t: "proof"; readonly proof: PasskeyProof }
  | { readonly t: "resume"; readonly ticket: string }

/** Letting another browser or phone in, from a browser that is open, with a fresh tap. */
export type InviteSaid =
  | { readonly t: "invite" }
  | { readonly t: "let-in"; readonly proof: PasskeyProof }
  | { readonly t: "turn-away" }
export type InviteTold =
  | { readonly t: "invited"; readonly code: string }
  | {
      readonly t: "meeting"
      readonly name: string
      readonly kind: "app" | "browser"
      readonly words: ReadonlyArray<string>
      readonly challenge: string
      readonly passkey: string
    }
  | { readonly t: "invite-over"; readonly name?: string; readonly why?: string }

/** The last. `idle` and `expired` may be opened again; `revoked` is over. */
export interface SessionEnded {
  readonly t: "ended"
  readonly why: "idle" | "expired" | "revoked" | "apps-only" | "unproved"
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
