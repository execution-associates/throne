// How the site addresses an account's cloud machine through the door (worker.ts).
//
// By who asks. A person the site signed in is named by their account, on a host that only the site
// can say; and where the site knows that it is the person at their own page, by the cookie of their
// sign-in and not a token that a program holds, it says that too, which alone lets a secret be
// changed (server/src/http.ts, `Admitted.person`).
//
// Others are signed in nowhere: a webhook's caller, and a page's frame, which has an origin of its
// own that no cookie is sent from. Their addresses have to name the machine themselves:
// `/hooks/jobs/<trigger>/<machine>-<mark>`, and as much for what is pushed in (`/hooks/in/…`) and a
// connected server's events (`/hooks/mcp-events/…`), `/page-files/<machine>-<mark>/…`, the machine by its Durable Object's
// id. That id
// - is made by Cloudflare from the account's and cannot be turned back into it, so whoever holds a
//   webhook's address learns nothing of whose it is but that two of them are one machine's;
// - cannot be made up: Cloudflare refuses one that this Worker's namespace did not make, so a
//   stranger with a guess wakes nobody's machine and makes no new one;
// - opens nothing. It gets a caller to that one path, where the webhook's own key or signature is
//   asked for (jobs/hook.ts, push/hook.ts, gateway/events/inbound.ts of the server), or a page's token (server/src/page-assets.ts), and is no
//   secret.
//
// Beside the machine is a mark, which only that machine can make for that address (`marked`): the
// door asks no machine about an address that none of them gave out.
import { createHmac, hkdfSync, timingSafeEqual } from "node:crypto"

const host = "machine.throne.internal"
const persons = "person.machine.throne.internal"
const nobodys = "nobody.throne.internal"
/** An account's id, as the site's sign-in made it. */
const account = /^[A-Za-z0-9_-]{8,128}$/
const machine = "[0-9a-f]{64}"
const mark = "[0-9a-f]{20}"
const hook = new RegExp(
  `^(/hooks/(?:(?:jobs/trg|in/src|channels/ch)_[A-Za-z0-9]{1,64}|mcp-events/[A-Za-z0-9_-]{16,64}))/(${machine})-(${mark})$`,
)
const frame = new RegExp(`^/page-files/(${machine})-(${mark})((?:/[^/]+){3})(?:/.*)?$`)

/** Who a machine is asked by, as the door tells it: the address says so, and nothing in a request can. */
export type Asker = "person" | "account" | "guest" | "nobody"
const askers: Readonly<Record<Asker, string>> = {
  person: "person.throne.internal",
  account: "throne.internal",
  guest: "guest.throne.internal",
  nobody: "nobody.throne.internal",
}
/** Where the door itself asks a machine for the person's open page. */
export const personsPage = `https://${askers.person}`
export const askerOf = (url: URL): Asker =>
  (Object.keys(askers) as Asker[]).find((one) => url.host === askers[one]) ?? "nobody"

/**
 * Where `account`'s machine answers what was asked at `url`. `person`: the site knows it by the
 * cookie of a person's own sign-in. Anything else that may act for the account, a token above all,
 * is not that.
 */
export function machineUrl(whose: string, url: string | URL, by?: { person: boolean }): string {
  const { pathname, search } = new URL(url)
  return `https://${by?.person === true ? persons : host}/${accountOf(whose)}${pathname}${search}`
}

const guests = "guest.machine.throne.internal"
const guest = new RegExp(`^/(${machine})/([a-z0-9][a-z0-9-]{0,30})/([0-9a-f]{2,512})(/.*)$`)
/**
 * Where somebody is answered whom the site signed in and who isn't the account's person: a guest of one
 * bot, by the address of theirs that the site has verified. `at` names the machine by its id
 * (`Door.machine`), which a guest's page may have in its own address: it opens nothing by itself.
 */
export function guestUrl(
  at: { readonly machine: string; readonly bot: string; readonly email: string },
  url: string | URL,
): string {
  const { pathname, search } = new URL(url)
  const who = Buffer.from(at.email.trim().toLowerCase()).toString("hex")
  const path = `/${at.machine}/${at.bot}/${who}${pathname}`
  if (!guest.test(path)) throw new Error("not a guest's address")
  return `https://${guests}${path}${search}`
}
/** Which machine a guest asks, and what, as that machine is told. */
export function guestOf(
  address: string,
): { machine: string; who: string; url: string } | undefined {
  const url = new URL(address)
  if (url.host !== guests || url.protocol !== "https:") return undefined
  const [, at, bot, who, path] = guest.exec(url.pathname) ?? []
  return at && bot && who
    ? { machine: at, who, url: `https://${askers.guest}/${bot}/${who}${path}${url.search}` }
    : undefined
}
const asGuest = /^\/([a-z0-9][a-z0-9-]{0,30})\/([0-9a-f]+)\/api\/chat\/(.+)$/
/** What a guest's request asks for, on the machine; undefined where it isn't of the chat. */
export function guestAsks(url: URL): { bot: string; email: string; path: string } | undefined {
  const [, bot, who, path] = asGuest.exec(url.pathname) ?? []
  return bot && who && path ? { bot, email: Buffer.from(who, "hex").toString(), path } : undefined
}

/** Refused where it is no account's id. */
export const accountOf = (whose: string): string => {
  if (!account.test(whose)) throw new Error("not an account's id")
  return whose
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

/** A machine, and the key it seals with, which only it and the door have. */
export interface Here {
  readonly machine: string
  readonly key: string
}
/** Each machine's own, so that the one all are made from stays with the Worker. */
export const sealingKey = (from: string, machine: string): string => {
  const key = Buffer.from(from, "base64")
  if (key.length < 32) throw new Error("SEALING_KEY is not 32 bytes or more in base64")
  return Buffer.from(hkdfSync("sha256", key, machine, "throne cloud machine", 32)).toString(
    "base64",
  )
}
const markOf = (key: string, path: string) =>
  createHmac("sha256", key).update(`address\0${path}`).digest("hex").slice(0, 20)

/** One of throne's own paths for callers who are signed in nowhere, as it is on this machine. */
export const openPath = (path: string, { machine, key }: Here): string =>
  `${path}/${machine}-${markOf(key, path)}`
/** Below which every frame's files are. */
export const pageFiles = "/page-files/"
/** Where the file of a page is that throne knows as `path`: its page, its id, its token, its name. */
export function framePath(path: string, { machine, key }: Here): string {
  const page = path.split("/", 3).join("/")
  return `${pageFiles}${machine}-${markOf(key, `${pageFiles}${page}`)}/${path}`
}
/** The other way round, for the machine that it is on. */
export const ownFrame = (path: string, machine: string): string | undefined =>
  frame.exec(path)?.[1] === machine
    ? pageFiles + path.slice(pageFiles.length + machine.length + 22)
    : undefined

/**
 * Where a request came from, as the site says it: the one header of its kind that a machine or the
 * door is told, set by the site on every request it hands on and by nobody else.
 */
export const caller = "throne-caller"

/** The site's origins: its own, and the one that pages' frames are loaded from, if that is another. */
export interface Origins {
  readonly site: string
  readonly pages?: string | undefined
}
/**
 * Where one is answered who asked at `url` and is nobody the site knows; undefined for any other
 * address: the site's own to answer, or at the pages' origin, which has nothing else, by nobody.
 */
export function openUrl(url: string | URL, { site, pages = site }: Origins): string | undefined {
  const { pathname, search, origin } = new URL(url)
  const apart = new URL(pages).origin !== new URL(site).origin
  const there = origin === new URL(pages).origin
  return (frame.test(pathname) && (there || !apart)) || (hook.test(pathname) && !(there && apart))
    ? `https://${nobodys}${pathname}${search}`
    : undefined
}

/** The machine that such an address names, its mark and all that may be asked of it so. */
export interface Open {
  readonly machine: string
  readonly url: string
  readonly method: ReadonlyArray<string>
  readonly frame: boolean
  readonly path: string
  readonly mark: string
}
export function openOf(address: string): Open | undefined {
  const url = new URL(address)
  if (url.host !== nobodys || url.protocol !== "https:") return undefined
  const [, path, hooks, sign] = hook.exec(url.pathname) ?? []
  if (path && hooks)
    return {
      machine: hooks,
      url: `https://${askers.nobody}${path}`,
      method: ["POST"],
      frame: false,
      path,
      mark: sign!,
    }
  const [, frames, by, page] = frame.exec(url.pathname) ?? []
  return frames
    ? {
        machine: frames,
        url: `https://${askers.nobody}${url.pathname}${url.search}`,
        method: ["GET", "HEAD"],
        frame: true,
        path: pageFiles + page!.slice(1),
        mark: by!,
      }
    : undefined
}
/** Whether this is a webhook of that machine's, whatever host is said to have it. */
export const isHookOf = (machine: string, { pathname }: URL): boolean =>
  hook.exec(pathname)?.[2] === machine
/** Whether the machine that it names gave this address out. `from`: what every machine's key is made from. */
export const marked = (from: string, { machine, path, mark }: Open): boolean =>
  timingSafeEqual(Buffer.from(mark), Buffer.from(markOf(sealingKey(from, machine), path)))
