// Checking what a person's passkey signed, against the public key this machine keeps. Which site
// it was made on is this machine's own knowledge, the site it joined, and never a message's.
import { fromBase64url, type Passkey, type PasskeyProof } from "@throne/link"
import {
  type AuthenticationResponseJSON,
  verifyAuthenticationResponse,
} from "@simplewebauthn/server"

export const provesPasskey = async (
  proof: PasskeyProof,
  { challenge, passkey, site }: { challenge: string; passkey: Passkey; site: string },
): Promise<boolean> => {
  try {
    if (proof.id !== passkey.id) return false
    const told = JSON.parse(
      new TextDecoder().decode(fromBase64url(proof.response.clientDataJSON)),
    ) as { crossOrigin?: unknown }
    // Asked for inside another site's frame.
    if (told.crossOrigin === true) return false
    const { origin, hostname } = new URL(site)
    const { verified } = await verifyAuthenticationResponse({
      response: proof as AuthenticationResponseJSON,
      expectedChallenge: challenge,
      expectedOrigin: origin,
      expectedRPID: hostname,
      requireUserVerification: true,
      // Passkeys that are kept in step between devices count nothing.
      credential: { id: passkey.id, publicKey: fromBase64url(passkey.publicKey), counter: 0 },
    })
    return verified
  } catch {
    return false
  }
}
