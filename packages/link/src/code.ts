// The one-use code `throne join` shows: 128 bits in 26 characters of Base32 (Crockford's,
// which has no I, L, O or U). Both ends take two things from it, which say nothing of each other
// or of it: where they meet, which the relay sees, and the handshake's shared key, which it never
// does.
import { type Bytes, derive, fields, hash, randomBytes, toBase64url, utf8 } from "./bytes.ts"

const alphabet = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"
export const codeLength = 26
/** How long a code is good for. */
export const codeMs = 10 * 60_000

export const codeOf = (bytes: Uint8Array): string => {
  if (bytes.byteLength !== 16) throw new Error("a code is 128 bits")
  let value = 0n
  for (const byte of bytes) value = (value << 8n) | BigInt(byte)
  value <<= 2n
  let code = ""
  for (let at = 0; at < codeLength; at++) {
    code = alphabet[Number(value & 31n)]! + code
    value >>= 5n
  }
  return code
}

/**
 * A machine's code for one pairing. It is a hash of the machine's key and 32 random bytes, so it
 * is both a secret nobody can guess and the machine's word on which key is its own: the app is
 * told the random bytes inside the handshake and checks (`commits`). Somebody who learned the
 * code could still not show the app another key.
 */
export const newCode = (machineKey: Uint8Array): { code: string; opening: Bytes } => {
  const opening = randomBytes(32)
  return { code: codeFor(machineKey, opening), opening }
}
const codeFor = (machineKey: Uint8Array, opening: Uint8Array) =>
  codeOf(hash(fields("throne pairing code v1", machineKey, opening)).subarray(0, 16))

/** Whether a code is this machine key's. */
export const commits = (code: string, machineKey: Uint8Array, opening: Uint8Array): boolean =>
  opening.byteLength === 32 && codeFor(machineKey, opening) === code

/** As a terminal shows it, in fours. */
export const inFours = (code: string): string => (code.match(/.{1,4}/g) ?? []).join("-")

/** What a person typed, as a code, or undefined. I and L are read as 1, and O as 0. */
export const readCode = (typed: string): string | undefined => {
  const code = typed
    .toUpperCase()
    .replaceAll(/[\s-]/g, "")
    .replaceAll(/[IL]/g, "1")
    .replaceAll("O", "0")
  if (code.length !== codeLength || [...code].some((char) => !alphabet.includes(char)))
    return undefined
  // The last character has two bits to spare, which are zero: one code, one spelling.
  return alphabet.indexOf(code.at(-1)!) % 4 === 0 ? code : undefined
}

export interface CodeParts {
  /** The room at the relay. */
  readonly room: string
  readonly key: Bytes
}

export const codeParts = (code: string): CodeParts => {
  const secret = utf8(code)
  return {
    room: toBase64url(derive(secret, "throne pairing room v1").subarray(0, 16)),
    key: derive(secret, "throne pairing key v1"),
  }
}
