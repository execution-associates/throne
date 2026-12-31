// The machine keeps its own devices and its guests in separate files. The shell and the
// server share one lock. A linked browser changes the roster only with the owner’s passkey.
//
// On a shared account, agents can also read and write this file. A separate agents account
// leaves it in the private service home.
import { randomBytes } from "node:crypto"
import { dlopen, FFIType } from "bun:ffi"
import {
  chmodSync,
  closeSync,
  existsSync,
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
  tokenHash,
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
export interface Invitation {
  readonly email?: string
  readonly person?: string
  readonly id: string
  /** Whom the owner says it is for, as the others will read them. */
  readonly name: string
  /** What its link carries, base64url: proved by whoever opens it, over their own channel. */
  readonly secret: string
  readonly until: number
}
export interface Waiting {
  readonly email?: string
  readonly person?: string
  readonly invitation?: string
  readonly until?: number
  readonly id: string
  readonly name: string
  readonly key: string
  readonly passkey: Passkey
  /** The six words both screens show. */
  readonly words: ReadonlyArray<string>
  readonly at: number
}
export interface Identity {
  readonly version: 1
  readonly setUpBy?: "us"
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
  readonly people?: ReadonlyArray<{
    readonly id: string
    readonly name: string
    readonly email?: string
    readonly invitation?: string
  }>
  /** Whether anybody else may be invited (guests.ts); off unless the machine's shell turned it on. */
  readonly sharing?: boolean
  readonly invitations?: ReadonlyArray<Invitation>
  /** Who opened an invitation and waits for the owner's yes: nothing is open to them. */
  readonly waiting?: ReadonlyArray<Waiting>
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

/**
 * What somebody else than the owner has here, in a file of its own. An older throne doesn't read it,
 * so it knows none of their keys and refuses them; were they in `identity.json`, it would take them
 * for the owner's. It says which identity it is of: after `throne leave` and a new `throne join`,
 * also by an older throne, it is another's and counts for nothing.
 */
interface Guests {
  readonly version: 1
  readonly machine: string
  /** A hash of the identity's secret. */
  readonly of: string
  readonly people: NonNullable<Identity["people"]>
  readonly devices: ReadonlyArray<Device>
  readonly sharing?: boolean | undefined
  readonly invitations?: Identity["invitations"] | undefined
  readonly waiting?: Identity["waiting"] | undefined
}

/** The two files of one identity, as the one that they are read as. */
const together = (own: Identity, guests: Guests | undefined): Identity => {
  const { people: _none, sharing: _off, invitations: _no, waiting: _nobody, ...identity } = own
  // One that says whose it is has no place in this file, and is never taken for the owner's.
  const devices = identity.devices.filter((one) => one.person === undefined)
  const theirs =
    guests && guests.machine === own.machine && guests.of === tokenHash(own.secret)
      ? guests
      : undefined
  if (!theirs) return { ...identity, devices }
  const { people, sharing, invitations, waiting } = theirs
  return {
    ...identity,
    people,
    devices: [...devices, ...theirs.devices],
    ...(sharing ? { sharing } : {}),
    ...(invitations?.length ? { invitations } : {}),
    ...(waiting?.length ? { waiting } : {}),
  }
}

/** What goes into each file: whose a thing is says where it is written. */
const apart = (identity: Identity): { own: Identity; guests: Guests | undefined } => {
  const { people = [], devices, sharing, invitations = [], waiting = [], ...rest } = identity
  const theirs = devices.filter((one) => one.person !== undefined)
  return {
    own: { ...rest, devices: devices.filter((one) => one.person === undefined) },
    guests:
      !sharing && people.length + theirs.length + invitations.length + waiting.length === 0
        ? undefined
        : {
            version: 1,
            machine: identity.machine,
            of: tokenHash(identity.secret),
            people,
            devices: theirs,
            sharing,
            invitations,
            waiting,
          },
  }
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

/** A file's content, or undefined where there is none. One that cannot be read throws. */
const readJson = <A>(file: string): A | undefined => {
  let text: string
  try {
    text = readFileSync(file, "utf8")
  } catch (error) {
    if ((error as { code?: string }).code === "ENOENT") return undefined
    throw error
  }
  return JSON.parse(text) as A
}

/** Puts a file there whole, the person's alone. */
const write = (file: string, content: object) => {
  const next = `${file}.new`
  rmSync(next, { force: true })
  const fd = openSync(next, "wx", 0o600)
  try {
    writeFileSync(fd, `${JSON.stringify(content, null, 2)}\n`)
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
  renameSync(next, file)
}

export class IdentityFile {
  private readonly file: string
  private readonly guests: string
  constructor(private readonly dir: string) {
    this.file = join(dir, "identity.json")
    this.guests = join(dir, "guests.json")
  }

  /**
   * The identity, with its guests, or undefined when this machine has none. Where either file is
   * there and cannot be read it throws: what is in one is nothing to go by without the other.
   */
  read(): Identity | undefined {
    const own = readJson<Identity>(this.file)
    if (own === undefined) return undefined
    if (own.version !== 1 || siteOf(own.site) !== own.site || !Array.isArray(own.devices))
      throw new Error("the link's identity file is not one this throne can read")
    const guests = readJson<Guests>(this.guests)
    if (
      guests !== undefined &&
      (guests.version !== 1 || !Array.isArray(guests.devices) || !Array.isArray(guests.people))
    )
      throw new Error("the link's file of guests is not one this throne can read")
    return together(own, guests)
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
      if (then === undefined) {
        rmSync(this.guests, { force: true })
        return rmSync(this.file, { force: true })
      }
      const { own, guests } = apart(then)
      // The guests first: cut off between the two, a new identity has nobody's guests.
      if (guests) write(this.guests, guests)
      else rmSync(this.guests, { force: true })
      write(this.file, own)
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
      // A second channel may have claimed this key while the passkey prompt was open.
      if (
        device.kind === "assistant" &&
        (base.devices.some((one) => one.key === device.key) ||
          (device.person !== undefined && !whose(base, device)))
      )
        throw new IdentityError("This assistant cannot be added.")
      if (device.kind && base.appsOnly)
        throw new IdentityError("This machine takes apps only. Nothing was changed.")
      return { ...base, devices: [...base.devices.filter((one) => one.key !== device.key), device] }
    })
  }

  /** Enrolment is for first boot only. Even leaving the site cannot revive the setup secret. */
  canEnrol(): boolean {
    return !this.read() && !existsSync(join(this.dir, "enrolled"))
  }

  enrol(identity: Identity, device: Device, expiresAt: number): void {
    this.change((now) => {
      if (now || Date.now() >= expiresAt)
        throw new IdentityError("This machine can no longer be enrolled.")
      // Spend the invitation under the identity lock, before publishing the device. A crash in
      // between requires a shell join, but cannot let the same invitation work twice.
      writeFileSync(join(this.dir, "enrolled"), "", { flag: "wx", mode: 0o600 })
      return { ...identity, setUpBy: "us", devices: [device] }
    })
  }

  /** Changes whenever either file does. */
  stamp(): string {
    const of = (file: string) => {
      try {
        const { ino, mtimeMs, size } = statSync(file)
        return `${ino}:${mtimeMs}:${size}`
      } catch {
        return ""
      }
    }
    const [own, guests] = [of(this.file), of(this.guests)]
    return own === "" && guests === "" ? "" : `${own} ${guests}`
  }
}
