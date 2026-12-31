const pattern = /^[a-z0-9]+(?:-[a-z0-9]+)*(?:--[a-z0-9]+)?-[a-z0-9]{6}$/

export const machinePath = (slug: string) =>
  typeof slug === "string" && slug.length <= 71 && pattern.test(slug) ? `/${slug}/` : undefined

/** Only /open can start pairing or consent. An invalid address must never open the last machine. */
export const hostedRoute = (pathname: string) => {
  const part = /^\/([^/]+)(\/.*)?$/.exec(pathname)
  if (!part) return null
  const slug = part[1]!
  if (slug === "open") return { slug: undefined, deep: undefined }
  return machinePath(slug) ? { slug, deep: part[2] } : null
}
