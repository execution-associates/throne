// What is hidden from models, wherever a request to one leaves through throne: the tap (tap.ts)
// for Claude Code on its own login, and the model gateway (llm/gateway.ts) for every model that it
// serves. Both hold one of these. throne fills it (network-secrets.ts) with each secret's value and
// the sessions that unmasked one; a request goes on only after it has been through `mask`.
//
// Each lives in a process of its own, so that a throne restart cuts no reply off. What it last
// knew stays in its memory while throne is down. For its own restart throne keeps a sealed copy
// beside its other sealed secrets (`Sealer`), read when it knows nothing yet. Without
// either it does not know what a request may not hold, and says so: `ready` is false, and the
// request is refused, never sent as it is.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { brotliDecompressSync, gunzipSync, inflateSync, zstdDecompressSync } from "node:zlib"
import { type Mask, maskText, type Unmasked } from "./mask.ts"
import type { Sealer } from "./sealer.ts"
import { fileSealer } from "./sealer-file.ts"
import { stateDir } from "./store.ts"

/** Where throne keeps the sealed copy, and what opens it. */
export const maskFile = () => join(stateDir(), "masks.sealed")
export const maskSealer = () => fileSealer(join(stateDir(), "alert-secrets.key"))

export const sealMasks = (
  file: string,
  sealer: Sealer,
  masks: ReadonlyArray<Mask>,
  unmasked: Unmasked,
): void => {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
  writeFileSync(`${file}.new`, sealer.seal(JSON.stringify({ masks, unmasked })), { mode: 0o600 })
  renameSync(`${file}.new`, file)
}

/** The sealed copy, or undefined when there is none that this machine's key opens. */
export const openMasks = (
  file: string,
  sealer: Sealer,
): { readonly masks: ReadonlyArray<Mask>; readonly unmasked: Unmasked } | undefined => {
  try {
    const { masks, unmasked } = JSON.parse(sealer.open(readFileSync(file, "utf8"))) as {
      masks?: unknown
      unmasked?: unknown
    }
    const good = (one: unknown): one is Mask =>
      typeof (one as Mask | null)?.name === "string" && typeof (one as Mask).value === "string"
    return Array.isArray(masks) && masks.every(good)
      ? { masks, unmasked: (unmasked ?? {}) as Unmasked }
      : undefined
  } catch {
    return undefined
  }
}

export class MaskBook {
  private masks: ReadonlyArray<Mask> | undefined
  private unmasked: ReadonlyMap<string, ReadonlySet<string>> = new Map()
  private told: () => void = () => {}
  private readonly filled = new Promise<void>((resolve) => {
    this.told = resolve
  })
  private readonly startedMs = Date.now()

  constructor(
    private readonly kept?: { readonly file: string; readonly sealer: Sealer },
    /** After its start, how long a request may wait for throne to fill it. */
    private readonly waitMs = 0,
  ) {}

  set(masks: ReadonlyArray<Mask>, unmasked: Unmasked): void {
    this.masks = masks
    this.unmasked = new Map(
      Object.entries(unmasked).map(([session, names]) => [session, new Set(names)]),
    )
    this.told()
  }

  /** Whether it knows what to hide; waits for it just after a start. Asked again each time. */
  async ready(): Promise<boolean> {
    if (this.masks) return true
    this.open()
    const left = this.startedMs + this.waitMs - Date.now()
    if (!this.masks && left > 0) await Promise.race([this.filled, Bun.sleep(left)])
    return this.masks !== undefined
  }

  private open(): void {
    // None: throne fills it.
    const sealed = this.kept && openMasks(this.kept.file, this.kept.sealer)
    if (sealed) this.set(sealed.masks, sealed.unmasked)
  }

  /** `text` as the session may send it to a model. Only after `ready`. */
  mask(text: string, session: string | null): string {
    if (!this.masks) throw new Error("what to mask is not known")
    return maskText(text, this.masks, this.unmasked.get(session ?? ""))
  }
}

/** What a caller is told when a request is refused for want of the masks. */
export const unknownMasks =
  "Throne does not know yet which secrets to hide, so it did not send this. It goes on once Throne runs: on this machine, sudo systemctl restart throne. This is tried again by itself."

/**
 * The most a request's body may be, unpacked: a long conversation with pictures is tens of MB.
 * A small one that unpacks to more is refused before it fills the memory.
 */
export const unpackedLimit = 128 * 1024 * 1024

/**
 * Whether zstd's frames fill `bytes` exactly, each to its last block (RFC 8878): the decoder says
 * nothing of a frame cut short, and answers what it had of it.
 */
function zstdWhole(bytes: Uint8Array): boolean {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let at = 0
  while (at + 8 <= bytes.length) {
    const magic = view.getUint32(at, true)
    // A frame to be skipped: its length, then that much.
    if (magic >>> 4 === 0x184d2a5) {
      at += 8 + view.getUint32(at + 4, true)
      continue
    }
    if (magic !== 0xfd2fb528) return false
    const flags = bytes[at + 4]!
    const single = (flags >> 5) & 1
    const dictionary = [0, 1, 2, 4][flags & 3]!
    const size = [single, 2, 4, 8][flags >> 6]!
    at += 5 + (1 - single) + dictionary + size
    // Blocks, until the one marked last.
    for (let last = 0; !last;) {
      if (at + 3 > bytes.length) return false
      const head = bytes[at]! | (bytes[at + 1]! << 8) | (bytes[at + 2]! << 16)
      last = head & 1
      // A run of one byte is that byte alone.
      at += 3 + (((head >> 1) & 3) === 1 ? 1 : head >> 3)
    }
    if ((flags >> 2) & 1) at += 4
  }
  return at === bytes.length && at > 0
}

/** What `unpack` makes of all of `bytes`, or undefined when some of them were left over. */
function whole(
  unpack: (bytes: Uint8Array, options: { maxOutputLength: number; info: true }) => unknown,
  bytes: Uint8Array,
  limit: number,
): Uint8Array | undefined {
  const { buffer, engine } = unpack(bytes, { maxOutputLength: limit, info: true }) as {
    buffer: Uint8Array
    engine: { bytesWritten: number }
  }
  return engine.bytesWritten === bytes.length ? buffer : undefined
}

/**
 * A request's body as text whatever it was packed with; undefined when it is packed some other way,
 * does not unpack to its last byte, or is more than the limit unpacked.
 */
export function unpacked(
  body: ArrayBuffer,
  encoding: string | null,
  limit: number = unpackedLimit,
): Uint8Array | undefined {
  const bytes = new Uint8Array(body)
  try {
    switch ((encoding ?? "identity").trim().toLowerCase()) {
      case "":
      case "identity":
        return bytes.length > limit ? undefined : bytes
      case "gzip":
      case "x-gzip":
        return whole(gunzipSync, bytes, limit)
      case "zstd":
        return zstdWhole(bytes) ? whole(zstdDecompressSync, bytes, limit) : undefined
      case "br":
        return whole(brotliDecompressSync, bytes, limit)
      case "deflate":
        return whole(inflateSync, bytes, limit)
      default:
        return undefined
    }
  } catch {
    return undefined
  }
}
