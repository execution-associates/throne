// How a secret's value is hidden in what a session sends its model, and by what names. Who knows the
// values, and where they are kept, is mask-book.ts.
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
