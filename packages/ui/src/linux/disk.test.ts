import { createCipheriv, randomBytes } from "node:crypto"
import { crc32 } from "node:zlib"
import { expect, test } from "vitest"
import { type DiskFile, isUnreadable, journalled, sealed, xts } from "./disk.ts"

const sector = 512
const key = new Uint8Array(randomBytes(64))

test("it is AES-256-XTS as others have it", () => {
  const plain = new Uint8Array(randomBytes(sector * 3))
  const ours = xts(key)(plain, 7, sector * 5, "encrypt")
  for (const n of [0, 1, 2]) {
    const place = Buffer.alloc(16)
    place.writeUInt32LE(5 + n, 0)
    place.writeUInt32LE(7, 4)
    const theirs = createCipheriv("aes-256-xts", key, place)
    expect(Buffer.from(ours.subarray(n * sector, (n + 1) * sector))).toEqual(
      theirs.update(plain.subarray(n * sector, (n + 1) * sector)),
    )
  }
  expect(xts(key)(ours, 7, sector * 5, "decrypt")).toEqual(plain)
})

/** A folder in memory, as a browser's: what is not written of a file reads as noughts. */
const folder = () => {
  const files = new Map<string, Uint8Array>()
  return {
    files,
    list: async () => [...files.keys()],
    remove: async (name: string) => void files.delete(name),
    size: async (name: string) => files.get(name)!.length,
    open: async (name: string): Promise<DiskFile> => {
      if (!files.has(name)) files.set(name, new Uint8Array(0))
      const now = () => files.get(name)!
      return {
        read(into, { at }) {
          const part = now().subarray(at, at + into.length)
          into.set(part)
          return part.length
        },
        write(from, { at }) {
          const longer = new Uint8Array(Math.max(now().length, at + from.length))
          longer.set(now())
          longer.set(from, at)
          files.set(name, longer)
          return from.length
        },
        getSize: () => now().length,
        truncate: () => {},
        flush: () => {},
        close: () => {},
      }
    },
  }
}

test("what is written is read again with the key alone, and what never was is empty", async () => {
  const under = folder()
  const words = "-----BEGIN OPENSSH PRIVATE KEY-----".padEnd(sector * 2, ".")
  const plain = new TextEncoder().encode(words)
  const file = await sealed(under, key).open("e3", true)
  expect(file.write(plain, { at: sector * 4 })).toBe(plain.length)
  // The caller's own bytes are as they were.
  expect(new TextDecoder().decode(plain)).toBe(words)
  const lies = under.files.get("e3")!
  expect(Buffer.from(lies).includes("OPENSSH")).toBe(false)
  // The same words elsewhere look otherwise.
  expect(lies.subarray(sector * 4, sector * 5)).not.toEqual(lies.subarray(sector * 5, sector * 6))
  const all = new Uint8Array(sector * 8).fill(1)
  expect(file.read(all, { at: 0 })).toBe(sector * 6)
  expect(all.subarray(0, sector * 4).every((one) => one === 0)).toBe(true)
  expect(new TextDecoder().decode(all.subarray(sector * 4, sector * 6))).toBe(words)
  const other = await sealed(under, new Uint8Array(randomBytes(64))).open("e3", false)
  other.read(all, { at: 0 })
  expect(Buffer.from(all).includes("OPENSSH")).toBe(false)
  expect(() => file.read(new Uint8Array(100), { at: 3 })).toThrow("part of a sector")
})

test("a header that another key wrote, or that was lost, is no empty disk", async () => {
  const header = () => {
    const said = new TextEncoder().encode(JSON.stringify({ v: 1, identity: "x" }))
    const out = new Uint8Array(4096)
    out.set(new TextEncoder().encode("KWOPFSH1"))
    new DataView(out.buffer).setUint32(8, said.length, true)
    new DataView(out.buffer).setUint32(12, crc32(said), true)
    out.set(said, 16)
    return out
  }
  const under = folder()
  expect(await isUnreadable(sealed(under, key))).toBe(false)
  const meta = await sealed(under, key).open("meta", true)
  expect(await isUnreadable(sealed(under, key))).toBe(false)
  // unkernel writes the second first, and either is enough.
  meta.write(header(), { at: 4096 })
  expect(await isUnreadable(sealed(under, key))).toBe(false)
  expect(await isUnreadable(sealed(under, new Uint8Array(randomBytes(64))))).toBe(true)
  meta.write(header().fill(9, 20, 30), { at: 4096 })
  expect(await isUnreadable(sealed(under, key))).toBe(true)
  // What was on it, and nothing that says so.
  const lost = folder()
  await lost.open("e0")
  expect(await isUnreadable(sealed(lost, key))).toBe(true)
})

test("ext4 is told in its first block to journal what is in files, once, and nothing else there changes", async () => {
  const disk = new Uint8Array(4096).map((_, n) => (n * 7) & 255)
  const block = new DataView(disk.buffer, 1024, 1024)
  block.setUint16(0x38, 0xef53, true)
  block.setUint32(0x100, 0x0c, true)
  let writes = 0
  const blocks = {
    read: (at: number, into: ReadonlyArray<Uint8Array>) =>
      into.forEach((one) => one.set(disk.subarray(at, at + one.length))),
    write: (at: number, from: ReadonlyArray<Uint8Array>) => {
      writes++
      for (const one of from) disk.set(one, at)
    },
    flush: () => {},
  }
  /** As ext4 sums it, by another's table and not by ours. */
  const sum = () => {
    const table = Array.from({ length: 256 }, (_, n) => {
      for (let k = 0; k < 8; k++) n = n & 1 ? (n >>> 1) ^ 0x82f63b78 : n >>> 1
      return n >>> 0
    })
    let c = 0xffffffff
    for (const one of disk.subarray(1024, 1024 + 0x3fc))
      c = (table[(c ^ one) & 255]! ^ (c >>> 8)) >>> 0
    return c
  }
  for (const summed of [false, true]) {
    block.setUint32(0x64, summed ? 0x46a : 0x6a, true)
    block.setUint32(0x100, 0x0c, true)
    if (summed) block.setUint32(0x3fc, sum(), true)
    const before = disk.slice()
    writes = 0
    expect(await journalled(blocks)).toBe(true)
    expect(await journalled(blocks)).toBe(true)
    expect(writes).toBe(1)
    expect(block.getUint32(0x100, true)).toBe(0x2c)
    if (summed) expect(block.getUint32(0x3fc, true)).toBe(sum())
    const changed = [...disk.keys()].filter((n) => disk[n] !== before[n]).map((n) => n - 1024)
    expect(changed.every((n) => n === 0x100 || (summed && n >= 0x3fc))).toBe(true)
  }
  // Half of it was written and not the rest, as a computer may that loses its power: it is finished.
  const right = disk.slice()
  const last = block.getUint32(0x3fc, true)
  for (const way of [0x0c, 0x4c, 0x6c]) {
    block.setUint32(0x100, way, true)
    const first = sum()
    expect(await journalled(blocks)).toBe(true)
    expect(disk).toEqual(right)
    block.setUint32(0x3fc, first, true)
    expect(await journalled(blocks)).toBe(true)
    expect(disk).toEqual(right)
  }
  // Damaged elsewhere, with the way said or not: it stays byte for byte, for Linux to refuse.
  for (const way of [0x0c, 0x2c]) {
    block.setUint32(0x100, way, true)
    block.setUint32(0x3fc, sum(), true)
    disk[1024 + 0x68]! ^= 1
    const damaged = disk.slice()
    expect(await journalled(blocks)).toBe(false)
    expect(disk).toEqual(damaged)
    disk[1024 + 0x68]! ^= 1
  }
  block.setUint16(0x38, 0, true)
  writes = 0
  expect([await journalled(blocks), writes]).toEqual([false, 0])
})
