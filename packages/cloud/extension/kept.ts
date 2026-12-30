// What the extension keeps in this browser, for its worker and its windows.
import { fresh, type Settings } from "./rules.ts"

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

/** The hosts of Throne, which alone may speak to this extension. */
export const own = (): ReadonlyArray<string> =>
  (chrome.runtime.getManifest().externally_connectable?.matches ?? []).flatMap(
    (one) => URL.parse(one.replace(/\*$/, ""))?.hostname ?? [],
  )
