// What the page needs from wherever it runs: the desktop app, which keeps the keys in its own
// part (app.ts), or an ordinary browser, where the page holds them as far as a page can (web.ts).
import type { AssistantLevel, PasskeyProof, SessionProve } from "@throne/link/talk"
import type { OpenSession } from "./wire.ts"

export interface Machine {
  readonly id: string
  readonly name: string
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
export interface Seen {
  readonly id: string
  readonly online: boolean
  readonly since: number | null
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
  /** What it calls itself. */
  readonly name: string
  /** Where the browser goes back to: a host, "this computer", or a scheme such as "cursor:". */
  readonly host: string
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
  readonly refuse: (request: string) => Promise<string>
}

export interface Host {
  /** What this is, in a sentence: "this app". */
  readonly name: "app" | "browser"
  readonly signIn: SignIn
  readonly state: () => Promise<Told>
  readonly signOut: () => Promise<unknown>
  readonly seen: () => Promise<ReadonlyArray<Seen>>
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
  /** Lets an assistant into a machine with one tap, and says so to the site. */
  readonly assistants?: Assistants
}
