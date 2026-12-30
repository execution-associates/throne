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
  readonly site?: string
  readonly reach?: Reach
  /** Any site: the limit is turned off. */
  readonly any?: true
}
/** How long a wish waits for Chrome's answer: sites given in Chrome's own settings later are none. */
const wantedMs = 60_000
export async function grant(wanted: Wanted): Promise<boolean> {
  await chrome.storage.session.set({ wanted: { ...wanted, at: Date.now() } })
  const yes = await chrome.permissions.request({
    origins: wanted.site === undefined ? everywhere : hostsOf(wanted.site),
  })
  if (yes) await granted()
  await chrome.storage.session.remove("wanted")
  return yes
}
/** Chrome lets the extension have what was asked for last: now it counts. */
export async function granted(): Promise<void> {
  const wanted = await forNow<(Wanted & { readonly at: number }) | undefined>("wanted", undefined)
  if (!wanted || Date.now() - wanted.at > wantedMs) return
  const { site, reach } = wanted
  const all = site === undefined ? everywhere : hostsOf(site)
  if (!(await chrome.permissions.contains({ origins: all }))) return
  await chrome.storage.session.remove("wanted")
  if (site !== undefined && reach)
    await change({ sites: { ...(await settings()).sites, [site]: reach } })
  else if (wanted.any) await change({ limited: false })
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
