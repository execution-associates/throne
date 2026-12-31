// What agents may have in the person's own Chrome. A page that misleads an agent acts there with the
// person's own sign-ins, so what is said here holds whatever Throne, an agent or a page asks: only the
// person changes it, in the extension's own windows.

/** On a site of the list: to read it alone, or to press and type there too. */
export type Reach = "read" | "act"
export interface Settings {
  /** Agents may use this browser at all. One press turns it off, and only a press turns it on again. */
  readonly on: boolean
  /** Only the sites of the list, and not any site in Throne's tabs. */
  readonly limited: boolean
  readonly sites: Readonly<Record<string, Reach>>
  /** Those of them on which agents may act also when it isn't the person's word that they go on. */
  readonly alone: Readonly<Record<string, true>>
  /** Whose agents: the machine of the account that the person said yes to, and what that is called. */
  readonly machine?: string
  readonly account?: string
}
export const fresh: Settings = { on: false, limited: true, sites: {}, alone: {} }

/** A site as the list has it: a host, and its port if it is no usual one. */
export const siteOf = (url: URL): string => url.host.replace(/^www\./, "").replace(/\.(?=:|$)/, "")

/** Not for an agent, whoever says yes; `own` are Throne's hosts, and those that go with it (kept.ts). */
export function never(url: URL, own: ReadonlyArray<string>): string | undefined {
  if (!/^https?:$/.test(url.protocol)) return "Only web pages can be used there."
  const host = url.hostname.replace(/\.$/, "")
  if (
    /^[\d.]+$/.test(host) ||
    host.startsWith("[") ||
    !host.includes(".") ||
    /\.(local|localhost|internal|intranet|home|lan|corp|test|arpa)$/i.test(host)
  )
    return "Only sites on the public web can be used there, and nothing at home or at work."
  if (own.some((one) => host === one || host.endsWith(`.${one}`)))
    return "Throne's own pages are not for agents."
  if (/^(chromewebstore\.google\.com|chrome\.google\.com|addons\.mozilla\.org)$/.test(host))
    return "The browser's own pages are not for agents."
  return undefined
}

/**
 * Known places for sign-ins, mail or money: such a site comes on the list only as its person types it
 * in, and never by a press on a window that an agent's wish has opened. There are many more than are
 * known here, so nobody is promised that.
 */
export const careful = (site: string): boolean =>
  /^(accounts|login|signin|auth|sso|id|identity|account|myaccount|appleid|passwords?|vault|mail|webmail|email|outlook|inbox)\./.test(
    site,
  ) ||
  /(^|\.)(gmail|outlook|proton|protonmail|fastmail|yahoo|icloud|1password|bitwarden|lastpass|dashlane|okta|auth0|paypal|venmo|wise|revolut|stripe|coinbase|kraken|binance|robinhood|schwab|fidelity|vanguard|chase|wellsfargo|citi|citibank|americanexpress|capitalone)\.(com|me|org|net)$/.test(
    site,
  ) ||
  /bank|credit-?union|broker|\bpay\b/i.test(site)

/** What the person typed as a site; undefined where that is none. */
export function typedSite(text: string, own: ReadonlyArray<string>): string | undefined {
  const url = URL.parse(/^https?:/i.test(text.trim()) ? text.trim() : `https://${text.trim()}`)
  return url && never(url, own) === undefined ? siteOf(url) : undefined
}

/**
 * How far an agent gets on a site now; undefined where it doesn't. `alone`: neither the person nor
 * their answer began what it is at. Then it is the list alone that counts, and to read is the most,
 * but where the person said otherwise.
 */
export const reachOf = (
  { limited, sites, alone: also }: Settings,
  site: string,
  alone: boolean,
): Reach | undefined => {
  const listed = Object.hasOwn(sites, site) ? sites[site] : undefined
  if (alone) return listed && (Object.hasOwn(also, site) ? listed : "read")
  return listed ?? (limited ? undefined : "act")
}

/** What Chrome itself is to let this extension have for a site: that host, by either name. */
export const hostsOf = (site: string): string[] => {
  const host = site.replace(/:\d+$/, "")
  return ["http", "https"].flatMap((how) => [`${how}://${host}/*`, `${how}://www.${host}/*`])
}
export const everywhere = ["http://*/*", "https://*/*"]

/**
 * Whether an address that Chrome connected to is at home or at work, whatever name led there: any name
 * may lead to any address (192.168.1.1.nip.io, a router's own name).
 */
export function atHome(ip: string): boolean {
  const four = /(?:^|:)(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(ip)
  if (four) {
    const [a, b] = [Number(four[1]), Number(four[2])]
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      a >= 224 ||
      (a === 100 && b >= 64 && b < 128) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b < 32) ||
      (a === 192 && b === 168)
    )
  }
  // An address of the old kind can also stand in the first parts of one (6to4).
  const within = /^2002:([\da-f]{1,4}):([\da-f]{1,4}):/.exec(ip.toLowerCase())
  if (within) {
    const [high, low] = [Number.parseInt(within[1]!, 16), Number.parseInt(within[2]!, 16)]
    return atHome([high >> 8, high & 255, low >> 8, low & 255].join("."))
  }
  const six = ip.replace(/^\[|\]$/g, "").toLowerCase()
  // Where a network has IPv6 alone, an address of the old kind stands in the last two parts of this one.
  const old = /^64:ff9b::(?:([\da-f]{1,4}):)?([\da-f]{1,4})$/.exec(six)
  if (old) {
    const [high, low] = [Number.parseInt(old[1] ?? "0", 16), Number.parseInt(old[2]!, 16)]
    return atHome([high >> 8, high & 255, low >> 8, low & 255].join("."))
  }
  // Nothing of the net is outside 2000::/3.
  return !/^[23][\da-f]{3}:/.test(six)
}

/** Whether the number of a payment card is in it: by how those begin, how long they are, and their check digit. */
export function cardIn(text: string): boolean {
  for (const [found] of text
    .normalize("NFKC")
    .matchAll(/(?<!\d)[2-6](?:[ \-.]?\d){12,18}(?!\d)/g)) {
    const digits = [...found.replaceAll(/\D/g, "")].map(Number)
    const sum = digits
      .toReversed()
      .map((digit, n) => (n % 2 === 0 ? digit : digit * 2 > 9 ? digit * 2 - 9 : digit * 2))
      .reduce((all, one) => all + one, 0)
    if (sum % 10 === 0) return true
  }
  return false
}
