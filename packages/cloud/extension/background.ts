import { bridge } from "./bridge.ts"
// The person's own Chrome for their agents in Throne. Throne's page asks, and only that page can
// (externally_connectable), for the account that the person said yes to. What holds whatever is asked
// is in rules.ts, and is looked at right before each step: on at all, a tab of the group "Throne", a
// site of the person's list. The page is done to by hands.ts, which types no password, code or card
// number and gives no file.
import type { Answer } from "../src/browser/browser.ts"
import type { Hands, What } from "../src/browser/hands.ts"
import { type Did, forNow, granted, log, lost, origins, own, settings } from "./kept.ts"
import {
  atHome,
  cardIn,
  careful,
  never,
  type Reach,
  reachOf,
  type Settings,
  siteOf,
} from "./rules.ts"

/** What Throne's page asks: `agent` is its address there, and `title` what its person calls it. */
type Asked = { readonly machine: string; readonly account: string } & (
  | { readonly do: "hello" }
  // `alone`: neither the person nor their answer began what it is at. Unsaid, it is taken for that.
  // `from`: the first number for what is new on a page, as no two pages of any Chrome have the same.
  | ({
      readonly agent: string
      readonly title: string
      readonly alone?: boolean
      readonly from?: number
    } & (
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
// A page that broke out of its own would else reach the list from what runs beside it.
void chrome.storage.local.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" })

// ---- stopped at once -----------------------------------------------------------------------------

/** It changes with whatever the person changes: what was begun before asks and does nothing more. */
let turn = 0
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local" || !changes.settings) return
  turn++
  const now = changes.settings.newValue as Settings | undefined
  if (asking && (!now?.on || now.machine !== asking.machine)) asking.said.resolve()
  void show()
})
/** How many are at something just now: the button says so in every tab, not only in the one they are at. */
let busy = 0
const show = async () => {
  const { on } = await settings()
  await chrome.action.setBadgeText({ text: on ? (busy > 0 ? "now" : "on") : "" })
  await chrome.action.setBadgeBackgroundColor({ color: busy > 0 ? "#b3123a" : "#c8641e" })
  if (!on) await letGo()
}
/** The tabs stay, and are the person's alone again. */
async function letGo(): Promise<void> {
  const groups = await forNow<number[]>("groups", [])
  await session.remove("given")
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
chrome.permissions.onAdded.addListener(() => {
  listen()
  void granted()
})
// Taken back in Chrome's own settings: what was begun looks again, and the list is true.
chrome.permissions.onRemoved.addListener(() => {
  turn++
  void lost()
})
// Chrome's start and an update begin with a button that says nothing.
chrome.runtime.onStartup.addListener(() => void show())
chrome.runtime.onInstalled.addListener(() => void show())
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
function tabOf(agent: string, alone = false): Promise<chrome.Tab> {
  return navigator.locks.request("claim-tab", () => claim(agent, alone))
}
async function claim(agent: string, alone: boolean): Promise<chrome.Tab> {
  const mine = await ours((await tabs())[agent])
  if (mine) return mine
  // What the person gives is for whom they have at something, and not for whoever comes first.
  const given = alone ? undefined : await ours(await forNow<number | undefined>("given", undefined))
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
type Came = Readonly<Record<string, { readonly site: string; readonly ip: string }>>
/** Sites that were at home once, by their names, and those seen on the net: a page can come without an address. */
const seenAt = (where: "homes" | "nets") => forNow<ReadonlyArray<string>>(where, [])
let coming: Promise<unknown> = Promise.resolve()
const comes = (id: number, how: Came[string] | undefined) =>
  (coming = coming.then(async () => {
    const { [id]: _, ...others } = await forNow<Came>("came", {})
    await session.set({ came: how ? { ...others, [id]: how } : others })
    if (!how) return
    const where = atHome(how.ip) && how.ip !== PLAYED ? "homes" : "nets"
    const known = await seenAt(where)
    if (!known.includes(how.site)) await session.set({ [where]: [...known, how.site].slice(-500) })
  }))
// Another page is on its way: where the one before came from says nothing of it.
const leaves = ({ tabId }: chrome.webRequest.Request) => void comes(tabId, undefined)
const arrives = ({ tabId, url, ip }: chrome.webRequest.Request) =>
  void comes(tabId, ip === undefined ? undefined : { site: siteOf(new URL(url)), ip })
/**
 * Chrome lets go of these two where no site is allowed yet, and doesn't take them up again as one is; it
 * may still count them as there, so they are taken off first.
 */
function listen(): void {
  for (const [heard, hear] of [
    [chrome.webRequest.onBeforeRequest, leaves],
    [chrome.webRequest.onResponseStarted, arrives],
  ] as const) {
    heard.removeListener(hear)
    heard.addListener(hear, { urls: ["http://*/*", "https://*/*"], types: ["main_frame"] })
  }
}
listen()
/** Whether that site's page in the tab came from the net; undefined where Chrome doesn't say. */
async function onNet(id: number, site: string): Promise<boolean | undefined> {
  await coming
  if ((await seenAt("homes")).includes(site)) return false
  const came = (await forNow<Came>("came", {}))[id]
  return came?.site === site || (await seenAt("nets")).includes(site) || undefined
}
chrome.tabs.onRemoved.addListener((id) => void comes(id, undefined))
/** An address that a test's sites are at; none in what is given to anybody. */
declare const PLAYED: string

// ---- which sites -------------------------------------------------------------------------------------

/** The one that the person is asked for now. There is one window at a time, or one could press them to a yes. */
let asking:
  | {
      readonly site: string
      readonly request: string
      readonly machine: string
      readonly window?: number
      readonly said: { resolve: () => void }
    }
  | undefined
const pauseMs = 5 * 60_000
/** The person is asked for a site that is on no list, in a window of this extension's own. */
async function ask(site: string, agent: string, title: string, machine: string): Promise<void> {
  if (careful(site))
    throw new No(
      `${site} is a place for sign-ins, mail or money: the person has to type it into the list of Throne's extension themselves. Tell them so in one sentence, or do without it.`,
    )
  // Who was told no asks for nothing else for a while, by whatever name.
  const no = await forNow<Record<string, number>>("no", {})
  if ((no[agent] ?? 0) > Date.now() - pauseMs) return
  // The window may be there from before this worker began: then nobody waits for its answer here.
  const held = await forNow<{ site: string; window: number } | undefined>("asking", undefined)
  const open = held && (await chrome.windows.get(held.window).catch(() => undefined))
  if (asking || open)
    throw new No(
      `The person is being asked for ${asking?.site ?? held?.site} just now. Do something else, or end your turn.`,
    )
  const said = Promise.withResolvers<void>()
  const request = crypto.randomUUID()
  const expires = Date.now() + 90_000
  asking = { site, said, machine, request }
  try {
    const of = new URLSearchParams({ site, agent: title, request })
    const { id } = await chrome.windows.create({
      url: `allow.html?${of}`,
      type: "popup",
      width: 440,
      height: 330,
      focused: true,
    })
    asking = { site, said, machine, request, ...(id === undefined ? {} : { window: id }) }
    if (id !== undefined)
      await session.set({ asking: { site, window: id, machine, request, expires } })
    await Promise.race([said.promise, new Promise((done) => setTimeout(done, 90_000))])
    listen()
    if (!Object.hasOwn((await settings()).sites, site))
      await session.set({ no: { ...(await forNow("no", {})), [agent]: Date.now() } })
  } finally {
    const window = asking.window
    await session.remove("asking")
    if (window !== undefined) await chrome.windows.remove(window).catch(() => {})
    asking = undefined
  }
}
chrome.windows.onRemoved.addListener((id) => {
  // Chrome's own question may still stand: its answer comes to the worker (kept.ts, `granted`).
  if (asking?.window === id) setTimeout(() => asking?.window === id && asking.said.resolve(), 3000)
})
// Only this extension's own window says it, and it has put the site on the list itself.
chrome.runtime.onMessage.addListener((said, from) => {
  const { answered, request } = said as { answered?: string; request?: string }
  if (from.id === chrome.runtime.id && request === asking?.request && answered === asking?.site)
    asking?.said.resolve()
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
/**
 * Where the agent's tab is, if it may be used there. `fresh`: it was opened just now, by its address
 * alone, so that it can be had once more. After a press that could order something twice, and in a tab
 * that the person gave it would take away what they wrote.
 */
async function place(of: Turn, fresh = false): Promise<Place> {
  const now = await still(of)
  const tab = await tabOf(of.agent, of.alone)
  // Chrome tells the address of a page only where this extension may be.
  const url = tab.url ? URL.parse(tab.url) : null
  if (!url)
    throw new No(
      "The page went on to a site that is not on the person's list for their own Chrome, so you see nothing of it. Open that site with browser_open if you need it: they are asked then.",
    )
  const no = never(url, own())
  if (no) throw new No(no)
  const site = siteOf(url)
  const reach = reachOf(now, site, of.alone)
  if (!reach)
    throw new No(
      `The page went on to ${site}, which is not on the person's list for their own Chrome, so you see nothing of it. Open that site with browser_open if you need it: they are asked then.`,
    )
  let net = await onNet(tab.id!, site)
  if (net === undefined && fresh) {
    // From Chrome's cache, or from what the site keeps in the browser: then Chrome names no address.
    await chrome.tabs.reload(tab.id!, { bypassCache: true })
    await settle(tab.id!, 400)
    net = await onNet(tab.id!, site)
  }
  if (net === false) {
    await chrome.tabs.update(tab.id!, { url: "about:blank" }).catch(() => {})
    throw new No(
      `${site} is at an address at home or at work, and is not for agents. Where this Chrome goes through a proxy or a company's network every site can look like that: tell the person so if it is a public one.`,
    )
  }
  if (net === undefined && !(await loaded(tab.id!))) throw new No(notOpen)
  if (net === undefined)
    throw new No(
      `Chrome doesn't say which address ${site} came from, so it can't be told from one at home or at work, and you see nothing of it. ${fresh ? "A proxy or a VPN can be the cause: tell the person so." : "Open it with browser_open to have it anew."}`,
    )
  return { id: tab.id!, origin: url.origin, site, reach }
}
const notOpen = "The page did not open in the person's Chrome. Look at the address, or try again."
/** Whether a page stands there, and not Chrome's own that says why there is none. */
const loaded = (id: number) =>
  chrome.scripting
    .executeScript({ target: { tabId: id }, func: () => true })
    .then(() => true)
    .catch(() => false)
/** The same page still, where the agent may still act, right before it does. */
async function again(of: Turn, at: Place): Promise<Place> {
  const now = await place(of)
  if (now.id !== at.id || now.origin !== at.origin)
    throw new No("The page went on to another one meanwhile. Read it again.")
  if (now.reach !== "act") throw new No(`You may only read ${now.site} now.`)
  return now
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
    throw new No(notOpen)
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
/** A press or what was typed is kept each time it is done, but where it was done again at once. */
const acts = ({ what }: Did) => /^(pressed|typed|followed) /.test(what)
/** Reading a page changes nothing, and is counted apart: it can push no deed out. */
const reads = ({ what }: Did) => what === "read the page"
const note = (did: Did) =>
  (logging = logging.then(async () => {
    const kept = await log()
    // Reading the same over and over, or two pages in turns, would fill the list: what was read or
    // opened is there once since the last press or typing.
    const acted = kept.findIndex(acts)
    const since = acts(did) ? 1 : acted < 0 ? kept.length : acted
    const rest = kept.filter(
      (one, at) =>
        at >= since || one.agent !== did.agent || one.site !== did.site || one.what !== did.what,
    )
    let read = 0
    let done = 0
    await chrome.storage.local.set({
      log: [did, ...rest].filter((one) => (reads(one) ? ++read <= 100 : ++done <= 300)),
    })
  }))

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

async function answer(asked: Asked, from: string, tabId?: number): Promise<unknown> {
  const now = await settings()
  if (asked.do === "hello") {
    const mine = now.machine === asked.machine
    if (mine && tabId !== undefined) await session.set({ thronePage: { id: tabId, origin: from } })
    // Somebody has to say yes to an account first, in the extension's own window.
    if (!mine)
      await session.set({
        offer: { machine: asked.machine, account: String(asked.account).slice(0, 100), from },
      })
    return {
      panel: true,
      version: chrome.runtime.getManifest().version,
      connected: mine,
      on: mine && now.on,
    }
  }
  const { agent } = asked
  const title = asked.title.replaceAll(/\s+/g, " ").slice(0, 60) || "An agent"
  const alone = asked.alone !== false
  const of: Turn = { agent, alone, machine: asked.machine, number: turn }
  await still(of)
  const says = (site: string, what: string) => note({ at: Date.now(), agent: title, site, what })
  const seen = async (did: string, fresh = false): Promise<Answer & { next?: number }> => {
    const at = await place(of, fresh)
    await frame(at, title, did)
    const { text, next } = await hand(at, "read", true, Number(asked.from) || 1)
    await still(of)
    const how = at.reach === "read" ? "where you may only read" : "signed in as they are there"
    return { says: `${at.site} in the person's own Chrome, ${how}.`, page: text, next }
  }
  busy++
  void show()
  try {
    let fresh = false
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
        await ask(site, agent, title, asked.machine)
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
      return await seen("opened this page", true)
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
      fresh = true
    } else if (at.reach === "read" && alone && now.sites[at.site] === "act")
      return {
        says: `You may only read ${at.site} now, as neither the person's word nor an answer of theirs lets you act there in what you are at. Tell them with ask_user what you would do there, and end your turn.`,
      }
    else if (at.reach === "read")
      return {
        says: `The person lets you only read ${at.site}. Tell them so in one sentence if more is needed: they can change that in Throne's extension.`,
      }
    else if (asked.do === "press") {
      await frame(at, title, `presses "${what.label.slice(0, 60)}"`)
      await still(of)
      void says(at.site, `pressed "${what.label.slice(0, 80)}"`)
      const there = await again(of, at)
      acting.add(agent)
      await hand(there, "press", asked.ref)
    } else {
      if (what.theirs === "secret" || cardIn(asked.text))
        return { says: `Only the person types passwords, codes and card numbers. ${theirs}` }
      await frame(at, title, `types into "${what.label.slice(0, 60)}"`)
      await still(of)
      void says(at.site, `typed "${asked.text.slice(0, 80)}" into "${what.label.slice(0, 60)}"`)
      const there = await again(of, at)
      const did =
        what.takes === "choice"
          ? await hand(there, "choose", asked.ref, asked.text)
          : await hand(there, "write", asked.ref, asked.text)
      if (!did) return { says: "That could not be typed there." }
      if (asked.enter) {
        await still(of)
        const there = await again(of, at)
        acting.add(agent)
        await hand(there, "enter", asked.ref)
      }
    }
    // It may have opened a window, which is the agent's tab then.
    await settle(
      (await tabOf(agent, alone)).id!,
      asked.do === "press" || (asked.do === "type" && asked.enter) ? 500 : 100,
    )
    return await seen(asked.do === "press" ? "pressed something here" : "typed here", fresh)
  } finally {
    busy--
    void show()
    acting.delete(agent)
  }
}
const showPanel = bridge(ours, tabs)
chrome.runtime.onMessageExternal.addListener((asked, from, reply) => {
  // Chrome lets in the pages at the addresses that the manifest names. A frame inside one is no such
  // page, nor is one that is only kept there: an agent's own page at Throne's address has the origin
  // "null", as it is shut off from the site.
  if (from.frameId !== 0 || !from.origin || !origins().includes(from.origin)) return undefined
  const msg = asked as { do: string; machine: string; agent: string }
  if (msg.do === "show" && from.tab) {
    showPanel(from.tab.windowId, msg.agent, msg.machine)
    reply({})
    return
  }
  answer(asked as Asked, from.origin, from.tab?.id).then(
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
