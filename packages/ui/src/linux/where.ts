// Which browser this is, as its person would say it, and by which name throne knows it for good.

/** "Safari on iPhone", from what a browser says of itself; near enough to be told from their others. */
export function labelOf(agent: string, touches = 0): string {
  const device = /iPhone/.test(agent)
    ? "iPhone"
    : /iPad/.test(agent) || (/Macintosh/.test(agent) && touches > 1)
      ? "iPad"
      : /Android/.test(agent)
        ? "Android"
        : /Macintosh/.test(agent)
          ? "Mac"
          : /Windows/.test(agent)
            ? "Windows"
            : /CrOS/.test(agent)
              ? "Chromebook"
              : /Linux/.test(agent)
                ? "Linux"
                : ""
  const browser = /Edg(e|A|iOS)?\//.test(agent)
    ? "Edge"
    : /(Firefox|FxiOS)\//.test(agent)
      ? "Firefox"
      : /OPR\//.test(agent)
        ? "Opera"
        : /(Chrome|HeadlessChrome|CriOS)\//.test(agent)
          ? "Chrome"
          : /Safari\//.test(agent)
            ? "Safari"
            : "A browser"
  return device === "" ? browser : `${browser} on ${device}`
}

/** Whether Linux could run here: a browser of before 2026 hasn't what it needs (`cannot`, boot.ts). */
export const couldRun = (): boolean =>
  "Suspending" in WebAssembly && typeof navigator.storage?.getDirectory === "function"

/** Those of a browser that keeps nothing: the same for as long as the page is open. */
const unkept = new Map<string, string>()
/** Kept in this browser under this name, or made: for as long as it keeps anything. */
export function idOf(name: string): string {
  try {
    const kept = localStorage.getItem(name)
    if (kept) return kept
    const made = crypto.randomUUID()
    localStorage.setItem(name, made)
    return made
  } catch {
    const made = unkept.get(name) ?? crypto.randomUUID()
    unkept.set(name, made)
    return made
  }
}
