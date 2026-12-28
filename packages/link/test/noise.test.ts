// Both halves of the handshakes throne uses, against the published Noise test vectors.
import { expect, test } from "bun:test"
import { Handshake, type HandshakeOptions, type TransportState } from "salty-crypto"
import {
  algorithms,
  Initiator,
  newKeyPair,
  pairingPattern,
  pairingPrologue,
  publicKeyOf,
  Responder,
  sessionPattern,
  sessionPrologue,
} from "../src/index.ts"
import { vectors as production } from "./production.json"
import { vectors } from "./vectors.json"

const bytes = (hex: string) => Uint8Array.from(Buffer.from(hex, "hex"))
const pair = (secret: string) => ({ secret: bytes(secret), public: publicKeyOf(bytes(secret)) })
const hex = (given: Uint8Array) => Buffer.from(given).toString("hex")

for (const one of vectors) {
  test(one.protocol_name, () => {
    const pattern = one.protocol_name.split("_")[1]!
    const side = (who: "init" | "resp"): HandshakeOptions => {
      const given = one as unknown as Record<string, string | string[] | undefined>
      const at = (name: string) => given[`${who}_${name}`]
      const psks = at("psks") as string[] | undefined
      const remote = at("remote_static") as string | undefined
      return {
        prologue: bytes(at("prologue") as string),
        staticKeypair: pair(at("static") as string),
        pregeneratedEphemeralKeypair: pair(at("ephemeral") as string),
        ...(remote ? { remoteStaticPublicKey: bytes(remote) } : {}),
        ...(psks ? { preSharedKeys: psks.map(bytes) } : {}),
      }
    }
    const a = new Handshake(algorithms, pattern, "initiator", side("init"))
    const b = new Handshake(algorithms, pattern, "responder", side("resp"))
    let done: [TransportState, TransportState] | undefined
    one.messages.forEach((message, at) => {
      const payload = bytes(message.payload)
      const fromA = at % 2 === 0
      if (done) {
        const [sender, receiver] = fromA ? done : [done[1], done[0]]
        const sealed = sender.send.encrypt(payload)
        expect(hex(sealed)).toBe(message.ciphertext)
        expect(hex(receiver.recv.decrypt(sealed))).toBe(message.payload)
        return
      }
      const [sender, receiver] = fromA ? [a, b] : [b, a]
      const sent = sender.writeMessage(payload)
      expect(hex(sent.packet)).toBe(message.ciphertext)
      const read = receiver.readMessage(sent.packet)
      expect(hex(read.message)).toBe(message.payload)
      if (sent.finished && read.finished)
        done = fromA ? [sent.finished, read.finished] : [read.finished, sent.finished]
    })
    expect(done).toBeDefined()
    if (one.handshake_hash) expect(hex(a.handshakeHash)).toBe(one.handshake_hash)
  })
}

// The two as throne uses them, whole. The app's end is held to the same bytes
// (desktop/src-tauri/src/link/noise.rs).
for (const one of production) {
  test(`as used: ${one.protocol}`, () => {
    const pairing = one.psk !== null
    expect(one.protocol).toBe(
      `Noise_${pairing ? pairingPattern : sessionPattern}_25519_ChaChaPoly_BLAKE2s`,
    )
    const prologue = pairing ? pairingPrologue : sessionPrologue("m_AAAAAAAAAAAAAAAA")
    expect(hex(prologue)).toBe(one.prologue)
    expect(hex(pair(one.app).public)).toBe(one.appPublic)
    expect(hex(pair(one.machine).public)).toBe(one.machinePublic)
    const common = { prologue, ...(one.psk ? { preSharedKeys: [bytes(one.psk)] } : {}) }
    const from = new Initiator(pairing ? pairingPattern : sessionPattern, {
      ...common,
      staticKeypair: pair(one.app),
      pregeneratedEphemeralKeypair: pair(one.appEphemeral),
      ...(pairing ? {} : { remoteStaticPublicKey: bytes(one.machinePublic) }),
    })
    const to = new Responder(pairing ? pairingPattern : sessionPattern, {
      ...common,
      staticKeypair: pair(one.machine),
      pregeneratedEphemeralKeypair: pair(one.machineEphemeral),
    })
    const [hello, reply, last, ...transport] = one.messages
    expect(hex(from.hello())).toBe(hello!.sent)
    expect(hex(to.reply(bytes(hello!.sent), bytes(reply!.payload)))).toBe(reply!.sent)
    expect(hex(from.read(bytes(reply!.sent)).message)).toBe(reply!.payload)
    const ours = from.finish(bytes(last!.payload))
    expect(hex(ours.last)).toBe(last!.sent)
    const theirs = to.finish(bytes(last!.sent))
    expect(hex(theirs.message)).toBe(last!.payload)
    expect(hex(theirs.secure.remote)).toBe(one.appPublic)
    expect([hex(ours.secure.binding), hex(theirs.secure.binding)]).toEqual([
      one.binding,
      one.binding,
    ])
    expect(transport).toHaveLength(5)
    for (const { from: who, payload, sent } of transport) {
      const [sender, receiver] =
        who === "app" ? [ours.secure, theirs.secure] : [theirs.secure, ours.secure]
      expect(hex(sender.seal(bytes(payload)))).toBe(sent)
      expect(hex(receiver.open(bytes(sent)))).toBe(payload)
    }
  })
}

const machine = newKeyPair()
const app = newKeyPair()
const session = () => {
  const prologue = sessionPrologue("m_1")
  const from = new Initiator(sessionPattern, {
    staticKeypair: app,
    remoteStaticPublicKey: machine.public,
    prologue,
  })
  const to = new Responder(sessionPattern, { staticKeypair: machine, prologue })
  return { from, to }
}
const none = new Uint8Array()

test("a session proves both keys, and its messages open once and in order", () => {
  const { from, to } = session()
  from.read(to.reply(from.hello(), none))
  const { secure: ours, last } = from.finish(none)
  const { secure: theirs } = to.finish(last)
  expect(hex(theirs.remote)).toBe(hex(app.public))
  expect(hex(theirs.binding)).toBe(hex(ours.binding))
  const [one, two] = ["one", "two"].map((text) => ours.seal(Buffer.from(text)))
  expect(() => theirs.open(two!)).toThrow()
  expect(Buffer.from(theirs.open(one!)).toString()).toBe("one")
  expect(() => theirs.open(one!)).toThrow()
  expect(Buffer.from(theirs.open(two!)).toString()).toBe("two")
})

test("another machine's key, or another machine's name, ends a session's handshake", () => {
  const { from } = session()
  const other = new Responder(sessionPattern, {
    staticKeypair: newKeyPair(),
    prologue: sessionPrologue("m_1"),
  })
  expect(() => other.reply(from.hello(), none)).toThrow()
  const elsewhere = new Responder(sessionPattern, {
    staticKeypair: machine,
    prologue: sessionPrologue("m_2"),
  })
  expect(() => elsewhere.reply(session().from.hello(), none)).toThrow()
})

test("a recorded handshake opens nothing", () => {
  const first = session()
  const hello = first.from.hello()
  first.from.read(first.to.reply(hello, none))
  const { last, secure } = first.from.finish(none)
  first.to.finish(last)
  const said = secure.seal(Buffer.from("hello"))
  // The machine answers a recorded hello with a new key of its own, so what followed fits no more.
  const again = session().to
  again.reply(hello, none)
  expect(() => again.finish(last)).toThrow()
  expect(said.byteLength).toBeGreaterThan(0)
})

test("without the code's key, pairing ends at the first message", () => {
  const key = crypto.getRandomValues(new Uint8Array(32))
  const wrong = crypto.getRandomValues(new Uint8Array(32))
  const to = new Responder(pairingPattern, {
    staticKeypair: machine,
    preSharedKeys: [key],
    prologue: pairingPrologue,
  })
  const from = new Initiator(pairingPattern, {
    staticKeypair: app,
    preSharedKeys: [wrong],
    prologue: pairingPrologue,
  })
  expect(() => to.reply(from.hello(), none)).toThrow()
})
