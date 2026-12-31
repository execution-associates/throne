// The line between a machine that shares a page and what shows it to anybody who has the link: a Worker
// of the site's own, bound here as `SHARES`. The machine publishes and is done. No visitor ever reaches
// it, and what becomes of a page out there (opened, held, stopped) it hears as it asks (`list`).
//
// Each call may come twice, after an answer that was lost, and does the same then. A call that fails
// has done nothing that the next one can't do again.

/** One file of a version, as it goes out: its path begins with no slash, and `index.html` is among them. */
export interface SharedFile {
  readonly path: string
  /** SHA-256 of its bytes, in hex: what is there already isn't sent again. */
  readonly hash: string
  readonly size: number
  /** As it is to be served, such as `text/css`. */
  readonly type: string
}
/** A page of a machine's, by a name that the machine makes and that says nothing of it: 64 hex digits. */
export interface PageOf {
  readonly machine: string
  readonly page: string
}
export interface Version extends PageOf {
  /** Made by the machine, new for each time that it is shared. */
  readonly version: string
}
/**
 * What a machine may: pages at once, bytes of one, and how often all of them are opened in a day. The
 * newest that was told counts, by `begin` or by `rest`.
 */
export interface MostShared {
  readonly pages: number
  readonly bytes: number
  readonly opened: number
}
/** A method that the deployment's `METER` may have: what a machine may share, null for nothing. */
export interface SharingMeter {
  sharing?(of: {
    readonly machine: string
  }): Promise<{ readonly pages: number; readonly mb: number; readonly opened: number } | null>
}
export interface Begins extends Version {
  readonly private?: boolean
  readonly title: string
  readonly files: ReadonlyArray<SharedFile>
  /**
   * Whether the page's own scripts may run. Where it has none, none can: then nothing that is typed can
   * leave it, for certain.
   */
  readonly scripts: boolean
  readonly most: MostShared
}

/**
 * Why not: `full` and `large` are what the machine may; `stopped` was done by a person of the site's, and
 * `held` waits for one: the page is neither changed nor taken away until then. `waits`: so much of this
 * account waits for one that nothing more is taken. `today`: it shared as often, or as much, as it may in a day.
 */
export interface Refused {
  readonly no:
    | "missing"
    | "superseded"
    | "full"
    | "large"
    | "stopped"
    | "held"
    | "waits"
    | "today"
    | "off"
}
/**
 * `shown`: the link opens. `held`: somebody has to look at it first, or it was reported. `stopped`: it
 * is over by the site's word, and can't be shared again. `resting`: the account's machine rests, and
 * the link opens again when it goes on.
 */
export type ShareState = "shown" | "held" | "stopped" | "resting"

export interface Shared {
  readonly private?: boolean
  readonly page: string
  readonly title: string
  readonly url: string
  readonly state: ShareState
  /** `none`: it has none, and none can run. `off`: it has some, which don't run as the person wants. */
  readonly scripts: "none" | "off" | "run"
  /** The version that the link shows, or will once it is let through. */
  readonly version: string
  /** When this version went out (ms). */
  readonly at: number
  readonly opened: { readonly today: number; readonly all: number }
}

export interface Shares {
  /** Begins a version, and says which files are to be sent. What the link shows stays as it was. */
  begin(of: Begins): Promise<{ readonly missing: ReadonlyArray<string> } | Refused>
  /** One of the missing files. Bytes that aren't of this hash are refused by an error. */
  put(of: Version & { readonly hash: string }, bytes: Uint8Array): Promise<void>
  /** The link shows this version from now on. The first time it makes the link, which stays the page's. */
  finish(of: Version): Promise<Shared | Refused>
  /**
   * The link is over within half a minute, and its files go, but for those of a page that was stopped,
   * or that somebody has yet to look at. Of a page that isn't shared it does nothing.
   */
  end(of: PageOf): Promise<void>
  /** Revoke visitor access without replacing the stored version. */
  hide(of: PageOf): Promise<Shared | null>
  list(machine: string): Promise<ReadonlyArray<Shared>>
  /** All of a machine's end, as its account does. What was stopped stays out of reach, and kept. */
  forget(machine: string): Promise<void>
}

/** The rest of what that Worker does, for the site and those who run it: never for a machine. */
export interface SharesOffice {
  /** A machine rests (paused, unpaid, switched off) or goes on; its pages do as it does. */
  rest(of: {
    readonly machine: string
    readonly on: boolean
    readonly most: MostShared
  }): Promise<void>
  /** Stops one page, all of a machine's, or all there are. A signed link in a mail does this too. */
  stop(
    of:
      | { readonly page: PageOf; readonly version?: string | undefined }
      | { readonly machine: string }
      | "all",
  ): Promise<unknown>
  /** Lets it be shown again. For an admin who is signed in alone: no link in a mail does it. */
  allow(
    of:
      | { readonly page: PageOf; readonly version?: string | undefined }
      | { readonly machine: string }
      | "all",
  ): Promise<unknown>
}

/** What a page may not be more than, whatever a machine's limits say. */
export const files = 500
export const fileBytes = 25 << 20
/** A document of HTML is held whole where it is shown. */
export const documentBytes = 5 << 20
