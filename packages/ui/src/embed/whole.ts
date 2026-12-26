// A page an agent opened, made whole: one document with its own files inside it, for
// throne inside Claude. Claude's sandbox loads nothing from throne, but it runs a frame
// written in place (`srcdoc`). That frame has no origin (PageView.ts's sandbox), so its
// script reaches neither the panel around it nor the ticket the panel holds, and Claude
// takes messages from the panel's own window alone. It inherits the sandbox's rules: it
// fetches, frames and opens nothing.

/** Past this the page's own files stay out of it. */
const limit = 20 * 1024 * 1024

const dataUrl = (blob: Blob) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.addEventListener("load", () => resolve(String(reader.result)))
    reader.addEventListener("error", () => reject(new Error("unreadable")))
    reader.readAsDataURL(blob)
  })

/**
 * Said ahead of the page's own script: this frame is throne's, and where a link leads.
 * One within the page is followed by hand, since the browser reads its address as the
 * panel's, whose load is refused and leaves nothing of the page.
 */
const opening = `window.__throneShell=1;
addEventListener("click",(event)=>{
  const to=event.target.closest?.("a[href]")?.getAttribute("href").trim();
  if(event.defaultPrevented||to===undefined||/^javascript:/i.test(to))return;
  event.preventDefault();
  if(to.startsWith("#"))location.hash=to;
});
`

const remote = /^\s*(?:https?:)?\/\//i
const googleFonts = /^\s*https:\/\/fonts\.googleapis\.com\//i
/** What a script loads while it runs: another module, or a file beside the page. */
const loadsMore =
  /\b(?:from|import)\s*\(?\s*["'](?:https?:|\.{0,2}\/)|\bfetch\(\s*["'`](?!data:|blob:|https?:|\/\/)/

/** Whether the page has parts that only a load would bring, which the sandbox refuses. */
const needsMore = (page: Document): boolean =>
  [...page.querySelectorAll("script")].some(
    (one) =>
      remote.test(one.getAttribute("src") ?? "") ||
      (one.type === "importmap" ? one.textContent !== "" : loadsMore.test(one.textContent ?? "")),
  ) ||
  [...page.querySelectorAll("link[rel~=stylesheet]:not([rel~=alternate])")].some((one) => {
    const href = one.getAttribute("href") ?? ""
    return remote.test(href) && !googleFonts.test(href)
  })

/**
 * `html`, served at `src`, with the files beside it that it names put in place; or
 * undefined for a page that cannot be itself without loading more.
 * `get` answers one of throne's addresses.
 */
export const whole = async (
  html: string,
  src: string,
  get: (path: string) => Promise<Response> = (path) => fetch(path),
): Promise<string | undefined> => {
  const base = new URL(src, "https://throne")
  const folder = base.pathname.slice(0, base.pathname.lastIndexOf("/") + 1)
  let taken = 0
  let more = false
  const file = async (name: string, from = base): Promise<Blob | undefined> => {
    if (/^\s*(?:[a-z][a-z0-9+.-]*:|\/\/|#|$)/i.test(name)) return undefined
    const url = new URL(name, from)
    // Only what is beside the page: never another of throne's addresses.
    if (url.origin !== base.origin || !url.pathname.startsWith(folder)) return undefined
    const answer = await get(url.pathname + url.search).catch(() => undefined)
    if (!answer?.ok) return undefined
    const blob = await answer.blob()
    taken += blob.size
    return taken > limit ? undefined : blob
  }
  const placed = async (name: string, from = base) => {
    const found = await file(name, from)
    return found && dataUrl(found)
  }
  const styled = async (css: string, from = base, depth = 0): Promise<string> => {
    let text = css
    // An @import first: its own files are named from where it is.
    for (const [all, , name, media] of css.matchAll(
      /@import\s+(?:url\()?\s*(["']?)([^"')\s;]+)\1\s*\)?([^;]*);/g,
    )) {
      const found = depth < 4 ? await file(name!, from) : undefined
      if (!found) continue
      const inside = await styled(await found.text(), new URL(name!, from), depth + 1)
      text = text.replace(all, () => (media!.trim() ? `@media ${media}{${inside}}` : inside))
    }
    for (const [all, , name] of css.matchAll(/url\(\s*(["']?)([^"')]+)\1\s*\)/g)) {
      const data = await placed(name!, from)
      if (data) text = text.replaceAll(all, () => `url("${data}")`)
    }
    return text
  }

  const page = new DOMParser().parseFromString(html, "text/html")
  if (needsMore(page)) return undefined
  // Read with scripts off, what is meant for a browser without them would be shown.
  for (const one of page.querySelectorAll("noscript")) one.remove()

  const sheets = [...page.querySelectorAll("link[rel~=stylesheet][href]")].map(async (node) => {
    const name = node.getAttribute("href")!
    const found = await file(name)
    if (!found) return
    const style = page.createElement("style")
    for (const { name: key, value } of node.attributes)
      if (!["href", "rel", "disabled"].includes(key)) style.setAttribute(key, value)
    if (node.hasAttribute("disabled") || node.matches("[rel~=alternate]"))
      style.setAttribute("media", "not all")
    style.textContent = await styled(await found.text(), new URL(name, base))
    node.replaceWith(style)
  })
  const styles = [...page.querySelectorAll("style")].map(async (node) => {
    node.textContent = await styled(node.textContent ?? "")
  })
  const inline = [...page.querySelectorAll("[style*='url(']")].map(async (node) =>
    node.setAttribute("style", await styled(node.getAttribute("style")!)),
  )
  const named = ["src", "poster", "href", "xlink:href"].flatMap((key) =>
    [...page.querySelectorAll(key.endsWith("href") ? "image" : `[${key}]`)].map(async (node) => {
      const name = node.getAttribute(key)
      const script = node.localName === "script"
      const found = name === null ? undefined : await file(name)
      if (!found) return
      if (script && loadsMore.test(await found.text())) more = true
      node.setAttribute(key, await dataUrl(found))
    }),
  )
  const sets = [...page.querySelectorAll("[srcset]")].map(async (node) => {
    const parts = node.getAttribute("srcset")!.split(/,\s+/)
    const inside = parts.map(async (part) => {
      const [name = "", ...size] = part.trim().split(/\s+/)
      return [(await placed(name)) ?? name, ...size].join(" ")
    })
    node.setAttribute("srcset", (await Promise.all(inside)).join(", "))
  })
  await Promise.all([...sheets, ...styles, ...inline, ...named, ...sets])
  if (more) return undefined
  const first = page.createElement("script")
  first.textContent = opening
  page.head.prepend(first)
  return `${page.doctype ? "<!doctype html>" : ""}${page.documentElement.outerHTML}`
}
