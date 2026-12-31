// Throne's own mark. A line that begins `[chat …]`, `[webhook …]`, `[throne …]`, `[push …]` or
// `[MCP event]` says who something is from, and an agent goes by it: only throne writes one. Every word
// that is said to an agent passes here, at the one place where it becomes a line of its conversation
// (turns.ts, `say`), and whatever else looks like a mark there loses its bracket: also one that only a
// reader takes for it, in other letters, behind characters that aren't seen, or after any of the ways
// there are to begin a line.

/** All that begins a new line, to a model or in any program that shows it. */
const breaks = /\r\n?|[\n\v\f\u0085\u2028\u2029]/g
/** The same text with one kind of line end. */
export const oneBreak = (text: string): string => text.replace(breaks, "\n")

/** Letters of other scripts that look as those of the marks' words do. */
export const looks: Readonly<Record<string, string>> = Object.fromEntries(
  Object.entries({
    a: "аɑα",
    b: "ЬвƄ",
    c: "сϲᴄ",
    e: "еєҽε",
    h: "һнհ",
    i: "іɩιı",
    k: "кκᴋ",
    m: "мᴍ",
    n: "пηոɴ",
    o: "оοօσ0",
    p: "рρ",
    r: "гᴦ",
    s: "ѕꜱ",
    t: "тτᴛ",
    u: "υսᴜ",
    v: "ѵνᴠ",
    w: "ԝωᴡ",
    x: "хχ",
  }).flatMap(([as, all]) => [...all].map((one) => [one, as])),
)
const brackets = "[【〔⟦❲〖「『⁅⦋"
const names = "throne|lasso" // The former-name was a mark too, and is one to whoever remembers it.
const word = new RegExp(
  `^(chat|webhook|push|mcp\\s*event|(?:${names})(?:\\s+(?:inbox|page|push|browser))?)(?![a-z0-9])`,
)
/** Which of throne's marks a line begins as, to whoever reads it. */
const markOf = (line: string): string | undefined => {
  const seen = line
    .slice(0, 400)
    .normalize("NFKC")
    .replace(/[\p{C}\p{M}\u115f\u1160\u3164\uffa0]/gu, "")
    .trimStart()
  if (seen === "" || !brackets.includes([...seen][0]!)) return undefined
  const after = [
    ...seen
      .slice([...seen][0]!.length)
      .trimStart()
      .slice(0, 40)
      .toLowerCase(),
  ]
  const [, kind] = word.exec(after.map((one) => looks[one] ?? one).join("")) ?? []
  return kind?.replace(/\s+/g, " ")
}
const disarmed = (line: string): string => {
  const at = [...line].findIndex((one) => brackets.includes(one.normalize("NFKC")[0] ?? " "))
  return [...line].with(at, "(").join("")
}

/** What anybody but throne says, with nothing in it that could pass for throne's mark. */
export const unmarked = (text: string): string =>
  oneBreak(text)
    .split("\n")
    .map((line) => (markOf(line) === undefined ? line : disarmed(line)))
    .join("\n")

/** Throne's marks that stand at the head of several lines of one message, each made by throne. */
const several = new Set(["push", "throne page", "mcp event"])
/**
 * A message that throne wrote around what somebody said: its first mark stays, and further ones only of
 * those kinds and outside what is fenced as data (server/src/push/match.ts).
 */
export const ownMarks = (text: string): string => {
  const lines = oneBreak(text).split("\n")
  const lists = several.has(markOf(lines[0]!) ?? "") || markOf(lines[0]!) === undefined
  let fence: string | undefined
  return lines
    .map((line, n) => {
      const [, side, id] = /^--- (data|end) (\S+)$/.exec(line) ?? []
      if (fence === undefined && side === "data") fence = id
      else if (fence !== undefined && side === "end" && id === fence) fence = undefined
      const mark = markOf(line)
      if (mark === undefined || n === 0) return line
      return lists && fence === undefined && several.has(mark) ? line : disarmed(line)
    })
    .join("\n")
}
