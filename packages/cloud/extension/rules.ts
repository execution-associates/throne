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
  /** Whose agents: the machine of the account that the person said yes to, and what that is called. */
  readonly machine?: string
  readonly account?: string
}
export const fresh: Settings = { on: false, limited: true, sites: {} }

/** A site as the list has it: a host, and its port if it is no usual one. */
export const siteOf = (url: URL): string => url.host.replace(/^www\./, "").replace(/\.(?=:|$)/, "")

/** Not for an agent, whoever says yes; `own` are the hosts of Throne itself. */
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
 * Where one opens everything else, or money: such a site comes on the list only as its person types it
 * in, and never by a press on a window that an agent's wish has opened.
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

/** How far an agent gets on a site now; undefined where it doesn't. */
export const reachOf = ({ limited, sites }: Settings, site: string): Reach | undefined =>
  Object.hasOwn(sites, site) ? sites[site] : limited ? undefined : "act"
