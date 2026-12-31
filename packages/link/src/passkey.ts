// What a passkey signs. A challenge names what it is for, the machine, and the one channel it is
// asked on by its handshake, so a signature is good for that and nothing else: not on another
// channel, not for another act, and not twice, since each has 32 fresh bytes of the machine's.
import { fields, hash, randomBytes, toBase64url, utf8 } from "./bytes.ts"

export type Purpose = "pair" | "open" | "let-in" | "assistant" | "times" | "join" | "owner"

export const newChallenge = (
  purpose: Purpose,
  machine: string,
  binding: Uint8Array,
  ...details: ReadonlyArray<string>
): string =>
  toBase64url(
    hash(fields(`throne passkey ${purpose} v1`, machine, binding, randomBytes(32), ...details)),
  )

/** How long a person has to answer one. */
export const challengeMs = 2 * 60_000

/**
 * What is signed in the sign-in's own window for a page elsewhere: not the page's challenge but a
 * hash that names the page, so that no page gets a challenge of the sign-in's own signed there.
 */
export const challengeElsewhere = (page: string, challenge: string): string =>
  toBase64url(hash(utf8(`passkey for another site v1\n${page}\n${challenge}`)))
