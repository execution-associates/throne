// Checking what a person's passkey signed, against the public key this machine keeps: WebAuthn's
// rules for an assertion (its section 7.2), the ones that hold where nothing is optional. Which
// site it was made on is this machine's own knowledge, since it joined, and never a message's.
// The signature itself is OpenSSL's to check.
import {
  createHash,
  createPublicKey,
  type JsonWebKeyInput,
  type KeyObject,
  verify,
} from "node:crypto"
import {
  challengeElsewhere,
  fromBase64url,
  type Passkey,
  type PasskeyProof,
  same,
} from "@throne/link"

const sha256 = (data: string | Uint8Array) => createHash("sha256").update(data).digest()

/** The integers and byte strings of a COSE key: a CBOR map of nothing else, read to its last byte. */
export const readCose = (bytes: Uint8Array): Map<number, number | Uint8Array> => {
  let at = 0
  const byte = () => {
    if (at >= bytes.byteLength) throw new Error("a key that ends early")
    return bytes[at++]!
  }
  const head = () => {
    const first = byte()
    const small = first & 31
    if (small < 24) return { major: first >> 5, value: small }
    if (small === 24) return { major: first >> 5, value: byte() }
    if (small === 25) return { major: first >> 5, value: (byte() << 8) | byte() }
    throw new Error("not a key of a passkey's")
  }
  const item = (): number | Uint8Array => {
    const { major, value } = head()
    if (major === 0) return value
    if (major === 1) return -1 - value
    if (major !== 2 || at + value > bytes.byteLength) throw new Error("not a key of a passkey's")
    return bytes.subarray(at, (at += value))
  }
  const { major, value: count } = head()
  if (major !== 5) throw new Error("not a key")
  const key = new Map<number, number | Uint8Array>()
  for (let one = 0; one < count; one++) {
    const label = item()
    if (typeof label !== "number" || key.has(label)) throw new Error("not a key of a passkey's")
    key.set(label, item())
  }
  if (at !== bytes.byteLength) throw new Error("more than a key")
  return key
}

/** The three kinds of key that passkeys are made with: ES256, EdDSA and RS256. */
export const publicKeyOf = (cose: Uint8Array): { key: KeyObject; hash: string | null } => {
  const read = readCose(cose)
  const part = (label: number) => {
    const value = read.get(label)
    if (!(value instanceof Uint8Array)) throw new Error("a key with a part missing")
    return Buffer.from(value).toString("base64url")
  }
  const as = (jwk: JsonWebKeyInput["key"], hash: string | null) => ({
    key: createPublicKey({ key: jwk, format: "jwk" }),
    hash,
  })
  const [kind, algorithm, curve] = [read.get(1), read.get(3), read.get(-1)]
  if (kind === 2 && algorithm === -7 && curve === 1)
    return as({ kty: "EC", crv: "P-256", x: part(-2), y: part(-3) }, "sha256")
  if (kind === 1 && algorithm === -8 && curve === 6)
    return as({ kty: "OKP", crv: "Ed25519", x: part(-2) }, null)
  if (kind === 3 && algorithm === -257)
    return as({ kty: "RSA", n: part(-1), e: part(-2) }, "sha256")
  throw new Error("a kind of key this machine does not check")
}

/** The person was there, and was checked: a touch alone is not enough. */
const present = 0x01
const verified = 0x04

export const provesPasskey = async (
  proof: PasskeyProof,
  {
    challenge,
    passkey,
    site,
    passkeys = site,
  }: {
    challenge: string
    passkey: Passkey
    /** Where throne's page is. */
    site: string
    /** Whose passkey it is: the sign-in's own origin, when that is another. */
    passkeys?: string | undefined
  },
): Promise<boolean> => {
  try {
    if (proof.id !== passkey.id) return false
    // Asked on throne's page for the sign-in's passkey, or in the sign-in's own window, which signs
    // under this page's name. Exactly those two: another host beside them is a stranger.
    const { origin: home, hostname } = new URL(passkeys)
    const page = new URL(site).origin
    const clientData = fromBase64url(proof.response.clientDataJSON)
    const told = JSON.parse(new TextDecoder().decode(clientData)) as Record<string, unknown>
    if (told.type !== "webauthn.get") return false
    const here = told.origin === page && told.challenge === challenge
    const there =
      home !== page &&
      told.origin === home &&
      told.challenge === challengeElsewhere(page, challenge)
    if (!here && !there) return false
    // Asked for inside another site's frame.
    if (told.crossOrigin === true || told.topOrigin !== undefined) return false
    const data = fromBase64url(proof.response.authenticatorData)
    if (data.byteLength < 37 || !same(data.subarray(0, 32), sha256(hostname))) return false
    // Its count is not looked at: passkeys that are kept in step between devices count nothing.
    if ((data[32]! & present) === 0 || (data[32]! & verified) === 0) return false
    const { key, hash } = publicKeyOf(fromBase64url(passkey.publicKey))
    return verify(
      hash,
      Buffer.concat([data, sha256(clientData)]),
      key,
      fromBase64url(proof.response.signature),
    )
  } catch {
    return false
  }
}
