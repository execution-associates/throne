// The extension's own window: what agents may do in this browser is said here, and nowhere else.
import { change, forNow, grant, listedOnly, log, own, settings, tidy } from "./kept.ts"
import { careful, never, type Reach, siteOf, typedSite } from "./rules.ts"

const at = <A extends HTMLElement>(id: string) => document.getElementById(id) as A
/** By the person's own hand alone. */
const pressed = (id: string, work: () => Promise<unknown>) =>
  at(id).addEventListener("click", (event) => {
    if (event.isTrusted) void work().then(draw)
  })
const [tab] = await chrome.tabs.query({ active: true, currentWindow: true })
const url = URL.parse(tab?.url ?? "")
const site = url && never(url, own()) === undefined ? siteOf(url) : undefined
interface Offer {
  readonly machine: string
  readonly account: string
  readonly from: string
}

const row = (
  text: string,
  ...buttons: ReadonlyArray<readonly [string, () => Promise<unknown>]>
) => {
  const item = document.createElement("li")
  item.className = "row"
  const words = document.createElement("span")
  words.className = "wide"
  words.textContent = text
  item.append(
    words,
    ...buttons.map(([label, work]) => {
      const button = document.createElement("button")
      button.textContent = label
      button.addEventListener("click", (event) => event.isTrusted && void work().then(draw))
      return button
    }),
  )
  return item
}

/** The account that the window names: a press is for that one, whoever is offered by then. */
let shown: Offer | undefined
/** A tick that says how it is. */
const tick = (label: string, on: boolean, work: (on: boolean) => Promise<unknown>) => {
  const line = document.createElement("label")
  line.className = "small"
  const box = document.createElement("input")
  box.type = "checkbox"
  box.checked = on
  box.addEventListener("click", (event) => {
    if (event.isTrusted) void work(box.checked).then(draw)
    else event.preventDefault()
  })
  line.append(box, label)
  return line
}
async function draw(): Promise<void> {
  const now = await settings()
  const offer = await forNow<Offer | undefined>("offer", undefined)
  shown = offer
  const groups = await forNow<number[]>("groups", [])
  const connected = now.machine !== undefined
  at("state").textContent = !connected
    ? offer
      ? "Nobody's agents can use this browser."
      : "Open Throne in this browser and sign in. Then you can let your agents use it."
    : now.on
      ? `The agents of ${now.account} can use the tabs of the group Throne here.`
      : `Off. The agents of ${now.account} can't do anything here.`
  const other = offer !== undefined && offer.machine !== now.machine
  at("connect").hidden = !other
  if (other)
    at("connect").textContent =
      `${connected ? "Change to" : "Let"} the agents of ${offer.account}${connected ? "" : " use this browser"}`
  at("stop").hidden = !now.on
  at("start").hidden = now.on || !connected
  at("all").hidden = !connected
  const shared = tab !== undefined && groups.includes(tab.groupId)
  at("here").hidden = !connected || !now.on || site === undefined
  if (site !== undefined) {
    const reach = now.sites[site]
    at("tab").textContent =
      `${site}: ${reach === "act" ? "agents may act here" : reach === "read" ? "agents may only read here" : now.limited ? "not on the list" : "agents may act here, as on any site"}. ${shared ? "This tab is in the group Throne." : "Agents don't see this tab."}`
    at("share").textContent = shared ? "Take this tab back" : "Give it to your agents"
    for (const id of ["add-read", "add-act"]) at(id).hidden = careful(site)
  }
  at<HTMLInputElement>("limited").checked = now.limited
  at("limit-says").textContent = now.limited
    ? "Only these sites."
    : "Off: at your word agents may open any site in the group Throne and act there, signed in as you are."
  at("sites").replaceChildren(
    ...Object.entries(now.sites)
      .toSorted(([a], [b]) => a.localeCompare(b))
      .map(([name, reach]) => {
        const item = row(name, [
          "Remove",
          async () => {
            const now = await settings()
            const { [name]: _, ...sites } = now.sites
            const { [name]: __, ...alone } = now.alone
            await change({ sites, alone })
            await tidy()
          },
        ])
        const ticks = document.createElement("div")
        ticks.className = "ticks"
        ticks.append(
          tick("May act", reach === "act", async (on) => {
            const now = await settings()
            // To act there without them is given once more, if it is to be again.
            const { [name]: _, ...alone } = now.alone
            await change({ sites: { ...now.sites, [name]: on ? "act" : "read" }, alone })
          }),
          ...(reach === "act"
            ? [
                tick("Also without you", now.alone[name] === true, async (on) => {
                  const { [name]: _, ...rest } = (await settings()).alone
                  await change({ alone: on ? { ...rest, [name]: true } : rest })
                }),
              ]
            : []),
        )
        item.append(ticks)
        return item
      }),
  )
  const did = await log()
  at("log").replaceChildren(
    ...(did.length === 0
      ? [row("Nothing yet.")]
      : did.map((one) =>
          row(
            `${new Date(one.at).toLocaleString([], { dateStyle: "short", timeStyle: "short" })}  ${one.agent}, ${one.site}: ${one.what}`,
          ),
        )),
  )
}
const put = (site: string, reach: Reach) => () => grant({ site, reach })

pressed("connect", async () => {
  const offer = await forNow<Offer | undefined>("offer", undefined)
  if (!offer || offer.machine !== shown?.machine) return
  // The list was made for the other account, and what that one did is nobody's to read.
  await navigator.locks.request("chrome-consent", async () => {
    await chrome.storage.session.remove(["wanted", "asking", "given", "tabs", "groups"])
    await chrome.storage.local.set({ log: [] })
    await change({
      machine: offer.machine,
      account: offer.account,
      on: true,
      limited: true,
      sites: {},
      alone: {},
    })
    await tidy()
  })
})
pressed("start", () => change({ on: true }))
pressed("stop", () => change({ on: false }))
pressed("leave", async () => {
  await navigator.locks.request("chrome-consent", async () => {
    await chrome.storage.session.remove(["wanted", "asking"])
    await chrome.storage.local.remove(["log", "settings"])
  })
  await tidy()
})
pressed("share", async () => {
  if (tab?.id === undefined) return
  const groups = await forNow<number[]>("groups", [])
  if (groups.includes(tab.groupId)) return chrome.tabs.ungroup(tab.id)
  const id = await chrome.tabs.group({
    tabIds: tab.id,
    createProperties: { windowId: tab.windowId },
  })
  await chrome.storage.session.set({ groups: [...groups, id], given: tab.id })
  await chrome.tabGroups.update(id, { title: "Throne", color: "orange" })
  Object.assign(tab, { groupId: id })
})
if (site !== undefined) {
  pressed("add-read", put(site, "read"))
  pressed("add-act", put(site, "act"))
}
// By its click: the change that follows is trusted whoever made that.
at("limited").addEventListener("click", (event) => {
  if (!event.isTrusted) return
  void (async () => {
    if (at<HTMLInputElement>("limited").checked) {
      await listedOnly()
    } else await grant({ any: true })
    await draw()
  })()
})
at<HTMLFormElement>("add").addEventListener("submit", (event) => {
  event.preventDefault()
  if (!event.isTrusted) return
  const field = at<HTMLInputElement>("name")
  const name = typedSite(field.value, own())
  at("wrong").textContent = name === undefined ? "That is no site that agents can use." : ""
  if (name === undefined) return
  const reach = (event.submitter as HTMLButtonElement | null)?.value === "act" ? "act" : "read"
  void put(name, reach)().then(() => {
    field.value = ""
    return draw()
  })
})
await draw()
