// Bytes, and the one way they are put together before they are hashed or signed: each field
// behind its length, so that no two lists of fields read the same.
import { hkdf } from "@noble/hashes/hkdf.js"
import { sha256 } from "@noble/hashes/sha2.js"

export type Bytes = Uint8Array<ArrayBuffer>

export const utf8 = (text: string): Bytes => new TextEncoder().encode(text)
export const text = (bytes: Uint8Array): string => new TextDecoder("utf-8").decode(bytes)

export const concat = (...parts: ReadonlyArray<Uint8Array>): Bytes => {
  const all = new Uint8Array(parts.reduce((sum, part) => sum + part.byteLength, 0))
  let at = 0
  for (const part of parts) {
    all.set(part, at)
    at += part.byteLength
  }
  return all
}

export const toBase64url = (bytes: Uint8Array): string => {
  let binary = ""
  for (let at = 0; at < bytes.length; at += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000))
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "")
}

/** Throws on anything that is not base64url. */
export const fromBase64url = (given: string): Bytes => {
  if (!/^[\w-]*$/.test(given)) throw new Error("not base64url")
  const binary = atob(given.replaceAll("-", "+").replaceAll("_", "/"))
  return Uint8Array.from(binary, (char) => char.charCodeAt(0))
}

export const randomBytes = (length: number): Bytes => crypto.getRandomValues(new Uint8Array(length))

export const hash = (bytes: Uint8Array): Bytes => new Uint8Array(sha256(bytes))

/** Whether two values are the same, in time that says nothing about where they differ. */
export const same = (a: Uint8Array, b: Uint8Array): boolean => {
  if (a.byteLength !== b.byteLength) return false
  let difference = 0
  for (let at = 0; at < a.byteLength; at++) difference |= a[at]! ^ b[at]!
  return difference === 0
}

/** Fields, each behind its length in four bytes. Text is UTF-8 and a number eight bytes. */
export const fields = (...parts: ReadonlyArray<Uint8Array | string | number>): Bytes =>
  concat(
    ...parts.flatMap((part) => {
      let bytes: Uint8Array
      if (typeof part === "number") {
        if (!Number.isSafeInteger(part) || part < 0) throw new Error("not a whole number")
        bytes = new Uint8Array(8)
        new DataView(bytes.buffer as ArrayBuffer).setBigUint64(0, BigInt(part))
      } else bytes = typeof part === "string" ? utf8(part) : part
      const length = new Uint8Array(4)
      new DataView(length.buffer).setUint32(0, bytes.byteLength)
      return [length, bytes]
    }),
  )

/** 32 bytes for one purpose, named by its label. */
export const derive = (secret: Uint8Array, label: string): Bytes =>
  new Uint8Array(hkdf(sha256, secret, undefined, utf8(label), 32))

/** A token as the site keeps it: only its hash. */
export const tokenHash = (token: string): string => toBase64url(hash(utf8(token)))
