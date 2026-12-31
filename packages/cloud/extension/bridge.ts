// The site initiates the private connection. Only the packaged panel can send a
// command. Resolve the active tab again at both ends of each round trip.
import { forNow, origins, settings } from "./kept.ts"
const pages = new Set<chrome.Port>()
const pending = new Map<string, { port: chrome.Port; done: (v: unknown) => void }>()
chrome.runtime.onConnectExternal.addListener((port) => {
  const from = port.sender
  if (from?.frameId !== 0 || !from.origin || !origins().includes(from.origin) || !from.tab?.id)
    return
  pages.add(port)
  const changed = (forget = false) =>
    void chrome.runtime.sendMessage({ refresh: true, forget }).catch(() => {})
  changed()
  port.onDisconnect.addListener(() => {
    pages.delete(port)
    changed()
    for (const request of pending.values())
      if (request.port === port) request.done({ state: "closed" })
  })
  port.onMessage.addListener(({ id, result }) => {
    if (id === "reach") {
      changed(result === "locked" || result === "signedOut")
      return
    }
    const request = pending.get(id)
    if (request?.port === port) request.done(result)
  })
})
const request = (port: chrome.Port, agent: string, action: unknown) =>
  new Promise<unknown>((resolve) => {
    const id = crypto.randomUUID()
    const done = (value: unknown) => {
      clearTimeout(timer)
      pending.delete(id)
      resolve(value)
    }
    const timer = setTimeout(() => done({ state: "offline" }), 6000)
    pending.set(id, { port, done })
    try {
      port.postMessage({ id, agent, action })
    } catch {
      done({ state: "closed" })
    }
  })
export function bridge(
  ours: (id: number | undefined) => Promise<chrome.Tab | undefined>,
  tabs: () => Promise<Record<string, number>>,
) {
  const owner = async (id: number) => {
    const tab = await ours(id)
    if (!tab) return
    const agent = Object.entries(await tabs()).find(([, value]) => value === id)?.[0]
    return agent ? { agent, tab } : undefined
  }
  const popup = async (id: number) =>
    chrome.action
      .setPopup({ tabId: id, popup: (await owner(id)) ? "" : "popup.html" })
      .catch(() => {})
  chrome.storage.onChanged.addListener((change, area) => {
    if (area === "session" && change.tabs) {
      for (const map of [change.tabs.oldValue, change.tabs.newValue])
        for (const id of Object.values((map ?? {}) as Record<string, number>)) void popup(id)
    }
  })
  chrome.tabs.onUpdated.addListener((id, change) => {
    // Chrome resets tab-specific action values on a cross-document navigation.
    if (change.groupId !== undefined) void popup(id)
    else if (change.status)
      void tabs().then((all) => {
        if (Object.values(all).includes(id)) void popup(id)
      })
  })
  chrome.action.onClicked.addListener(
    (tab) => void chrome.sidePanel.open({ windowId: tab.windowId }),
  )
  async function handle({
    tabId,
    agent,
    action,
  }: {
    tabId: number
    agent?: string
    action?: { do: string }
  }) {
    const now = await settings()
    const found = await owner(tabId)
    if (!found?.tab.active || !now.on || !now.machine || (agent && agent !== found.agent))
      return { state: "empty" }
    const port = [...pages].find((one) => one.name === now.machine)
    if (action?.do === "full") {
      const tab = port?.sender?.tab
      if (tab?.id) {
        await chrome.tabs.update(tab.id, { active: true })
        await chrome.windows.update(tab.windowId, { focused: true })
      } else {
        const last = await forNow<{ id: number; origin: string } | undefined>(
          "thronePage",
          undefined,
        )
        const there = last && (await chrome.tabs.get(last.id).catch(() => undefined))
        if (there) {
          await chrome.tabs.update(last!.id, { active: true })
          await chrome.windows.update(there.windowId, { focused: true })
        } else
          await chrome.tabs.create({
            url: last && origins().includes(last.origin) ? last.origin : origins()[0]!,
            active: true,
          })
      }
      return
    }
    if (!port) {
      const last = await forNow<{ id: number } | undefined>("thronePage", undefined)
      return {
        state:
          last && (await chrome.tabs.get(last.id).catch(() => undefined)) ? "offline" : "closed",
      }
    }
    const result = await request(port, found.agent, action)
    const current = await owner(tabId),
      latest = await settings()
    if (
      !current?.tab.active ||
      current.agent !== found.agent ||
      !latest.on ||
      latest.machine !== now.machine ||
      !pages.has(port)
    )
      return { state: "empty" }
    if (result && typeof result === "object" && "state" in result && result.state === "chat")
      return { ...result, machine: now.machine }
    return result
  }
  chrome.runtime.onMessage.addListener((what, from, reply) => {
    if (from.id !== chrome.runtime.id || from.url !== chrome.runtime.getURL("panel.html")) return
    handle(what as Parameters<typeof handle>[0]).then(reply, () => reply({ state: "offline" }))
    return true
  })
  return (windowId: number, agent: string, machine: string) => {
    // Chrome requires the call itself in the click's turn.
    const opened = chrome.sidePanel.open({ windowId })
    void opened
      .then(async () => {
        const id = (await tabs())[agent]
        if (id && (await settings()).machine === machine && (await ours(id))?.windowId === windowId)
          await chrome.tabs.update(id, { active: true })
      })
      .catch(() => {})
  }
}
