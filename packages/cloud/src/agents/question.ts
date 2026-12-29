// What the person is asked before an agent does something: all that their yes would allow, as plain
// text, or nothing at all. What cannot be shown whole is not asked: the agent is told to make it
// smaller. What it says came from a model that may have read anything, so nothing in it may hide,
// turn other text round or pass for something else.

/** The most that throne shows whole, on the page and in the Inbox (dialogs.ts, agent-asks.ts). */
const mostLines = 390
const mostChars = 7000

/** Characters that show nothing, or change how others show, by their numbers. */
const unseen =
  // oxlint-disable-next-line no-control-regex, no-misleading-character-class
  /[\u0000-\u0008\u000b-\u001f\u007f-\u00a0\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180b-\u180f\u2000-\u200f\u2028-\u202f\u205f-\u206f\u3000\u3164\ufe00-\ufe0e\ufeff\uffa0\ufff0-\ufffb\u{1bca0}-\u{1bca3}\u{1d173}-\u{1d17a}\u{e0000}-\u{e0fff}]|\p{Cs}/gu
export const visible = (text: string): string =>
  text
    .replaceAll("\r\n", "\n")
    .replace(
      unseen,
      (one) => `⟨U+${one.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}⟩`,
    )

/** The question, or undefined where it is too long to be shown whole. */
export function question(name: string, input: Record<string, unknown>, once?: true) {
  const given = Object.entries(input).map(([key, value]) => {
    const text = visible(typeof value === "string" ? value : JSON.stringify(value, null, 2))
    const called = visible(key).replaceAll(/[\n\t]/g, "⟨a new line⟩")
    // Each line of a long one stands in from the edge, so none can pass for a field of its own.
    return text.includes("\n")
      ? { called, text: `${called}:\n${text.replace(/^/gm, "    ")}` }
      : { called, text: `${called}: ${text}` }
  })
  // The short ones first: what decides is often a word below a page of text.
  given.sort((a, b) => a.text.length - b.text.length)
  const site = typeof input.url === "string" ? URL.parse(input.url)?.host : undefined
  const body = [
    ...(/page/.test(name) && once
      ? ["A page can send out what is in it and what is typed into it, to anyone."]
      : []),
    ...(site ? [`site: ${visible(site)}`] : []),
    ...given.map((one) => one.text),
  ].join("\n")
  if (body.length > mostChars || body.split("\n").length > mostLines) return undefined
  return {
    title: `The agent wants to use ${name}`,
    body: body || "(it is given nothing)",
    question: "Do you want to proceed?",
    ...(once ? { once } : {}),
  }
}
/** What the agent is told instead of the person being asked. */
export const tooLong = `The person has to see all of this before they allow it, and it is too long to show: ${mostChars} characters and ${mostLines} lines at most, with everything it is given. It was not done, and they were not asked. Do it in smaller parts.`
