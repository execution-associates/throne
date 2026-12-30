// Who this machine is on the link, and which apps may open it: one file, the person's alone.
// `throne join`, `throne leave` and `throne devices` write it from the machine's own shell, and
// the server reads it. Nothing that arrives over the link or from the site changes it.
//
// Agents run as the same user as throne, so an agent here can read this file and write it. Until
// they run as another user, the link protects this machine from everybody but its own agents.
import { randomBytes } from "node:crypto"
import { dlopen, FFIType } from "bun:ffi"
import {
  chmodSync,
  closeSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs"
import { join } from "node:path"
import {
  type AssistantLevel,
  type Bytes,
  fromBase64url,
  newKeyPair,
  type Passkey,
  publicKeyOf,
  type Times,
  toBase64url,
} from "@throne/link"
import { ownerId, type Person, personRule } from "../people.ts"

export interface Device {
  readonly id: string
  /** Whose it is, of `people`; without one it is the owner's. */
  readonly person?: string
  readonly name: string
  /** The app's public key, base64url. */
  readonly key: string
  readonly addedAt: number
  /**
   * A page in an ordinary browser, which opens this machine with the passkey; or an assistant,
   * which gets the tools of its level and nothing else. The app says nothing.
   */
  readonly kind?: "browser" | "assistant"
  /** An assistant's. */
  readonly level?: AssistantLevel
  readonly passkey?: Passkey
  /**
   * The ticket it was given as it was let in, by its hash: it opens once without another tap,
   * within the minute. `throne join` is another process than the server, so it is said here.
   */
  readonly first?: { readonly hash: string; readonly at: number }
}
export interface Identity {
  readonly version: 1
  /** The relay's site: https, or http on this machine. */
  readonly site: string
  /** What the relay knows the machine by, and the token that shows it is this one. */
  readonly machine: string
  readonly token: string
  readonly name: string
  /** The machine's secret key, base64url. */
  readonly secret: string
  readonly devices: ReadonlyArray<Device>
  /** Who is let in beside the owner. */
  readonly people?: ReadonlyArray<{ readonly id: string; readonly name: string }>
  /** Browsers and assistants are refused, whatever let them in (`throne devices apps-only on`). */
  readonly appsOnly?: boolean
  /**
   * Where passkeys are made and asked for, when that is not the site itself: an origin, as the site
   * named it when this machine joined and its shell showed it. Never changed by a message.
   */
  readonly passkeys?: string
  /** How long it stays open, when its person chose other than the usual (talk.ts). */
  readonly times?: Times
}

export const newIdentity = (site: string, name: string): Identity => ({
  version: 1,
  site,
  machine: `m_${toBase64url(randomBytes(12))}`,
  token: toBase64url(randomBytes(32)),
  name,
  secret: toBase64url(newKeyPair().secret),
  devices: [],
})

export const keysOf = (identity: Identity): { secret: Bytes; public: Bytes } => {
  const secret = fromBase64url(identity.secret)
  return { secret, public: publicKeyOf(secret) }
}

/**
 * Whose a device is. One that says somebody whom the file doesn't have is nobody's, and never the
 * owner's: whoever was taken away is not let in as them by what was left of theirs.
 */
export const whose = ({ people = [] }: Identity, { person }: Device): Person | undefined => {
  if (person === undefined) return { id: ownerId, name: "", owner: true }
  const found = people.find((one) => one.id === person)
  return found && personRule.test(found.id) ? { ...found, owner: false } : undefined
}

/** The site's origin, or undefined for one the link may not go to. */
export const siteOf = (given: string): string | undefined => {
  try {
    const url = new URL(given.includes("://") ? given : `https://${given}`)
    const here = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
    return url.protocol === "https:" || (url.protocol === "http:" && here) ? url.origin : undefined
  } catch {
    return undefined
  }
}

/** What the shell refuses, in words for the person at it. */
export class IdentityError extends Error {}

const LOCK_EX = 2
const LOCK_NB = 4
let flock: ((fd: number, operation: number) => number) | undefined
/** flock(2), which the kernel drops when its holder dies, however it dies. */
const tryLock = (fd: number): boolean => {
  flock ??= dlopen(process.platform === "darwin" ? "libc.dylib" : "libc.so.6", {
    flock: { args: [FFIType.i32, FFIType.i32], returns: FFIType.i32 },
  }).symbols.flock
  return flock(fd, LOCK_EX | LOCK_NB) === 0
}

/** Whether two readings are of one identity, whatever apps each has. */
export const isSame = (a: Identity, b: Identity): boolean =>
  a.site === b.site && a.machine === b.machine && a.token === b.token && a.secret === b.secret

export class IdentityFile {
  private readonly file: string
  constructor(private readonly dir: string) {
    this.file = join(dir, "identity.json")
  }

  /** The identity, or undefined when this machine has none. A file that cannot be read throws. */
  read(): Identity | undefined {
    let text: string
    try {
      text = readFileSync(this.file, "utf8")
    } catch (error) {
      if ((error as { code?: string }).code === "ENOENT") return undefined
      throw error
    }
    const kept = JSON.parse(text) as Identity
    if (kept.version !== 1 || siteOf(kept.site) !== kept.site || !Array.isArray(kept.devices))
      throw new Error("the link's identity file is not one this throne can read")
    return kept
  }

  /**
   * The only way the file changes: what is there is read again under a lock that every process
   * takes, and `next` says from that what is to be there, undefined for nothing. A `next` that
   * throws changes nothing.
   */
  change(next: (now: Identity | undefined) => Identity | undefined): void {
    mkdirSync(this.dir, { recursive: true, mode: 0o700 })
    chmodSync(this.dir, 0o700)
    const lock = openSync(join(this.dir, "identity.lock"), "a", 0o600)
    try {
      for (let tried = 0; !tryLock(lock); tried++) {
        if (tried >= 500)
          throw new IdentityError(
            "Another throne command is changing this machine's apps. Try again.",
          )
        Bun.sleepSync(20)
      }
      const now = this.read()
      const then = next(now)
      if (then === now) return
      if (then === undefined) return rmSync(this.file, { force: true })
      const file = `${this.file}.new`
      rmSync(file, { force: true })
      const fd = openSync(file, "wx", 0o600)
      try {
        writeFileSync(fd, `${JSON.stringify(then, null, 2)}\n`)
        fsyncSync(fd)
      } finally {
        closeSync(fd)
      }
      renameSync(file, this.file)
    } finally {
      closeSync(lock)
    }
  }

  /**
   * Lets an app in, for a `throne join` that began when the file said `started`. It took minutes,
   * in which another shell may have left the site or joined anew: then this one adds nothing,
   * since what the person was asked about is not there any more. An app that was taken away
   * meanwhile stays away.
   */
  admit(started: Identity | undefined, joining: Identity, device: Device): void {
    this.change((now) => {
      if (started === undefined ? now !== undefined : !now || !isSame(now, started))
        throw new IdentityError(
          "This machine left its site, or joined one anew, while you were asked. Nothing was changed: run throne join again.",
        )
      const base = now ?? joining
      if (device.kind && base.appsOnly)
        throw new IdentityError("This machine takes apps only. Nothing was changed.")
      return { ...base, devices: [...base.devices.filter((one) => one.key !== device.key), device] }
    })
  }

  /** Changes whenever the file does. */
  stamp(): string {
    try {
      const { ino, mtimeMs, size } = statSync(this.file)
      return `${ino}:${mtimeMs}:${size}`
    } catch {
      return ""
    }
  }
}
