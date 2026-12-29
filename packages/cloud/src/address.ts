// How the site addresses an account's cloud machine through the door (worker.ts).
//
// By who asks. A person the site signed in is named by their account, on a host that only the site
// can say; and where the site knows that it is the person at their own page, by the cookie of their
// sign-in and not a token that a program holds, it says that too, which alone lets a secret be
// changed (server/src/http.ts, `Admitted.person`).
//
// Others are signed in nowhere: a webhook's caller, and a page's frame, which has an origin of its
// own that no cookie is sent from. Their addresses have to name the machine themselves:
// `/hooks/jobs/<trigger>/<machine>`, and as much for what is pushed in (`/hooks/in/…`) and a
// connected server's events (`/hooks/mcp-events/…`), `/page-files/<machine>/…`, the machine by its Durable Object's
// id. That id
// - is made by Cloudflare from the account's and cannot be turned back into it, so whoever holds a
//   webhook's address learns nothing of whose it is but that two of them are one machine's;
// - cannot be made up: Cloudflare refuses one that this Worker's namespace did not make, so a
//   stranger with a guess wakes nobody's machine and makes no new one;
// - opens nothing. It gets a caller to that one path, where the webhook's own key or signature is
//   asked for (jobs/hook.ts, push/hook.ts, gateway/events/inbound.ts of the server), or a page's token (server/src/page-assets.ts), and is no
//   secret.
const host = "machine.throne.internal"
const persons = "person.machine.throne.internal"
const nobodys = "nobody.throne.internal"
/** An account's id, as the site's sign-in made it. */
const account = /^[A-Za-z0-9_-]{8,128}$/
const machine = "[0-9a-f]{64}"
const hook = new RegExp(
  `^(/hooks/(?:(?:jobs/trg|in/src)_[A-Za-z0-9]{1,64}|mcp-events/[A-Za-z0-9_-]{16,64}))/(${machine})$`,
)
const frame = new RegExp(`^/page-files/(${machine})(/.+)$`)

/** Who a machine is asked by, as the door tells it: the address says so, and nothing in a request can. */
export type Asker = "person" | "account" | "nobody"
const askers: Readonly<Record<Asker, string>> = {
  person: "person.throne.internal",
  account: "throne.internal",
  nobody: "nobody.throne.internal",
}
export const askerOf = (url: URL): Asker =>
  url.host === askers.person ? "person" : url.host === askers.account ? "account" : "nobody"

/**
 * Where `account`'s machine answers what was asked at `url`. `person`: the site knows it by the
 * cookie of a person's own sign-in. Anything else that may act for the account, a token above all,
 * is not that.
 */
export function machineUrl(whose: string, url: string | URL, by?: { person: boolean }): string {
  if (!account.test(whose)) throw new Error("not an account's id")
  const { pathname, search } = new URL(url)
  return `https://${by?.person === true ? persons : host}/${whose}${pathname}${search}`
}

/** Whose machine an address names, and what is asked of it; undefined for any other address. */
export function machineOf(address: string): { account: string; url: string } | undefined {
  const url = new URL(address)
  if ((url.host !== host && url.host !== persons) || url.protocol !== "https:") return undefined
  const [, whose = ""] = url.pathname.split("/", 2)
  if (!account.test(whose)) return undefined
  const path = url.pathname.slice(whose.length + 1) || "/"
  const by = askers[url.host === persons ? "person" : "account"]
  return { account: whose, url: `https://${by}${path}${url.search}` }
}

/** The path of a job's webhook that `machine` keeps, on the site's own address. */
export const hookPath = (trigger: string, machine: string): string =>
  openPath(`/hooks/jobs/${trigger}`, machine)
/** One of throne's own paths for callers who are signed in nowhere, as it is on `machine`. */
export const openPath = (path: string, machine: string): string => `${path}/${machine}`
/** Below which every frame's files are, and those from `machine`, on the site's own address. */
export const pageFiles = "/page-files/"
export const framesPath = (machine: string): string => `${pageFiles}${machine}/`

/**
 * Where one is answered who asked at `url` and is nobody the site knows; undefined for any other
 * path, which is the site's own to answer.
 */
export function openUrl(url: string | URL): string | undefined {
  const { pathname, search } = new URL(url)
  return hook.test(pathname) || frame.test(pathname)
    ? `https://${nobodys}${pathname}${search}`
    : undefined
}

/** The machine that such an address names, and all that may be asked of it so. */
export function openOf(
  address: string,
): { machine: string; url: string; method: ReadonlyArray<string> } | undefined {
  const url = new URL(address)
  if (url.host !== nobodys || url.protocol !== "https:") return undefined
  const [, path, hooks] = hook.exec(url.pathname) ?? []
  if (path && hooks)
    return { machine: hooks, url: `https://${askers.nobody}${path}`, method: ["POST"] }
  const [, frames] = frame.exec(url.pathname) ?? []
  return frames
    ? {
        machine: frames,
        url: `https://${askers.nobody}${url.pathname}${url.search}`,
        method: ["GET", "HEAD"],
      }
    : undefined
}
