// A page an agent opened, made whole: one document with its own files inside it, for
// throne inside Claude. Claude's sandbox loads nothing from throne, but it runs a frame
// written in place (`srcdoc`). That frame has no origin (PageView.ts's sandbox), so its
// script reaches neither the panel around it nor the ticket the panel holds, and Claude
// takes messages from the panel's own window alone. It inherits the sandbox's rules: it
// can load, send and open nothing.

/** Where a script or style comes from the internet the page cannot be itself here. */
const elsewhere =
  /<script\b[^>]*\ssrc\s*=\s*["']?https?:|<link\b(?=[^>]*stylesheet)[^>]*\shref\s*=\s*["']?https?:(?!\/\/fonts\.googleapis\.com)|\b(?:from|import)\s*\(?\s*["']https?:/i
export const needsInternet = (html: string): boolean => elsewhere.test(html)

/** Past this the page's own files stay out of it. */
const limit = 20 * 1024 * 1024

const dataUrl = (blob: Blob) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.addEventListener("load", () => resolve(String(reader.result)))
    reader.addEventListener("error", () => reject(new Error("unreadable")))
    reader.readAsDataURL(blob)
  })

/** Said ahead of the page's own script: this frame is throne's, and a link leads nowhere. */
const opening = `window.__throneShell=1;
addEventListener("click",(event)=>{const link=event.target.closest?.("a[href]");if(link&&!link.getAttribute("href").startsWith("#"))event.preventDefault()});
`

/**
 * `html`, served at `src`, with the files beside it that it names put in place.
 * `get` answers one of throne's addresses.
 */
export const whole = async (
  html: string,
  src: string,
  get: (path: string) => Promise<Response> = (path) => fetch(path),
): Promise<string> => {
  const base = new URL(src, "https://throne")
  const folder = base.pathname.slice(0, base.pathname.lastIndexOf("/") + 1)
  let taken = 0
  const file = async (name: string, from = base): Promise<Blob | undefined> => {
    if (/^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i.test(name)) return undefined
    const url = new URL(name, from)
    // Only what is beside the page: never another of throne's addresses.
    if (url.origin !== base.origin || !url.pathname.startsWith(folder)) return undefined
    const answer = await get(url.pathname + url.search).catch(() => undefined)
    if (!answer?.ok) return undefined
    const blob = await answer.blob()
    taken += blob.size
    return taken > limit ? undefined : blob
  }
  const styled = async (css: string, from: URL): Promise<string> => {
    let text = css
    for (const [whole, , name] of css.matchAll(/url\((["']?)([^"')]+)\1\)/g)) {
      const found = await file(name!, from)
      if (found) text = text.replaceAll(whole, `url("${await dataUrl(found)}")`)
    }
    return text
  }

  const page = new DOMParser().parseFromString(html, "text/html")
  await Promise.all(
    [...page.querySelectorAll("[src], link[rel~=stylesheet][href], [poster]")].map(async (node) => {
      const attribute = node.hasAttribute("src")
        ? "src"
        : node.hasAttribute("poster")
          ? "poster"
          : "href"
      const name = node.getAttribute(attribute)!
      const found = await file(name)
      if (!found) return
      if (attribute === "href") {
        const style = page.createElement("style")
        style.textContent = await styled(await found.text(), new URL(name, base))
        node.replaceWith(style)
      } else node.setAttribute(attribute, await dataUrl(found))
    }),
  )
  for (const style of page.querySelectorAll("style"))
    if (style.textContent?.includes("url("))
      style.textContent = await styled(style.textContent, base)
  const first = page.createElement("script")
  first.textContent = opening
  page.head.prepend(first)
  return `${page.doctype ? "<!doctype html>" : ""}${page.documentElement.outerHTML}`
}
