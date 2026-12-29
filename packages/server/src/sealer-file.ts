// A machine's sealing key: a 0600 file of throne's state, made when there is none.
import { randomBytes } from "node:crypto"
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname } from "node:path"
import { Sealer } from "./sealer.ts"

export const fileSealer = (file: string): Sealer =>
  new Sealer(() => {
    if (!existsSync(file)) {
      mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
      // Two sealers on one key file (alerts', secrets'): the first to write it wins.
      try {
        writeFileSync(file, randomBytes(32).toString("base64"), { mode: 0o600, flag: "wx" })
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error
      }
    }
    chmodSync(file, 0o600)
    const key = Buffer.from(readFileSync(file, "utf8").trim(), "base64")
    if (key.length !== 32) throw new Error(`${file} is not a 32-byte key`)
    return key
  })
