// Which addresses the cloud reaches: those that anyone does.
import ipaddr from "ipaddr.js"

/** Whether anyone on the internet reaches it by this name. */
export function isPublic(url: URL): boolean {
  if (url.protocol !== "https:" && url.protocol !== "http:") return false
  const host = url.hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "")
  return ipaddr.isValid(host)
    ? ipaddr.process(host).range() === "unicast"
    : host.includes(".") && !/\.(localhost|local|internal|home\.arpa)$/i.test(host)
}

const written = /(^|\.)(nip\.io|sslip\.io|xip\.io|traefik\.me|backname\.io|ip\.addr\.tools)$/
/** Whether it is a name that stands for whatever address is written in it, a private one too. */
export const standsFor = (host: string): boolean =>
  written.test(host.toLowerCase().replace(/\.$/, ""))

const bare = (host: string) => host.toLowerCase().replace(/\.$/, "")
/** Whether it is one of these: a name, or with `*.` before it, the name and all under it. */
export const among = (host: string, names: ReadonlyArray<string>): boolean =>
  names.some((one) =>
    one.startsWith("*.")
      ? bare(host) === bare(one.slice(2)) || bare(host).endsWith(`.${bare(one.slice(2))}`)
      : bare(host) === bare(one),
  )
/** The hosts of whoever runs the cloud: the site's, its pages' and what OWN_HOSTS adds. */
export const ownHosts = (env: {
  readonly SITE: string
  readonly PAGES?: string
  readonly OWN_HOSTS?: string
}): ReadonlyArray<string> => [
  new URL(env.SITE).hostname,
  new URL(env.PAGES ?? env.SITE).hostname,
  ...(env.OWN_HOSTS ?? "").split(",").flatMap((one) => one.trim() || []),
]

/**
 * What tells a server who asks, as Cloudflare, a proxy before it or throne's own door would say it. A
 * request that leaves here says none of it: a service's token for Cloudflare Access or its AI Gateway
 * is the sender's own word about itself, and stays.
 */
const names =
  /^(cf-(?!access-client-|access-token$|aig-).*|x-forwarded-.*|x-real-ip|true-client-ip|forwarded|x-client-ip|x-cluster-client-ip|fastly-client-ip|x-original-forwarded-for|throne-caller|throne-machine)$/i
export const unnamed = (headers: Headers): Headers => {
  const kept = new Headers(headers)
  for (const name of headers.keys()) if (names.test(name)) kept.delete(name)
  return kept
}
