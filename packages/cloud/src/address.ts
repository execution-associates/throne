// How the site addresses an account's cloud machine through the door (worker.ts).
const host = "machine.throne.internal"
/** An account's id, as the site's sign-in made it. */
const account = /^[A-Za-z0-9_-]{8,128}$/

/** Where `account`'s machine answers what was asked at `url`. */
export function machineUrl(whose: string, url: string | URL): string {
  if (!account.test(whose)) throw new Error("not an account's id")
  const { pathname, search } = new URL(url)
  return `https://${host}/${whose}${pathname}${search}`
}

/** Whose machine an address names, and what is asked of it; undefined for any other address. */
export function machineOf(address: string): { account: string; url: string } | undefined {
  const url = new URL(address)
  if (url.host !== host || url.protocol !== "https:") return undefined
  const [, whose = ""] = url.pathname.split("/", 2)
  if (!account.test(whose)) return undefined
  const path = url.pathname.slice(whose.length + 1) || "/"
  return { account: whose, url: `https://throne.internal${path}${url.search}` }
}
