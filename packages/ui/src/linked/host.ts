// What the page needs from wherever it runs: the desktop app, which keeps the keys in its own
// part (app.ts), or an ordinary browser, where the page holds them as far as a page can (web.ts).
import type { AssistantLevel, PasskeyProof, SessionProve, Times } from "@throne/link/talk"
import type { Said } from "./marker.ts"
import type { OpenSession } from "./wire.ts"

/** In sessionStorage: the request of an assistant's that went to the passkey and is not answered yet. */
export const passkeyKey = "throne.passkey.assistant"

export interface Machine {
  readonly id: string
  readonly name: string
}
export interface Address {
  readonly machineId: string
  readonly slug: string
  readonly cloud: boolean
}
/** One to open, and what a browser that was just let in opens it with: its passkey was shown. */
export interface Chosen extends Machine {
  readonly ticket?: string
}
export interface Told {
  readonly site: string | null
  readonly signed_in: boolean
  readonly machines: ReadonlyArray<Machine>
  /** What is worth saying of where the keys are; null for nothing. */
  readonly keys: string | null
  /** The app's updates wait for the person. A browser has none of its own. */
  readonly holds_updates?: boolean
}
/** What the site says of why nothing opens through it just now, in its words. */
export interface Why {
  readonly title: string
  readonly text: string
  /** Where on the site it is put right, and what the way there is called. */
  readonly path?: string
  readonly label?: string
}
export interface Seen {
  readonly id: string
  readonly online: boolean
  readonly since: number | null
  /** A site need not say it, and an older one doesn't. */
  readonly why?: Why | null
}
/** Signing in to the site: the app is approved in a browser, and a browser is there already. */
export type SignIn =
  | {
      readonly at: "elsewhere"
      readonly start: (address: string) => Promise<string>
      readonly done: () => Promise<boolean>
    }
  | {
      readonly at: "here"
      readonly who: () => Promise<string | null>
      readonly start: () => Promise<void>
    }

/** Who asks to be let in: what the sign-in says of it. */
export interface Asking {
  /** Present when the request was made at one particular machine's address. */
  readonly machineId?: string
  readonly machineName?: string
  /** The machines this account owns, when the site lists them. */
  readonly machines?: ReadonlyArray<string>
  /** What it calls itself. */
  readonly name: string
  /** Where the browser goes back to: a host, "this computer", or a scheme such as "cursor:". */
  readonly host: string
  /** Into the person's cloud machine, which the site lets it into, and none of their own. */
  readonly cloud?: boolean
}
export interface Assistants {
  readonly ask: (request: string) => Promise<Asking>
  /** Each answers where the browser goes on to. */
  readonly allow: (
    request: string,
    machine: Machine,
    name: string,
    level: AssistantLevel,
  ) => Promise<string>
  /** Into the cloud machine. No answer when the person goes to show their passkey first, and comes back. */
  readonly allowCloud: (request: string) => Promise<string>
  readonly refuse: (request: string) => Promise<string>
}

/** The site's own way to the person's cloud machine (machines/cloud.ts). */
export interface CloudSite {
  /** The machine, when this account has one; fails where the site can't be reached. */
  readonly about: () => Promise<
    | (Machine & {
        /** Whether it is open to this browser; else it takes the passkey, at the sign-in. */
        readonly open: boolean
        readonly times: Times
      })
    | null
  >
  /** These three name the machine that the page was opened for: the site does nothing to another. */
  readonly touch: (id: string) => Promise<unknown>
  /** Closes it to this browser, whatever tab asks. */
  readonly lock: (id: string) => Promise<unknown>
  /** The times that stand then. */
  readonly setTimes: (id: string, times: Times) => Promise<Times>
  /** To the sign-in for the passkey, and back here. */
  readonly unlock: () => void
  /** The browser's own, from before the page's go to a machine. */
  readonly fetch: typeof fetch
  readonly Socket: typeof WebSocket
}

export interface Host {
  /** What this is, in a sentence: "this app". */
  readonly name: "app" | "browser"
  readonly signIn: SignIn
  readonly state: () => Promise<Told>
  readonly addresses?: () => Promise<ReadonlyArray<Address>>
  /** Fails where the site still knows somebody here. */
  readonly signOut: () => Promise<unknown>
  /** Told when another tab of this browser has signed out. */
  readonly onSignedOut?: (then: () => void) => void
  /** Told when another tab of this browser has found somebody else signed in. */
  readonly onAnother?: (then: () => void) => void
  readonly seen: () => Promise<ReadonlyArray<Seen>>
  /** Goes to a page of the site's: `path` is one there, and never another site's. */
  readonly visit: (path: string) => unknown
  /** Directly to the site, identifying a cloud machine when one is in front. */
  readonly feedback?: (said: Said, cloudId?: string) => Promise<string | null>
  readonly forget: (id: string) => Promise<unknown>
  readonly holdUpdates?: (hold: boolean) => Promise<unknown>
  readonly pair: (typed: string) => Promise<{ name: string; words: ReadonlyArray<string> }>
  readonly answer: (same: boolean) => Promise<unknown>
  /** `tap` is called when a passkey is wanted, with what a press of the person's then does. */
  readonly paired: (tap: (go: () => Promise<void>) => void) => Promise<Chosen>
  readonly sessions: (id: string) => OpenSession
  readonly prove?: (asked: SessionProve) => Promise<PasskeyProof>
  /** What a browser keeps for a page loaded anew: takes one out, puts one in, drops them all. */
  readonly tickets?: {
    readonly take: (id: string) => Promise<string | undefined>
    readonly keep: (id: string, ticket: string) => Promise<unknown>
    readonly drop: (id: string) => Promise<unknown>
  }
  /** Where the site has cloud machines of its own. */
  readonly cloud?: CloudSite
  /** Lets an assistant into a machine with one tap, and says so to the site. */
  readonly assistants?: Assistants
}
