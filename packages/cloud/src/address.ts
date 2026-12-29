// How the site addresses an account's cloud machine through the door (worker.ts).
//
// Two ways, by who asks. A person the site signed in is named by their account, on a host that only
// the site can say. A webhook's caller is signed in nowhere, so its address has to name the machine
// itself: `/hooks/jobs/<trigger>/<machine>`, the machine by its Durable Object's id. That id
// - is made by Cloudflare from the account's and cannot be turned back into it, so whoever holds a
//   webhook's address learns nothing of whose it is but that two of them are one machine's;
// - cannot be made up: Cloudflare refuses one that this Worker's namespace did not make, so a
//   stranger with a guess wakes nobody's machine and makes no new one;
// - opens nothing. It gets a caller to that one path, where the webhook's own key or signature is
//   asked for (server/src/jobs/hook.ts), and is no secret.
const host = "machine.throne.internal"
const hooks = "hooks.throne.internal"
/** An account's id, as the site's sign-in made it. */
const account = /^[A-Za-z0-9_-]{8,128}$/
export const isAccount = (id: string): boolean => account.test(id)
const hook = /^\/hooks\/jobs\/(trg_[A-Za-z0-9]{1,64})\/([0-9a-f]{64})$/

/** Where `account`'s machine answers what was asked at `url`. */
export function machineUrl(whose: string, url: string | URL): string {
  if (!isAccount(whose)) throw new Error("not an account's id")
  const { pathname, search } = new URL(url)
  return `https://${host}/${whose}${pathname}${search}`
}

/** Whose machine an address names, and what is asked of it; undefined for any other address. */
export function machineOf(address: string): { account: string; url: string } | undefined {
  const url = new URL(address)
  if (url.host !== host || url.protocol !== "https:") return undefined
  const [, whose = ""] = url.pathname.split("/", 2)
  if (!isAccount(whose)) return undefined
  const path = url.pathname.slice(whose.length + 1) || "/"
  return { account: whose, url: `https://throne.internal${path}${url.search}` }
}

/** The path of a webhook that `machine` keeps, on the site's own address. */
export const hookPath = (trigger: string, machine: string): string =>
  `/hooks/jobs/${trigger}/${machine}`

/** Where a webhook's caller is answered, who asked at `url` and is nobody the site knows; undefined for any other path. */
export function hookUrl(url: string | URL): string | undefined {
  const { pathname } = new URL(url)
  return hook.test(pathname) ? `https://${hooks}${pathname}` : undefined
}

/** The machine a webhook's address names, and all that may be asked of it so. */
export function hookOf(address: string): { machine: string; url: string } | undefined {
  const url = new URL(address)
  if (url.host !== hooks || url.protocol !== "https:") return undefined
  const [, trigger, machine] = hook.exec(url.pathname) ?? []
  return trigger && machine
    ? { machine, url: `https://throne.internal/hooks/jobs/${trigger}` }
    : undefined
}
