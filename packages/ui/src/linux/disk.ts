// The disk of the Linux in the browser, sealed: what lies in the browser's files is what nobody can
// read who has not the key, and that comes from the person's own machine, to their open page alone
// (cloud/src/shell/link.ts). So whoever uses the browser after them has nothing of theirs.
//
// AES-256 in XTS, as disks are sealed elsewhere: each 512 bytes by themselves and where they lie, with
// nothing beside them that a page which goes without a word could leave half written. It hides what is
// there. It does not tell of somebody who changes it, and how much was written, and where, is seen.
import { ecb } from "@noble/ciphers/aes.js"

const sector = 512
/** Of a file of the disk, as unkernel uses it: read and written at once, in a worker. */
export interface DiskFile {
  read(into: Uint8Array, options: { at: number }): number
  write(from: Uint8Array, options: { at: number }): number
  getSize(): number
  truncate(size: number): void
  flush(): void
  close(): void
}
/** The folder that it keeps them in (unkernel's `OpfsDiskDir`). */
export interface DiskFolder {
  list(): Promise<string[]>
  open(name: string, create: boolean): Promise<DiskFile>
  remove(name: string): Promise<void>
  size(name: string): Promise<number>
}

const words = (bytes: Uint8Array) =>
  new Uint32Array(bytes.buffer, bytes.byteOffset, bytes.length / 4)
/** Seals and opens whole sectors, `at` bytes into the file that is number `file`. */
export function xts(key: Uint8Array) {
  if (key.length !== 64) throw new Error("the disk's key is not 64 bytes")
  const [data, place] = [key.slice(0, 32), key.slice(32)]
  // One that has sealed something seals nothing more, as is right for other ways than this.
  const block = (with_: Uint8Array) => ecb(with_, { disablePadding: true })
  /** What each 16 bytes are changed with before and after. */
  const masks = (file: number, at: number, length: number): Uint32Array => {
    const count = length / sector
    const where = new Uint32Array(count * 4)
    for (let n = 0; n < count; n++) {
      where[n * 4] = at / sector + n
      where[n * 4 + 1] = file
    }
    const first = words(block(place).encrypt(new Uint8Array(where.buffer)))
    const out = new Uint32Array(length / 4)
    for (let n = 0, to = 0; n < count; n++) {
      let a = first[n * 4]!
      let b = first[n * 4 + 1]!
      let c = first[n * 4 + 2]!
      let d = first[n * 4 + 3]!
      for (let k = 0; k < sector / 16; k++) {
        out[to++] = a
        out[to++] = b
        out[to++] = c
        out[to++] = d
        // Twice as much, in the field of 2^128 elements.
        const over = d >>> 31
        d = (d << 1) | (c >>> 31)
        c = (c << 1) | (b >>> 31)
        b = (b << 1) | (a >>> 31)
        a = (a << 1) ^ (over * 0x87)
      }
    }
    return out
  }
  return (bytes: Uint8Array, file: number, at: number, how: "encrypt" | "decrypt"): Uint8Array => {
    if (at % sector !== 0 || bytes.length % sector !== 0)
      throw new Error("the disk was asked for a part of a sector")
    if (bytes.length === 0) return bytes
    const mask = masks(file, at, bytes.length)
    // A copy, which begins where words do.
    const mixed = words(bytes.slice())
    for (let n = 0; n < mask.length; n++) mixed[n]! ^= mask[n]!
    const out = words(block(data)[how](new Uint8Array(mixed.buffer)))
    for (let n = 0; n < mask.length; n++) out[n]! ^= mask[n]!
    return new Uint8Array(out.buffer, out.byteOffset, bytes.length)
  }
}

/** The same folder, with all that is in its files sealed. */
export function sealed(folder: DiskFolder, key: Uint8Array): DiskFolder {
  const crypt = xts(key)
  return {
    ...folder,
    open: async (name, create) => {
      const file = await folder.open(name, create)
      const number = name === "meta" ? 0xffffffff : Number(name.replace(/^e/, ""))
      if (!Number.isInteger(number)) throw new Error(`the disk has no file ${name}`)
      return {
        read(into, { at }) {
          const got = file.read(into, { at })
          const whole = got - (got % sector)
          const read = into.subarray(0, whole)
          const plain = crypt(read, number, at, "decrypt")
          for (let n = 0; n < whole; n += sector) {
            // Never written: a file is nothing but noughts there, which no sealed sector is.
            const there = read.subarray(n, n + sector)
            if (there.some((one) => one !== 0)) there.set(plain.subarray(n, n + sector))
          }
          return whole
        },
        write: (from, { at }) => file.write(crypt(from, number, at, "encrypt"), { at }),
        getSize: () => file.getSize(),
        truncate: (size) => file.truncate(size),
        flush: () => file.flush(),
        close: () => file.close(),
      }
    },
  }
}

/** A disk as unkernel has it, by bytes and not by files. */
export interface Blocks {
  read(at: number, into: ReadonlyArray<Uint8Array>): void | Promise<unknown>
  write(at: number, from: ReadonlyArray<Uint8Array>): void | Promise<unknown>
  flush(): void | Promise<unknown>
}
const crc32c = (bytes: Uint8Array): number => {
  let sum = -1
  for (const one of bytes) {
    sum ^= one
    for (let bit = 0; bit < 8; bit++) sum = (sum >>> 1) ^ (0x82f63b78 & -(sum & 1))
  }
  return sum >>> 0
}
/** Of ext4's first block: where its name, what it can do, the way it is mounted and its sum are. */
const [magicAt, featuresAt, wayAt, sumAt] = [0x38, 0x64, 0x100, 0x3fc]
/** Two bits of the way say how data goes; 0x20 alone is with the journal. */
const [dataBits, withJournal] = [0x60, 0x20]
/**
 * Has Linux write what is in its files into the disk's journal along with their names (ext4,
 * `data=journal`). A page goes without a word, and as the file system is by itself, one that was just
 * saved could be there by its name with nothing in it, and what was in it before gone. It is mounted
 * before anything of ours runs, and can't be changed after, so it is said in the disk's own first
 * block, where the way it is to be mounted is kept. True where it is said.
 *
 * A computer that loses its power may have kept one half of that block and not the other: such a one
 * is known by its sum, and finished. One that is damaged otherwise stays as it is, for Linux to refuse.
 */
export async function journalled(disk: Blocks): Promise<boolean> {
  const block = new Uint8Array(1024)
  await disk.read(1024, [block])
  const of = new DataView(block.buffer)
  if (of.getUint16(magicAt, true) !== 0xef53) return false
  const summed = (of.getUint32(featuresAt, true) & 0x400) !== 0
  const way = of.getUint32(wayAt, true)
  const said = (way & dataBits) === withJournal
  /** The block's sum if data went this way. */
  const sum = (data: number) => {
    of.setUint32(wayAt, ((way & ~dataBits) | data) >>> 0, true)
    return crc32c(block.subarray(0, sumAt))
  }
  if (summed) {
    const kept = of.getUint32(sumAt, true)
    if (said && sum(withJournal) === kept) return true
    if (![0, 0x20, 0x40, 0x60].some((data) => sum(data) === kept)) return false
    of.setUint32(sumAt, sum(withJournal), true)
  } else if (said) return true
  of.setUint32(wayAt, ((way & ~dataBits) | withJournal) >>> 0, true)
  await disk.write(1024, [block])
  await disk.flush()
  return true
}

const slot = 4096
/** Whether these are one of the two headers that unkernel writes in turn, by its mark and checksum. */
function isHeader(bytes: Uint8Array): boolean {
  if (new TextDecoder("latin1").decode(bytes.subarray(0, 8)) !== "KWOPFSH1") return false
  const head = new DataView(bytes.buffer, bytes.byteOffset)
  const length = head.getUint32(8, true)
  if (length > bytes.length - 16) return false
  let sum = -1
  for (const one of bytes.subarray(16, 16 + length)) {
    sum ^= one
    for (let bit = 0; bit < 8; bit++) sum = (sum >>> 1) ^ (0xedb88320 & -(sum & 1))
  }
  return ~sum >>> 0 === head.getUint32(12, true)
}
/**
 * Whether what is in the folder is no disk that this key opens. unkernel takes such a one for one that
 * was never made, and makes a new one of it, with nothing left of what was there: so it is asked first.
 */
export async function isUnreadable(folder: DiskFolder): Promise<boolean> {
  const names = await folder.list()
  if (!names.includes("meta")) return names.some((one) => /^e\d+$/.test(one))
  const file = await folder.open("meta", false)
  try {
    const both = new Uint8Array(slot * 2)
    const got = file.read(both, { at: 0 })
    // Cut off as it was begun, before anything was written.
    if (got === 0) return names.some((one) => /^e\d+$/.test(one))
    return ![both.subarray(0, slot), both.subarray(slot)].some(isHeader)
  } finally {
    file.close()
  }
}

/** How long a worker that has ended may still hold the disk's files, on a busy computer. */
const letGoMs = 10_000
const inUse = (error: unknown) => (error as Error)?.name === "NoModificationAllowedError"
/** A folder of this browser's own for the site, by name; made when it isn't there. */
export async function folderOf(name: string): Promise<DiskFolder> {
  const root = await navigator.storage.getDirectory()
  const all = await root.getDirectoryHandle("throne-shell", { create: true })
  const here = await all.getDirectoryHandle(name, { create: true })
  /** One that another worker still has is waited for, by this name (unkernel's `DiskInUseError`). */
  const busy = (error: unknown): never => {
    if (inUse(error))
      throw Object.assign(new Error("the disk is open elsewhere"), { name: "DiskInUseError" })
    throw error
  }
  return {
    async list() {
      const names: string[] = []
      for await (const one of (here as unknown as { keys(): AsyncIterable<string> }).keys())
        names.push(one)
      return names
    },
    async open(file, create) {
      const handle = (await here.getFileHandle(file, { create })) as unknown as {
        createSyncAccessHandle(): Promise<DiskFile>
      }
      // The worker of the page before may have it a moment longer than that page had its lock.
      for (const over = Date.now() + letGoMs; ; await new Promise((done) => setTimeout(done, 100)))
        try {
          return await handle.createSyncAccessHandle()
        } catch (error) {
          if (!inUse(error) || Date.now() > over) return busy(error)
        }
    },
    remove: (file) =>
      here
        .removeEntry(file)
        .catch(
          (error: unknown) => void ((error as Error)?.name === "NotFoundError" || busy(error)),
        ),
    size: async (file) => (await (await here.getFileHandle(file)).getFile()).size,
  }
}
