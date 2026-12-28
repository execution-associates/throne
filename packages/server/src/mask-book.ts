// What is hidden from models, wherever a request to one leaves through throne: the tap (tap.ts)
// for Claude Code on its own login, and the model gateway (llm/gateway.ts) for every model that it
// serves. Both hold one of these. throne fills it (network-secrets.ts) with each secret's value and
// the sessions that unmasked one; a request goes on only after it has been through `mask`.
//
// Each lives in a process of its own, so that a throne restart cuts no reply off. What it last
// knew stays in its memory while throne is down. For its own restart throne keeps a sealed copy
// beside its other sealed secrets (alerts.ts `Sealer`), read when it knows nothing yet. Without
// either it does not know what a request may not hold, and says so: `ready` is false, and the
// request is refused, never sent as it is.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { brotliDecompressSync, inflateSync } from "node:zlib"
import { Sealer } from "./alerts.ts"
import { stateDir } from "./store.ts"

export interface Mask {
  readonly name: string
  readonly value: string
}
/** By session: Claude Code's session id, or `terminal:<address>` for one that sends none (omp). */
export type Unmasked = Readonly<Record<string, ReadonlyArray<string>>>

/** How a program that names no session says which terminal it runs in, and what that is kept under. */
export const terminalHeader = "x-throne-terminal"
export const maskedTerminal = (address: string) => `terminal:${address}`

/** What a value is put in place of, in what a session sends its model. */
export const maskOf = (name: string) => `⟨secret ${name}⟩`

/** `text` with every value of `masks` replaced, but those named in `keep`. */
export function maskText(
  text: string,
  masks: ReadonlyArray<Mask>,
  keep: ReadonlySet<string> = new Set(),
): string {
  let out = text
  // The longest first, so a value inside another is not cut out of it first.
  for (const mask of [...masks].sort((a, b) => b.value.length - a.value.length)) {
    if (keep.has(mask.name) || mask.value === "") continue
    // As typed, as JSON writes it in a string, and as JSON holds JSON that does.
    const once = JSON.stringify(mask.value).slice(1, -1)
    const twice = JSON.stringify(once).slice(1, -1)
    for (const form of new Set([twice, once, mask.value]))
      if (out.includes(form)) out = out.split(form).join(maskOf(mask.name))
  }
  return out
}

/** Where throne keeps the sealed copy, and what opens it. */
export const maskFile = () => join(stateDir(), "masks.sealed")
export const maskSealer = () => new Sealer(join(stateDir(), "alert-secrets.key"))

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

/** A request's body as text whatever it was packed with; undefined when it is packed some other way. */
export function unpacked(body: ArrayBuffer, encoding: string | null): Uint8Array | undefined {
  const bytes = new Uint8Array(body)
  try {
    switch ((encoding ?? "identity").trim().toLowerCase()) {
      case "":
      case "identity":
        return bytes
      case "gzip":
      case "x-gzip":
        return Bun.gunzipSync(bytes)
      case "zstd":
        return Bun.zstdDecompressSync(bytes)
      case "br":
        return brotliDecompressSync(bytes)
      case "deflate":
        return inflateSync(bytes)
      default:
        return undefined
    }
  } catch {
    return undefined
  }
}
