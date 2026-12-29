// Secrets at rest: what is kept in the database sealed, with a key that is not in it.
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto"

/** AES-256-GCM under a 32-byte key. Where the key is kept is the host's to say (sealer-file.ts). */
export class Sealer {
  private key: Buffer | undefined
  constructor(private readonly keyOf: () => Buffer) {}

  private get(): Buffer {
    if (this.key) return this.key
    const key = this.keyOf()
    if (key.length !== 32) throw new Error("the sealing key is not one of 32 bytes")
    this.key = key
    return key
  }

  seal(plain: string): string {
    const nonce = randomBytes(12)
    const c = createCipheriv("aes-256-gcm", this.get(), nonce)
    const body = Buffer.concat([c.update(plain, "utf8"), c.final()])
    return `v1:${Buffer.concat([nonce, body, c.getAuthTag()]).toString("base64")}`
  }

  open(sealed: string): string {
    if (!sealed.startsWith("v1:")) throw new Error("unknown format")
    const raw = Buffer.from(sealed.slice(3), "base64")
    if (raw.length < 28) throw new Error("too short")
    const d = createDecipheriv("aes-256-gcm", this.get(), raw.subarray(0, 12))
    d.setAuthTag(raw.subarray(raw.length - 16))
    return Buffer.concat([d.update(raw.subarray(12, raw.length - 16)), d.final()]).toString("utf8")
  }
}
