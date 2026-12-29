// What a machine says is that machine's: it can name no other. The page itself marks what belongs to
// a machine (`m_…!t7`, machineId.ts), and a request goes where a mark says. So a mark in anything that
// a machine sent, however it is written, is undone before the page sees it (machines/guarded.ts).

const mark = /([mc]_[\w-]{8,64})!/g
const marked = (text: string) => text.search(mark) >= 0

/** Another way of writing what is in it: a link's, a script's or a page's. */
const written =
  /\\\\|%[0-9a-f]{2}|\\u00[0-9a-f]{2}|\\u\{0*[0-9a-f]{2}\}|\\x[0-9a-f]{2}|&#0*\d+;?|&#x0*[0-9a-f]+;?|&(?:excl|lowbar|UnderBar|hyphen|dash);/gi
const names: Readonly<Record<string, string>> = { excl: "!", lowbar: "_", underbar: "_" }
const readOnce = (text: string) =>
  text.replace(written, (one) => {
    if (one === "\\\\") return "\\"
    const name = /^&([a-z]+);$/i.exec(one)?.[1]
    if (name) return names[name.toLowerCase()] ?? "-"
    const [, hex] = /^(?:%|\\u00|\\u\{0*|\\x|&#x0*)([0-9a-f]+)/i.exec(one) ?? []
    const code = hex === undefined ? Number(/\d+/.exec(one)![0]) : Number.parseInt(hex, 16)
    // Only what a mark is made of: anything else stays as it is written.
    return code > 0x20 && code < 0x7f ? String.fromCharCode(code) : one
  })
/** As often as it can be written over: past that nobody means well. */
const deepest = 8

/** Whether a text names something of a machine, in any way of writing it. */
export const namesMachine = (text: string): boolean => {
  let now = text
  for (let n = 0; n < deepest; n++) {
    if (marked(now)) return true
    const next = readOnce(now)
    if (next === now) return false
    now = next
  }
  return true
}

/** The text with no mark in it. It reads as before, but for one that was hidden. */
export const unmarkedText = (text: string): string => {
  if (!/[!%\\&]/.test(text)) return text
  const plain = text.replace(mark, "$1 !")
  return namesMachine(plain) ? plain.replace(/[%\\&]/g, " ") : plain
}

/** The same of every text and every name in a value that was read from JSON. */
export const unmarked = (value: unknown): unknown => {
  if (typeof value === "string") return unmarkedText(value)
  if (Array.isArray(value)) return value.map(unmarked)
  if (value === null || typeof value !== "object") return value
  return Object.fromEntries(
    Object.entries(value).map(([name, one]) => [unmarkedText(name), unmarked(one)]),
  )
}

/** JSON as it was sent, or any other text. */
export const unmarkedJson = (text: string): string => {
  // Nearly everything: no mark, and nothing it could be hidden in.
  if (!/[!%&]|\\[ux\\]/.test(text)) return text
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    return unmarkedText(text)
  }
  return JSON.stringify(unmarked(value))
}
