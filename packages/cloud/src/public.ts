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
