// A passkey for tests: an authenticator and a browser's part of WebAuthn, honest or not.
import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto"
import { type Passkey, type PasskeyProof, toBase64url } from "@throne/link"

const sha256 = (data: string | Uint8Array) => createHash("sha256").update(data).digest()

export interface Asked {
  readonly challenge: string
  readonly origin: string
  readonly rpId?: string
  readonly crossOrigin?: boolean
  readonly verified?: boolean
  readonly type?: string
}

export class TestPasskey {
  private readonly pair = generateKeyPairSync("ec", { namedCurve: "P-256" })
  readonly id = toBase64url(randomBytes(16))

  get passkey(): Passkey {
    const { x, y } = this.pair.publicKey.export({ format: "jwk" }) as { x: string; y: string }
    // COSE: {1: 2 (EC2), 3: -7 (ES256), -1: 1 (P-256), -2: x, -3: y}
    const cose = Buffer.concat([
      Buffer.from("a5010203262001215820", "hex"),
      Buffer.from(x, "base64url"),
      Buffer.from("225820", "hex"),
      Buffer.from(y, "base64url"),
    ])
    return { id: this.id, publicKey: toBase64url(cose) }
  }

  prove({
    challenge,
    origin,
    rpId = new URL(origin).hostname,
    crossOrigin = false,
    verified = true,
    type = "webauthn.get",
  }: Asked): PasskeyProof {
    const clientData = Buffer.from(JSON.stringify({ type, challenge, origin, crossOrigin }))
    const authenticatorData = Buffer.concat([
      sha256(rpId),
      Buffer.from([verified ? 0x05 : 0x01]),
      Buffer.alloc(4),
    ])
    const signature = sign(
      "sha256",
      Buffer.concat([authenticatorData, sha256(clientData)]),
      this.pair.privateKey,
    )
    return {
      id: this.id,
      rawId: this.id,
      type: "public-key",
      response: {
        clientDataJSON: toBase64url(clientData),
        authenticatorData: toBase64url(authenticatorData),
        signature: toBase64url(signature),
      },
      clientExtensionResults: {},
    }
  }
}
