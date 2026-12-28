import { expect, test } from "bun:test"
import {
  codeLength,
  codeOf,
  codeParts,
  commits,
  fields,
  inFours,
  newCode,
  newKeyPair,
  readCode,
  sixWords,
} from "../src/index.ts"

test("a code is 128 bits in 26 characters, read back however it is typed", () => {
  expect(codeOf(new Uint8Array(16))).toBe("0".repeat(26))
  expect(codeOf(new Uint8Array(16).fill(255))).toBe(`${"Z".repeat(25)}W`)
  const { code } = newCode(newKeyPair().public)
  expect(code).toHaveLength(codeLength)
  expect(readCode(inFours(code))).toBe(code)
  expect(readCode(` ${code.toLowerCase()} `)).toBe(code)
  expect(readCode(`${"0".repeat(20)}OILoI0`)).toBe(`${"0".repeat(20)}011010`)
  expect(readCode(code.slice(1))).toBeUndefined()
  expect(readCode(`${"0".repeat(25)}U`)).toBeUndefined()
  // Bits past the 128th are no second spelling of a code.
  expect(readCode(`${"0".repeat(25)}1`)).toBeUndefined()
})

test("a code is one machine key's, and says nothing of what it is used for", () => {
  const [machine, other] = [newKeyPair().public, newKeyPair().public]
  const { code, opening } = newCode(machine)
  expect(commits(code, machine, opening)).toBe(true)
  expect(commits(code, other, opening)).toBe(false)
  expect(commits(code, machine, new Uint8Array(32))).toBe(false)
  expect(commits(code, machine, opening.subarray(1))).toBe(false)
  const { room, key } = codeParts(code)
  expect(room).toHaveLength(22)
  expect(Buffer.from(key).toString("base64url")).not.toContain(room)
  expect(codeParts(code)).toEqual({ room, key })
})

test("fields hash apart where they are cut apart", () => {
  expect(fields("ab", "c")).not.toEqual(fields("a", "bc"))
  expect(fields("a", 1)).not.toEqual(fields("a", "1"))
  expect(() => fields(-1)).toThrow()
})

test("the six words change with either key and with the handshake", () => {
  const [machineKey, appKey, binding] = [1, 2, 3].map((n) => new Uint8Array(32).fill(n)) as [
    Uint8Array<ArrayBuffer>,
    Uint8Array<ArrayBuffer>,
    Uint8Array<ArrayBuffer>,
  ]
  const words = sixWords({ machineKey, appKey, binding })
  expect(words).toHaveLength(6)
  const zero = new Uint8Array(32)
  for (const other of [
    { machineKey: zero, appKey, binding },
    { machineKey, appKey: zero, binding },
    { machineKey, appKey, binding: zero },
  ])
    expect(sixWords(other)).not.toEqual(words)
})
