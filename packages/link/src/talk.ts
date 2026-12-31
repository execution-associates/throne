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
  /** The owner can open People, even when only removing existing guests. */
  readonly sharing?: boolean
  readonly removalOnly?: boolean
  readonly t: "opened"
  readonly session: string
  /** Epoch ms, by the machine's clock, and how long that is from now. */
  readonly until: number
  readonly lasts: number
  readonly version: string
  readonly name: string
  /** How long it stays open untouched. */
  readonly idle: number
  readonly times: Times
  /**
   * A browser's way back without the passkey, inside the same times, each good for once: one for
   * this page after a lost connection, and one for the browser to keep, for a page loaded anew.
   */
  readonly ticket?: string
  readonly spare?: string
}
/**
 * Opening an invitation (server, managed/guests.ts). The app's last handshake message carries
 * `{ t: "join" }`; then it proves the invitation's secret, an HMAC-SHA256 of the channel's binding
 * under it, shows its passkey over a challenge of the machine's, and waits for the owner.
 */
export type JoinSaid =
  | { readonly t: "join"; readonly mac: string }
  | {
      readonly t: "join-proof"
      readonly passkey: { readonly id: string; readonly publicKey: string }
      readonly proof: PasskeyProof
    }
export type JoinTold =
  | { readonly t: "join-prove"; readonly challenge: string }
  | { readonly t: "waiting"; readonly name?: string; readonly admitted?: boolean }

/** Before that, to a browser: the passkey that opens it, over this channel and no other. */
export interface SessionProve {
  readonly t: "prove"
  readonly challenge: string
  readonly passkey: string
  /** This machine accepts a grant for all of the person's MCP tools. */
  readonly fullAssistant?: boolean
  readonly guest?: boolean
}
/** Read and Act remain valid for connections made by earlier clients. */
export type AssistantLevel = "read" | "act" | "full"

/** For Full, only tool discovery is available until this browser confirms site consent. */
export interface AssistantIn {
  readonly t: "assistant-in" | "assistant-kept"
  readonly id: string
}

/** What the browser answers. */
export type SessionShown =
  | { readonly t: "assistant-keep"; readonly id: string }
  /**
   * Instead of opening the machine: lets an assistant in, whose key somebody else holds. The
   * machine asks for the passkey anew, over a challenge that names all of this.
   */
  | {
      readonly t: "assistant"
      readonly key: string
      readonly name: string
      readonly level: AssistantLevel
    }
  | { readonly t: "proof"; readonly proof: PasskeyProof }
  | { readonly t: "resume"; readonly ticket: string }

/** Other times for this machine. Longer ones take the passkey, over a challenge that names them. */
export type TimesSaid =
  | { readonly t: "times"; readonly idle: number; readonly longest: number }
  | { readonly t: "times-proof"; readonly proof: PasskeyProof }
export type TimesTold =
  | { readonly t: "times-prove"; readonly challenge: string; readonly passkey: string }
  | { readonly t: "times-set"; readonly times: Times }
  | { readonly t: "times-refused"; readonly why: "passkey" | "browsers-only" | "bad" | "owner" }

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

/** How long a machine stays open: without its person touching the page, and after one unlock. */
export interface Times {
  readonly idle: number
  readonly longest: number
}
const hour = 60 * 60_000
/** Unless its person chose others. The machine keeps its own, and only it counts them. */
export const defaultTimes: Times = { idle: 12 * hour, longest: 30 * 24 * hour }

/** Times that may be chosen: from five minutes to a year, and no idle time past the longest. */
export const readTimes = (given: Readonly<Record<string, unknown>>): Times | undefined => {
  const { idle, longest } = given
  const fits = (value: unknown, least: number): value is number =>
    typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value >= least &&
    value <= 365 * 24 * hour
  return fits(idle, 5 * 60_000) && fits(longest, hour) && idle <= longest
    ? { idle, longest }
    : undefined
}

export const toJson = (value: unknown): Bytes => utf8(JSON.stringify(value))
export const fromJson = <T>(bytes: Uint8Array): T => {
  const value: unknown = JSON.parse(text(bytes))
  if (typeof value !== "object" || value === null) throw new Error("not a message")
  return value as T
}
