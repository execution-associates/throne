// The encrypted channel: the Noise Protocol Framework, through salty-crypto's handshake as it
// is published. Its own primitives are not used: X25519, ChaCha20-Poly1305 and BLAKE2s come from
// @noble, which are audited. salty-crypto is not: this file is the only one that knows
// which library it is, so another can take its place. test/noise.test.ts holds both to the
// published Noise test vectors. The app's half is another implementation, Rust's snow
// (desktop/src-tauri/src/link/noise.rs), and the journeys have the two talk to each other.
import { chacha20poly1305 } from "@noble/ciphers/chacha.js"
import { x25519 } from "@noble/curves/ed25519.js"
import { blake2s } from "@noble/hashes/blake2.js"
import {
  type AEAD,
  type Algorithms,
  type DH,
  Handshake,
  type HandshakeOptions,
  type Hash,
  type Nonce,
  type TransportState,
} from "salty-crypto"
import { type Bytes, fields, toBase64url } from "./bytes.ts"

export interface KeyPair {
  readonly public: Bytes
  readonly secret: Bytes
}

export const publicKeyOf = (secret: Uint8Array): Bytes =>
  new Uint8Array(x25519.getPublicKey(secret))

export const newKeyPair = (): KeyPair => {
  const secret = new Uint8Array(x25519.utils.randomSecretKey())
  return { secret, public: publicKeyOf(secret) }
}

/**
 * A key pair whose secret this handle doesn't give: a browser's own (WebCrypto, not extractable;
 * how it is stored is packages/ui/src/linked/keep.ts's). It is only ever asked for one thing, and answers later.
 */
export interface HeldKey {
  readonly public: Bytes
  readonly secret: Bytes
  readonly agree: (remote: Bytes) => Promise<Bytes>
}
export const heldKey = (own: Uint8Array, agree: HeldKey["agree"]): HeldKey => ({
  public: new Uint8Array(own),
  secret: new Uint8Array(),
  agree,
})
const isHeld = (pair: KeyPair): pair is HeldKey => "agree" in pair

/** What held keys agreed on, ahead of the step that needs it: the handshake's own code cannot wait. */
const agreed = new WeakMap<object, Map<string, Bytes>>()

const dh: DH = {
  NAME: "25519",
  DHLEN: 32,
  generateKeypair: newKeyPair,
  // Refuses a public key that would make the shared secret all zeros.
  dh: (pair, key) => {
    const ready = agreed.get(pair)?.get(toBase64url(key))
    if (ready) return ready
    if (pair.secret.byteLength !== 32) throw new Error("the key was not asked in time")
    return x25519.getSharedSecret(pair.secret, key)
  },
}

const nonceBytes = (nonce: Nonce) => {
  const bytes = new Uint8Array(12)
  const view = new DataView(bytes.buffer)
  view.setUint32(0, nonce.extra, true)
  view.setUint32(4, nonce.lo, true)
  view.setUint32(8, nonce.hi, true)
  return bytes
}
const cipher = (key: DataView, nonce: Nonce, data?: Uint8Array) =>
  chacha20poly1305(
    new Uint8Array(key.buffer, key.byteOffset, 32),
    nonceBytes(nonce),
    data ?? new Uint8Array(),
  )
const unused = (): never => {
  throw new Error("not used by the handshake")
}
const aead: AEAD = {
  NAME: "ChaChaPoly",
  KEYBYTES: 32,
  NONCEBYTES: 12,
  TAGBYTES: 16,
  encrypt: (plain, key, nonce, data) => cipher(key, nonce, data).encrypt(plain),
  decrypt: (sealed, key, nonce, data) => cipher(key, nonce, data).decrypt(sealed),
  encrypt_detached: unused,
  decrypt_detached: unused,
}

const hash = {
  NAME: "BLAKE2s",
  KEYBYTES: 32,
  OUTBYTES: 32,
  BLOCKLEN: 64,
  digest: (input: Uint8Array) => blake2s(input),
} as unknown as Hash

export const algorithms: Algorithms = { dh, aead, hash }

/** A handshake that is over: messages in order, each opened once, and its name. */
export interface Secure {
  /** Different for every handshake: what the six words are made from. */
  readonly binding: Bytes
  readonly remote: Bytes
  seal(plain: Uint8Array): Bytes
  /** Throws for a message that was changed, left out, repeated or put in another order. */
  open(sealed: Uint8Array): Uint8Array
}

const secure = (state: TransportState, handshake: Handshake): Secure => ({
  binding: new Uint8Array(handshake.handshakeHash),
  remote: new Uint8Array(handshake.remoteStaticPublicKey!),
  seal: (plain) => new Uint8Array(state.send.encrypt(plain)),
  open: (sealed) => state.recv.decrypt(sealed),
})

const none = new Uint8Array()

/** The app's half: it speaks first and last. */
export class Initiator {
  private readonly handshake: Handshake
  private step = 0
  constructor(pattern: Pattern, options: HandshakeOptions) {
    this.handshake = new Handshake(algorithms, pattern, "initiator", options)
  }
  hello(): Bytes {
    if (this.step++ !== 0) throw new Error("a handshake is used once")
    return new Uint8Array(this.handshake.writeMessage(none).packet)
  }
  /** What the machine said in its reply, which `finish` may refuse by not being called. */
  read(reply: Uint8Array): { message: Uint8Array; remote: Bytes } {
    if (this.step++ !== 1) throw new Error("a handshake is used once")
    const { message } = this.handshake.readMessage(reply)
    return { message, remote: new Uint8Array(this.handshake.remoteStaticPublicKey!) }
  }
  /**
   * With a held key, between `read` and `finish`. In both patterns the initiator's own key is
   * used once, in the last message, with the machine's fresh key from the reply.
   */
  async prepare(): Promise<void> {
    const { staticKeypair: own, remoteEphemeralPublicKey: remote } = this.handshake
    if (!isHeld(own as KeyPair) || !remote) return
    const known = agreed.get(own) ?? new Map<string, Bytes>()
    agreed.set(own, known)
    known.set(toBase64url(remote), await (own as HeldKey).agree(new Uint8Array(remote)))
  }
  finish(message: Uint8Array): { secure: Secure; last: Bytes } {
    if (this.step++ !== 2) throw new Error("a handshake is used once")
    const { packet, finished } = this.handshake.writeMessage(message)
    if (!finished) throw new Error("the handshake is not over")
    return { secure: secure(finished, this.handshake), last: new Uint8Array(packet) }
  }
}

/** The machine's half. A message that fails ends it: nothing is tried twice. */
export class Responder {
  private readonly handshake: Handshake
  private step = 0
  constructor(pattern: Pattern, options: HandshakeOptions) {
    this.handshake = new Handshake(algorithms, pattern, "responder", options)
  }
  reply(hello: Uint8Array, message: Uint8Array): Bytes {
    if (this.step++ !== 0) throw new Error("a handshake is used once")
    this.handshake.readMessage(hello)
    return new Uint8Array(this.handshake.writeMessage(message).packet)
  }
  /** The app's key is `secure.remote`: proved here, and trusted only by whoever knows it. */
  finish(last: Uint8Array): { secure: Secure & { remote: Bytes }; message: Uint8Array } {
    if (this.step++ !== 1) throw new Error("a handshake is used once")
    const { message, finished } = this.handshake.readMessage(last)
    if (!finished) throw new Error("the handshake is not over")
    return { secure: secure(finished, this.handshake), message }
  }
}

/** Both ends' keys are pinned, and the app shows its own only to the machine it knows. */
export const sessionPattern = "XK"
/** Neither is known yet: the code is what both have. */
export const pairingPattern = "XXpsk0"
type Pattern = typeof sessionPattern | typeof pairingPattern

/** What a handshake is for, which both ends must agree on before a word is said. */
export const pairingPrologue: Bytes = fields("throne pairing v1")
export const sessionPrologue = (machine: string): Bytes => fields("throne session v1", machine)
