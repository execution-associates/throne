// Text as it is kept: a row holds 2 MB of it, counted as it is written, in JSON and in UTF-8.
const utf8 = new TextEncoder()
export const bytesOf = (text: string): number => utf8.encode(text).byteLength
/** What a text comes to in a record, its quotes and escapes with it. */
export const keptBytes = (text: string): number => bytesOf(JSON.stringify(text))

/** The first `chars` of a text, and never half of a character. */
export const firstOf = (text: string, chars: number): string => {
  const last = text.charCodeAt(chars - 1)
  return text.slice(0, last >= 0xd800 && last < 0xdc00 ? chars - 1 : chars)
}

/** A text that comes to `most` bytes at most, and says where it was cut. */
export function fit(text: string, most: number): string {
  // A character comes to six bytes at most: what is this short needs no counting.
  if (text.length * 6 + 2 <= most || keptBytes(text) <= most) return text
  const end = "\n\n(cut here: it is longer)"
  let from = 0
  let to = Math.min(text.length, most)
  while (from < to) {
    const middle = Math.ceil((from + to) / 2)
    if (keptBytes(firstOf(text, middle)) + end.length + 4 <= most) from = middle
    else to = middle - 1
  }
  return `${firstOf(text, from)}${end}`
}
