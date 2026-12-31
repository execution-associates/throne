// What the extension keeps in this browser, for its worker and its windows.
import { everywhere, fresh, hostsOf, type Reach, type Settings } from "./rules.ts"

export const settings = async (): Promise<Settings> => ({
  ...fresh,
  ...((await chrome.storage.local.get("settings")).settings as Partial<Settings> | undefined),
})
export const change = async (what: Partial<Settings>): Promise<void> =>
  chrome.storage.local.set({ settings: { ...(await settings()), ...what } })

/** One thing that an agent did here. */
export interface Did {
  readonly at: number
  readonly agent: string
  readonly site: string
  readonly what: string
}
export const log = async (): Promise<ReadonlyArray<Did>> =>
  ((await chrome.storage.local.get("log")).log as Did[] | undefined) ?? []

export const forNow = async <A>(name: string, otherwise: A): Promise<A> =>
  ((await chrome.storage.session.get(name))[name] as A | undefined) ?? otherwise

/** Throne's own addresses, whose pages alone may speak to this extension. */
export const origins = (): ReadonlyArray<string> =>
  (chrome.runtime.getManifest().externally_connectable?.matches ?? []).map((one) =>
    one.replace(/\/\*$/, ""),
  )
/**
 * What the person pressed and Chrome asks them for: it may close the window that they pressed it in, so
 * the worker does it once they have said yes (background.ts).
 */
export interface Wanted {
  readonly request?: string
  readonly site?: string
  readonly reach?: Reach
  /** Any site: the limit is turned off. */
  readonly any?: true
}
/** How long a wish waits for Chrome's answer: sites given in Chrome's own settings later are none. */
const wantedMs = 60_000
interface Pending extends Wanted {
  readonly machine: string
  readonly at: number
}
interface Prompt {
  readonly site: string
  readonly request: string
  readonly expires: number
  readonly machine: string
}
async function current(wanted: Pending): Promise<boolean> {
  const now = await settings()
  if (!wanted.machine || wanted.machine !== now.machine) return false
  if (wanted.request === undefined) return true
  const prompt = await forNow<Prompt | undefined>("asking", undefined)
  return (
    now.on &&
    prompt !== undefined &&
    prompt.machine === wanted.machine &&
    prompt.site === wanted.site &&
    prompt.request === wanted.request &&
    prompt.expires > Date.now()
  )
}
export async function grant(wanted: Wanted): Promise<boolean> {
  const pending = { ...wanted, at: Date.now(), machine: (await settings()).machine ?? "" }
  if (!(await current(pending))) return false
  await chrome.storage.session.set({ wanted: pending })
  const yes = await chrome.permissions.request({
    origins: wanted.site === undefined ? everywhere : hostsOf(wanted.site),
  })
  if (yes) await granted()
  await chrome.storage.session.remove("wanted")
  return yes
}
/** Chrome lets the extension have what was asked for last: now it counts. */
export function granted(): Promise<void> {
  return navigator.locks.request("chrome-consent", applyGrant)
}
async function applyGrant(): Promise<void> {
  const wanted = await forNow<Pending | undefined>("wanted", undefined)
  if (!wanted || Date.now() - wanted.at > wantedMs) return
  const { site, reach } = wanted
  const all = site === undefined ? everywhere : hostsOf(site)
  if (!(await chrome.permissions.contains({ origins: all }))) return
  await chrome.storage.session.remove("wanted")
  if (!(await current(wanted))) return
  if (site !== undefined && reach) {
    const now = await settings()
    const { [site]: _, ...alone } = now.alone
    await change({ sites: { ...now.sites, [site]: reach }, alone })
  } else if (wanted.any) await change({ limited: false })
}
/** What is on no list is Chrome's to refuse again. */
export async function tidy(): Promise<void> {
  const { limited, sites } = await settings()
  if (!limited) return
  const kept = new Set(Object.keys(sites).flatMap(hostsOf))
  const { origins: has = [] } = await chrome.permissions.getAll()
  for (const one of has)
    if (!kept.has(one)) await chrome.permissions.remove({ origins: [one] }).catch(() => false)
}

/** While this extension gives sites back itself: what Chrome then says it lost is no word of the person's. */
const ownMs = 10_000
/** The list holds again: Chrome lets go of every other site. */
export async function listedOnly(): Promise<void> {
  await chrome.storage.session.set({ giving: Date.now() })
  try {
    await change({ limited: true })
    await tidy()
    // Chrome takes back what the list has, too. It was given once: nobody is asked again.
    const origins = Object.keys((await settings()).sites).flatMap(hostsOf)
    if (origins.length > 0) await chrome.permissions.request({ origins }).catch(() => false)
  } finally {
    await chrome.storage.session.remove("giving")
  }
}

/** Hosts that go with Throne's and may not speak to this extension: where one signs in, and the like. */
declare const NEVER: ReadonlyArray<string>
/** The hosts that no agent gets to, whatever the list says and whether it is limited. */
export const own = (): ReadonlyArray<string> => [
  ...(chrome.runtime.getManifest().externally_connectable?.matches ?? []).flatMap(
    (one) => URL.parse(one.replace(/\*$/, ""))?.hostname ?? [],
  ),
  ...NEVER,
]
/** Chrome itself took something back, in its own settings: the list says so. */
export async function lost(): Promise<void> {
  while (Date.now() - (await forNow("giving", 0)) < ownMs)
    await new Promise((done) => setTimeout(done, 100))
  return navigator.locks.request("chrome-consent", reconcile)
}

async function reconcile(): Promise<void> {
  const { limited, sites, alone } = await settings()
  const has = async (origins: string[]) => chrome.permissions.contains({ origins })
  const gone: string[] = []
  for (const site of Object.keys(sites)) if (!(await has(hostsOf(site)))) gone.push(site)
  const wide = !limited && !(await has(everywhere))
  if (gone.length === 0 && !wide) return
  const kept = <A>(of: Readonly<Record<string, A>>) =>
    Object.fromEntries(Object.entries(of).filter(([site]) => !gone.includes(site)))
  await change({ sites: kept(sites), alone: kept(alone), ...(wide ? { limited: true } : {}) })
}
