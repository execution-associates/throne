// What a server that may be anybody's gives: counted before it is put together, taken apart or kept, and
// with the key that it was asked with out of it from then on.
import { inTime } from "./time.ts"

/** It gave more than anybody would. */
export class TooMuch extends Error {
  constructor() {
    super("its answer was too big")
  }
}

/**
 * Whether it is a key at all, that has to be hidden wherever it stands. A server that asks for none is
 * given a word like "localhost", which others say as well.
 */
export const isKey = (key: string): boolean =>
  key.length >= 20 || (key.length >= 12 && /\d/.test(key) && /[a-z]/i.test(key))

/** The most of what takes room of its own once a text is taken apart: `[{},{},…` is twenty times its size. */
const mostParts = 300_000

/** Every text in it, however deep, by `clean`: the values, and what they go by. */
export const deeply = (value: unknown, clean: (text: string) => string): unknown =>
  typeof value === "string"
    ? clean(value)
    : Array.isArray(value)
      ? value.map((one) => deeply(one, clean))
      : typeof value === "object" && value !== null
        ? Object.fromEntries(
            Object.entries(value).map(([name, one]) => [clean(name), deeply(one, clean)]),
          )
        : value

/** How many characters are in its texts. */
export const charsIn = (value: unknown): number =>
  typeof value === "string"
    ? value.length
    : typeof value === "object" && value !== null
      ? Object.entries(value).reduce((sum, [name, one]) => sum + name.length + charsIn(one), 0)
      : 1

/**
 * What it is as JSON, with every text in it cleaned: only now, as JSON can write a letter in more ways
 * than one. Undefined where it is none.
 */
export function parsedOf(text: string, clean: (text: string) => string): unknown {
  if (text.length > mostParts) {
    let parts = 0
    for (let at = 0; at < text.length; at++) {
      const one = text.charCodeAt(at)
      if ((one === 44 || one === 91 || one === 123) && ++parts > mostParts) throw new TooMuch()
    }
  }
  try {
    return deeply(JSON.parse(text), clean)
  } catch {
    // Neither is one that is deeper than can be walked.
    return undefined
  }
}

/** The text of a body that is no longer than `most` bytes. */
export async function textOf(
  body: ReadableStream<Uint8Array> | null,
  most: number,
  ms: number,
  stop?: AbortSignal,
): Promise<string> {
  if (!body) return ""
  const from = body.getReader()
  const text = new TextDecoder()
  const pieces: string[] = []
  let size = 0
  const all = async () => {
    for (;;) {
      const { done, value } = await from.read()
      if (done) return [...pieces, text.decode()].join("")
      size += value.byteLength
      if (size > most) throw new TooMuch()
      pieces.push(text.decode(value, { stream: true }))
    }
  }
  try {
    return await inTime(all(), ms, stop)
  } finally {
    void from.cancel().catch(() => undefined)
  }
}
