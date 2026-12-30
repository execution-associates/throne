// The person's own Chrome for their agents in Throne. Throne's page asks, and only that page can
// (externally_connectable), for the account that the person said yes to. What holds whatever is asked
// is in rules.ts, and is looked at right before each step: on at all, a tab of the group "Throne", a
// site of the person's list. The page is done to by hands.ts, which types no password, code or card
// number and gives no file.
import type { Answer } from "../src/browser/browser.ts"
import type { Hands, What } from "../src/browser/hands.ts"
import { type Did, forNow, granted, log, origins, own, settings } from "./kept.ts"
import { atHome, careful, never, type Reach, reachOf, type Settings, siteOf } from "./rules.ts"

/** What Throne's page asks: `agent` is its address there, and `title` what its person calls it. */
type Asked = { readonly machine: string; readonly account: string } & (
  | { readonly do: "hello" }
  // `alone`: neither the person nor their answer began what it is at. Unsaid, it is taken for that.
  | ({ readonly agent: string; readonly title: string; readonly alone?: boolean } & (
      | { readonly do: "open"; readonly url: string }
      | { readonly do: "read" }
      | { readonly do: "press"; readonly ref: number }
      | {
          readonly do: "type"
          readonly ref: number
          readonly text: string
          readonly enter: boolean
        }
    ))
)
class No extends Error {}
const { session } = chrome.storage

// ---- stopped at once -----------------------------------------------------------------------------

/** It changes with whatever the person changes: what was begun before asks and does nothing more. */
let turn = 0
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local" || !changes.settings) return
  turn++
  void show()
})
const show = async () => {
  const { on } = await settings()
  await chrome.action.setBadgeText({ text: on ? "on" : "" })
  await chrome.action.setBadgeBackgroundColor({ color: "#c8641e" })
  if (!on) await letGo()
}
/** The tabs stay, and are the person's alone again. */
async function letGo(): Promise<void> {
  const groups = await forNow<number[]>("groups", [])
  await session.set({ groups: [], tabs: {} })
  for (const id of groups)
    for (const tab of await chrome.tabs.query({ groupId: id }).catch(() => []))
      await chrome.tabs.ungroup(tab.id!).catch(() => {})
}
chrome.tabGroups.onRemoved.addListener(({ id }) => {
  void (async () => {
    const groups = await forNow<number[]>("groups", [])
    if (groups.includes(id)) await session.set({ groups: groups.filter((one) => one !== id) })
  })()
})
// It may have closed the window that the person pressed in, as it asked them.
chrome.permissions.onAdded.addListener(() => void granted())
// Taken back in Chrome's own settings: what was begun looks again.
chrome.permissions.onRemoved.addListener(() => void turn++)
void show()

// ---- which tabs ------------------------------------------------------------------------------------

/** A tab is the agents' only while it is in a group that this extension made. */
async function ours(id: number | undefined): Promise<chrome.Tab | undefined> {
  if (id === undefined) return undefined
  const tab = await chrome.tabs.get(id).catch(() => undefined)
  return tab && tab.groupId !== -1 && (await forNow<number[]>("groups", [])).includes(tab.groupId)
    ? tab
    : undefined
}
async function group(tab: chrome.Tab): Promise<void> {
  const groups = await forNow<number[]>("groups", [])
  for (const id of groups) {
    const there = await chrome.tabGroups.get(id).catch(() => undefined)
    if (there?.windowId === tab.windowId)
      return void (await chrome.tabs.group({ tabIds: tab.id!, groupId: id }))
  }
  const id = await chrome.tabs.group({
    tabIds: tab.id!,
    createProperties: { windowId: tab.windowId },
  })
  await session.set({ groups: [...groups, id] })
  await chrome.tabGroups.update(id, { title: "Throne", color: "orange" })
}
const tabs = () => forNow<Record<string, number>>("tabs", {})
/** The agent's own tab, or one that the person put into the group for whoever comes. */
async function tabOf(agent: string): Promise<chrome.Tab> {
  const mine = await ours((await tabs())[agent])
  if (mine) return mine
  const given = await ours(await forNow<number | undefined>("given", undefined))
  if (!given) throw new No("There is no tab for you there. Open a page first with browser_open.")
  await session.remove("given")
  await session.set({ tabs: { ...(await tabs()), [agent]: given.id! } })
  return given
}
/** A window that a page of theirs opened goes with it. */
chrome.tabs.onCreated.addListener((tab) => {
  void (async () => {
    if (tab.openerTabId === undefined || !(await ours(tab.openerTabId))) return
    // What the person opens from a tab of the group with their own hand is theirs.
    const all = await tabs()
    const agent = Object.keys(all).find((one) => all[one] === tab.openerTabId)
    if (agent === undefined || !acting.has(agent)) return
    await group(tab)
    await session.set({ tabs: { ...all, [agent]: tab.id! } })
  })()
})
/** The agents that press or type just now. */
const acting = new Set<string>()

/** The address that Chrome had each tab's page from, and of which site that page was. */
type Came = Readonly<Record<string, { readonly site: string; readonly ip?: string }>>
/** Sites that were at home once, by their names: a step back shows such a page with no address at all. */
const homes = () => forNow<ReadonlyArray<string>>("homes", [])
let coming: Promise<unknown> = Promise.resolve()
const comes = (id: number, how: Came[string] | undefined) =>
  (coming = coming.then(async () => {
    const { [id]: _, ...others } = await forNow<Came>("came", {})
    await session.set({ came: how ? { ...others, [id]: how } : others })
    if (how?.ip === undefined || !atHome(how.ip) || how.ip === PLAYED) return
    const known = await homes()
    if (!known.includes(how.site)) await session.set({ homes: [...known, how.site].slice(-500) })
  }))
chrome.webRequest.onResponseStarted.addListener(
  ({ tabId, url, ip }) =>
    void comes(tabId, { site: siteOf(new URL(url)), ...(ip === undefined ? {} : { ip }) }),
  { urls: ["http://*/*", "https://*/*"], types: ["main_frame"] },
)
chrome.tabs.onRemoved.addListener((id) => void comes(id, undefined))
/** An address that a test's sites are at; none in what is given to anybody. */
declare const PLAYED: string

// ---- which sites -------------------------------------------------------------------------------------

/** The one that the person is asked for now. There is one window at a time, or one could press them to a yes. */
let asking:
  | { readonly site: string; readonly window?: number; readonly said: { resolve: () => void } }
  | undefined
const pauseMs = 5 * 60_000
/** The person is asked for a site that is on no list, in a window of this extension's own. */
async function ask(site: string, agent: string, title: string): Promise<void> {
  if (careful(site))
    throw new No(
      `${site} is a place for sign-ins, mail or money: the person has to type it into the list of Throne's extension themselves. Tell them so in one sentence, or do without it.`,
    )
  // Who was told no asks for nothing else for a while, by whatever name.
  const no = await forNow<Record<string, number>>("no", {})
  if ((no[agent] ?? 0) > Date.now() - pauseMs) return
  if (asking)
    throw new No(
      `The person is being asked for ${asking.site} just now. Do something else, or end your turn.`,
    )
  const said = Promise.withResolvers<void>()
  asking = { site, said }
  try {
    const of = new URLSearchParams({ site, agent: title })
    const { id } = await chrome.windows.create({
      url: `allow.html?${of}`,
      type: "popup",
      width: 440,
      height: 330,
      focused: true,
    })
    asking = { site, said, ...(id === undefined ? {} : { window: id }) }
    await Promise.race([said.promise, new Promise((done) => setTimeout(done, 90_000))])
    if (!Object.hasOwn((await settings()).sites, site))
      await session.set({ no: { ...(await forNow("no", {})), [agent]: Date.now() } })
  } finally {
    asking = undefined
  }
}
chrome.windows.onRemoved.addListener((id) => {
  // Chrome's own question may still stand: its answer comes to the worker (kept.ts, `granted`).
  if (asking?.window === id) setTimeout(() => asking?.window === id && asking.said.resolve(), 3000)
})
// Only this extension's own window says it, and it has put the site on the list itself.
chrome.runtime.onMessage.addListener((said, from) => {
  const { answered } = said as { answered?: string }
  if (from.id === chrome.runtime.id && answered === asking?.site) asking?.said.resolve()
})

// ---- one step ----------------------------------------------------------------------------------------

interface Place {
  readonly id: number
  readonly origin: string
  readonly site: string
  readonly reach: Reach
}
interface Turn {
  readonly agent: string
  readonly alone: boolean
  readonly machine: string
  readonly number: number
}
const off =
  "The person has turned agents off in their own Chrome. Only they turn that on again, in Throne's extension. Tell them so in one sentence, or use your own browser."
/** Whether it is on, for this account, and nothing was changed since this began. */
async function still({ machine, number }: Turn): Promise<Settings> {
  const now = await settings()
  if (!now.on || now.machine !== machine) throw new No(off)
  if (turn !== number)
    throw new No("The person changed what agents may do in their Chrome meanwhile. Look again.")
  return now
}
/** Where the agent's tab is, if it may be used there. */
async function place(of: Turn): Promise<Place> {
  const now = await still(of)
  const tab = await tabOf(of.agent)
  const url = URL.parse(tab.url || tab.pendingUrl || "about:blank")
  const no = url ? never(url, own()) : "That page has no address."
  if (no || !url) throw new No(no ?? "")
  const site = siteOf(url)
  const reach = reachOf(now, site, of.alone)
  await coming
  if ((await homes()).includes(site)) {
    await chrome.tabs.update(tab.id!, { url: "about:blank" }).catch(() => {})
    throw new No(
      `${site} is at an address at home or at work, and is not for agents. Where this Chrome goes through a proxy or a company's network every site can look like that: tell the person so if it is a public one.`,
    )
  }
  if (!reach)
    throw new No(
      `The page went on to ${site}, which is not on the person's list for their own Chrome, so you see nothing of it. Open that site with browser_open if you need it: they are asked then.`,
    )
  return { id: tab.id!, origin: url.origin, site, reach }
}
/** Calls the hands in that page, if it is still at that site as they come there. */
async function hand<K extends keyof Hands>(
  { id, origin }: Place,
  name: K,
  ...args: Parameters<Hands[K]>
): Promise<ReturnType<Hands[K]>> {
  const target = { tabId: id }
  await chrome.scripting.executeScript({ target, files: ["hands.js"] }).catch((error: unknown) => {
    // Chrome's own page stands there, as where a site did not answer.
    console.warn("no hands there:", error)
    throw new No("The page did not open in the person's Chrome. Look at the address, or try again.")
  })
  const [done] = await chrome.scripting.executeScript({
    target,
    func: (called: string, given: unknown[], at: string) =>
      location.origin === at
        ? {
            value: (
              globalThis as unknown as {
                __throneHands: Record<string, (...all: unknown[]) => unknown>
              }
            ).__throneHands[called]!(...given),
          }
        : { moved: true },
    args: [name as string, args as unknown[], origin] as [string, unknown[], string],
  })
  const got = done?.result as { value?: unknown; moved?: true } | null | undefined
  if (!got) throw new No("The page could not be read.")
  if (got.moved) throw new No("The page went on to another one meanwhile. Read it again.")
  return got.value as ReturnType<Hands[K]>
}
/** A frame around the page that says who does what there, for as long as they are at it. */
async function frame({ id }: Place, title: string, what: string): Promise<void> {
  await chrome.scripting
    .executeScript({
      target: { tabId: id },
      func: (words: string) => {
        const held = globalThis as unknown as {
          __throneFrame?: { box: HTMLElement; say: HTMLElement; late: number }
        }
        let { __throneFrame: now } = held
        if (!now) {
          const box = document.createElement("div")
          const root = box.attachShadow({ mode: "closed" })
          const line = document.createElement("div")
          line.style.cssText =
            "position:fixed;inset:0;box-sizing:border-box;border:4px solid #c8641e;pointer-events:none;z-index:2147483647"
          const say = document.createElement("div")
          say.style.cssText =
            "position:fixed;left:50%;bottom:12px;transform:translateX(-50%);max-width:80vw;padding:6px 14px;border-radius:16px;background:#162c38;color:#f1d6a8;font:13px/1.4 system-ui,sans-serif;pointer-events:none;z-index:2147483647;white-space:nowrap;overflow:hidden;text-overflow:ellipsis"
          root.append(line, say)
          now = held.__throneFrame = { box, say, late: 0 }
        }
        now.say.textContent = words
        if (!now.box.isConnected) document.documentElement.append(now.box)
        clearTimeout(now.late)
        const { box } = now
        now.late = setTimeout(() => box.remove(), 6000) as unknown as number
      },
      args: [`Throne: ${title} ${what}`],
    })
    .catch(() => {})
}
let logging: Promise<unknown> = Promise.resolve()
const note = (did: Did) =>
  (logging = logging.then(async () =>
    chrome.storage.local.set({ log: [did, ...(await log())].slice(0, 300) }),
  ))

async function settle(id: number, first: number): Promise<void> {
  await new Promise((done) => setTimeout(done, first))
  for (const over = Date.now() + 10_000; Date.now() < over;) {
    if ((await chrome.tabs.get(id)).status === "complete") break
    await new Promise((done) => setTimeout(done, 120))
  }
  await new Promise((done) => setTimeout(done, 250))
}
const theirs =
  "Say what is needed, ask them to do it in that tab, which is in the group Throne of their Chrome, and end your turn."

async function answer(asked: Asked, from: string): Promise<unknown> {
  const now = await settings()
  if (asked.do === "hello") {
    const mine = now.machine === asked.machine
    // Somebody has to say yes to an account first, in the extension's own window.
    if (!mine)
      await session.set({
        offer: { machine: asked.machine, account: String(asked.account).slice(0, 100), from },
      })
    return { version: chrome.runtime.getManifest().version, connected: mine, on: mine && now.on }
  }
  const { agent } = asked
  const title = asked.title.replaceAll(/\s+/g, " ").slice(0, 60) || "An agent"
  const alone = asked.alone !== false
  const of: Turn = { agent, alone, machine: asked.machine, number: turn }
  await still(of)
  const says = (site: string, what: string) => note({ at: Date.now(), agent: title, site, what })
  const seen = async (did: string): Promise<Answer> => {
    const at = await place(of)
    await frame(at, title, did)
    const { text } = await hand(at, "read", true)
    await still(of)
    const how = at.reach === "read" ? "where you may only read" : "signed in as they are there"
    return { says: `${at.site} in the person's own Chrome, ${how}.`, page: text }
  }
  try {
    if (asked.do === "open") {
      const url = URL.parse(
        /^[a-z][a-z\d+.-]*:(?!\d)/i.test(asked.url) ? asked.url : `https://${asked.url}`,
      )
      if (!url) throw new No("That is no address.")
      const no = never(url, own())
      if (no) throw new No(no)
      const site = siteOf(url)
      let turned = of
      if (!reachOf(now, site, alone)) {
        if (alone)
          throw new No(
            `${site} is not on the person's list for their own Chrome, and what you are at was not begun by them, so they aren't asked for it now. Tell them with ask_user what you need it for.`,
          )
        await ask(site, agent, title)
        // The person's yes is a change as well.
        turned = { ...of, number: turn }
        if (!reachOf(await still(turned), site, alone))
          throw new No(
            `The person didn't put ${site} on the list for their own Chrome. Ask them, or do without it.`,
          )
      }
      await still(turned)
      const all = await tabs()
      const mine = await ours(all[agent])
      // Beside what the person is at, never in front of it.
      const tab = mine
        ? await chrome.tabs.update(mine.id!, { url: url.href })
        : await chrome.tabs.create({ url: url.href, active: false })
      if (!mine) {
        await group(tab)
        await session.set({ tabs: { ...(await tabs()), [agent]: tab.id! } })
      }
      void says(site, `opened ${url.pathname.slice(0, 100)}`)
      await settle(tab.id!, 400)
      Object.assign(of, { number: turned.number })
      return await seen("opened this page")
    }
    if (asked.do === "read") {
      const at = await place(of)
      void says(at.site, "read the page")
      return await seen("reads this page")
    }
    const at = await place(of)
    const what = (await hand(at, "what", asked.ref)) as What | null
    if (!what) return { says: "That isn't on the page any more. Read it again." }
    if (what.theirs === "file") return { says: `Only the person gives files. ${theirs}` }
    if (asked.do === "press" && at.reach === "read") {
      // A link to another page of the site is reading on; what a press would do beside is not done.
      const to = URL.parse((await hand(at, "leads", asked.ref)) ?? "")
      if (!to || to.origin !== at.origin)
        return {
          says: `The person lets you only read ${at.site}: you can follow its links to its own pages, and press or type nothing.`,
        }
      await still(of)
      await chrome.tabs.update(at.id, { url: to.href })
      void says(at.site, `followed "${what.label.slice(0, 80)}"`)
    } else if (at.reach === "read" && alone && now.sites[at.site] === "act")
      return {
        says: `You may only read ${at.site} now, as neither the person nor their answer began what you are at. Tell them with ask_user what you would do there, and end your turn.`,
      }
    else if (at.reach === "read")
      return {
        says: `The person lets you only read ${at.site}. Tell them so in one sentence if more is needed: they can change that in Throne's extension.`,
      }
    else if (asked.do === "press") {
      await frame(at, title, `presses "${what.label.slice(0, 60)}"`)
      await still(of)
      void says(at.site, `pressed "${what.label.slice(0, 80)}"`)
      const there = await place(of)
      acting.add(agent)
      await hand(there, "press", asked.ref)
    } else {
      if (what.theirs === "secret")
        return { says: `Only the person types passwords, codes and card numbers. ${theirs}` }
      await frame(at, title, `types into "${what.label.slice(0, 60)}"`)
      await still(of)
      void says(at.site, `typed "${asked.text.slice(0, 80)}" into "${what.label.slice(0, 60)}"`)
      const there = await place(of)
      const did =
        what.takes === "choice"
          ? await hand(there, "choose", asked.ref, asked.text)
          : await hand(there, "write", asked.ref, asked.text)
      if (!did) return { says: "That could not be typed there." }
      if (asked.enter) {
        await still(of)
        const there = await place(of)
        acting.add(agent)
        await hand(there, "enter", asked.ref)
      }
    }
    // It may have opened a window, which is the agent's tab then.
    await settle(
      (await tabOf(agent)).id!,
      asked.do === "press" || (asked.do === "type" && asked.enter) ? 500 : 100,
    )
    return await seen(asked.do === "press" ? "pressed something here" : "typed here")
  } finally {
    acting.delete(agent)
  }
}
chrome.runtime.onMessageExternal.addListener((asked, from, reply) => {
  // Chrome lets in the pages at the addresses that the manifest names. A frame inside one is no such
  // page, nor is one that is only kept there: an agent's own page at Throne's address has the origin
  // "null", as it is shut off from the site.
  if (from.frameId !== 0 || !from.origin || !origins().includes(from.origin)) return undefined
  answer(asked as Asked, from.origin).then(
    (value) => reply({ value }),
    (error: unknown) => {
      if (!(error instanceof No)) console.warn("it did not work:", error)
      reply({
        error: error instanceof No ? error.message : "That did not work in the person's Chrome.",
      })
    },
  )
  return true
})
