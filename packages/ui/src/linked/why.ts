// Why nothing opens through a site just now, as the site says it. The page shows the words as text and
// knows nothing of what they are about; the way it names stays on that site.
import type { Why } from "./host.ts"

const line = (value: unknown, most: number) =>
  typeof value === "string" && value.trim() !== "" ? value.trim().slice(0, most) : undefined

/** A page of the site's, by its path; undefined for anything that would lead elsewhere. */
export const onSite = (path: string, site: string): string | undefined => {
  if (!/^\/(?![/\\])/.test(path)) return undefined
  try {
    const url = new URL(path, site)
    return url.origin === new URL(site).origin ? url.href : undefined
  } catch {
    return undefined
  }
}

export const whyFrom = (given: unknown): Why | undefined => {
  const one = (given ?? {}) as Record<string, unknown>
  const [title, text] = [line(one.title, 120), line(one.text, 600)]
  if (!title || !text) return undefined
  const [path, label] = [line(one.path, 300), line(one.label, 40)]
  return path && label && onSite(path, "https://site.invalid")
    ? { title, text, path, label }
    : { title, text }
}
