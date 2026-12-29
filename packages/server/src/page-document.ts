import bridge from "./page-bridge.js" with { type: "text" }
export { bridge }
import type { PageEventsConfig } from "./page-event-types.ts"
export const pageHeaders = {
  "Content-Type": "text/html; charset=utf-8",
  "X-Content-Type-Options": "nosniff",
  "Content-Security-Policy":
    "sandbox allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads; frame-ancestors 'self'",
  "Referrer-Policy": "no-referrer",
  "Cache-Control": "no-cache, no-transform",
}
const inline = (data: unknown) => JSON.stringify(data).replaceAll("<", "\\u003c")
export function inject(
  bytes: Uint8Array,
  events: PageEventsConfig | undefined,
  entries: { entries: Array<[string, unknown, number]>; omitted: Array<[string, number, number]> },
  secret?: string,
) {
  const rules = inline(events?.forward ?? [])
  const snapshot = inline(entries)
  const script = `<script>window.__throneStorage=${snapshot};\nwindow.__throneBridge=${inline(secret ?? null)};\n${bridge}\nwindow.throne.forward(${rules})</script>`
  const html = new TextDecoder().decode(bytes)
  // Keep the doctype first so the browser stays in standards mode.
  const start =
    /^(?:\s+|<!--[\s\S]*?-->|<\?[\s\S]*?\?>)*(?:<!doctype[^>]*>)?(?:\s*<html\b[^>]*>)?(?:\s*<head\b[^>]*>)?/i.exec(
      html,
    )![0]
  return start + script + html.slice(start.length)
}
/** What no browser opens as a page, whatever is in it. */
const inert =
  /\.(?:css|[cm]?js|json|map|csv|tsv|txt|md|wasm|a?png|jpe?g|gif|webp|avif|ico|bmp|woff2?|ttf|otf|eot|mp3|mp4|m4[av]|mov|webm|ogg|wav|flac|vtt|gltf|glb)$/i
/**
 * Whether `path` is asked for to be opened, as an SVG or an XML file is too, with its scripts and
 * forms. One that does not say what for may be only what cannot be a page.
 */
export function opens(request: Request, path: string) {
  const dest = request.headers.get("sec-fetch-dest")
  // A PDF within a page: it has no scripts that reach anything, and no form of ours.
  if (/\.pdf$/i.test(path) && dest !== null && dest !== "document") return false
  return (
    request.headers.get("sec-fetch-mode") === "navigate" ||
    (dest === null
      ? !inert.test(path)
      : ["iframe", "document", "frame", "embed", "object"].includes(dest))
  )
}
export function isDocument(request: Request) {
  const dest = request.headers.get("sec-fetch-dest")
  return dest === null || ["iframe", "document", "frame", "embed", "object"].includes(dest)
}
