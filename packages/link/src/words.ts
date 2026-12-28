// Six words of the BIP 39 list, 66 bits, for a person to compare at both ends.
import { wordlist } from "@scure/bip39/wordlists/english.js"
import { type Bytes, fields, hash } from "./bytes.ts"

export const sixWords = (what: {
  readonly machineKey: Bytes
  readonly appKey: Bytes
  readonly binding: Bytes
}): ReadonlyArray<string> => {
  const digest = hash(fields("throne words v1", what.machineKey, what.appKey, what.binding))
  let bits = 0n
  for (const byte of digest.subarray(0, 9)) bits = (bits << 8n) | BigInt(byte)
  return Array.from(
    { length: 6 },
    (_, at) => wordlist[Number((bits >> BigInt(61 - at * 11)) & 2047n)]!,
  )
}
