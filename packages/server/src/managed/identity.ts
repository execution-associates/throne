// Who this machine is on the link, and which apps may open it: one file, the person's alone.
// `throne join`, `throne leave` and `throne devices` write it from the machine's own shell, and
// the server reads it. Nothing that arrives over the link or from the site changes it.
//
// Agents run as the same user as throne, so an agent here can read this file and write it. Until
// they run as another user, the link protects this machine from everybody but its own agents.
import { randomBytes } from "node:crypto"
import {
  chmodSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs"
import { join } from "node:path"
import { type Bytes, fromBase64url, newKeyPair, publicKeyOf, toBase64url } from "@throne/link"

export interface Device {
  readonly id: string
  readonly name: string
  /** The app's public key, base64url. */
  readonly key: string
  readonly addedAt: number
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

  write(identity: Identity) {
    mkdirSync(this.dir, { recursive: true, mode: 0o700 })
    chmodSync(this.dir, 0o700)
    const next = `${this.file}.${process.pid}`
    writeFileSync(next, `${JSON.stringify(identity, null, 2)}\n`, { mode: 0o600 })
    renameSync(next, this.file)
  }

  remove() {
    rmSync(this.file, { force: true })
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
