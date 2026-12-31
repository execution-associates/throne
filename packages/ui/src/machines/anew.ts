import { hostedRoute } from "../linked/address.ts"

/** How long what still writes has, such as the shell's disk (linux/shell.ts). */
const restMs = 1000
let begun = false

/**
 * The browser has become another person's: nothing of the one before stays on this page or in what the
 * tab keeps, at once, and it is loaded anew for whoever is signed in now. Where it was is theirs too: the
 * same path on another machine is another thing.
 */
export function startAnew(): void {
  if (begun) return
  begun = true
  document.title = "Throne"
  document.body.replaceChildren()
  // What an app that is still going draws, it draws nowhere.
  const empty = new MutationObserver(() => document.body.replaceChildren())
  empty.observe(document.body, { childList: true })
  try {
    sessionStorage.clear()
  } catch {
    // It keeps nothing.
  }
  const path = location.pathname
  history.replaceState(null, "", hostedRoute(path)?.slug ? "/open/" : path)
  setTimeout(() => location.reload(), restMs)
}
