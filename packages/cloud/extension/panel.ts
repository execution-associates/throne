import type { Settings } from "./rules.ts"
import { change } from "./kept.ts"
interface Question {
  id: string
  question: string
  why?: string
  detail?: string
  options: { id: string; label: string; grants?: boolean }[]
  other: boolean
  full: boolean
}
interface Chat {
  state: "chat"
  machine: string
  agent: string
  title: string
  working: boolean
  lines: { kind: string; text: string }[]
  asks: Question[]
  others: boolean
  always: boolean
}
const messages = {
  empty: "No agent is using this tab.",
  closed: "The Throne tab is closed.",
  offline: "Throne is unavailable.",
  locked: "Throne is locked.",
  signedOut: "You’re signed out of Throne.",
  ended: "This agent has finished.",
}
type Result = Chat | { state: keyof typeof messages } | { ok: boolean }
const el = <T extends HTMLElement = HTMLElement>(selector: string) =>
  document.querySelector<T>(selector)!
const log = el("#log"),
  asks = el("#asks"),
  box = el<HTMLTextAreaElement>("#compose textarea"),
  allow = el<HTMLInputElement>("#allow"),
  always = el<HTMLInputElement>("#always")
let windowId: number | undefined
let generation = 0,
  tabId: number | undefined,
  agent: string | undefined,
  signature = "",
  sending = false
let timer: ReturnType<typeof setTimeout> | undefined
// Only this panel holds drafts. The worker supplies the account after rechecking
// the tab assignment. Never restore from the tab id or the agent name alone.
const drafts = new Map<number, { machine: string; agent: string; text: string }>()
let machine: string | undefined
box.addEventListener("input", () => {
  if (!tabId || !agent || !machine) return
  if (box.value) drafts.set(tabId, { machine, agent, text: box.value })
  else drafts.delete(tabId)
})
chrome.tabs.onRemoved.addListener((id) => drafts.delete(id))
function clear(state?: keyof typeof messages) {
  if (state === "locked" || state === "signedOut") drafts.clear()
  machine = undefined
  agent = undefined
  signature = ""
  sending = false
  box.value = ""
  always.checked = allow.checked = false
  log.replaceChildren()
  asks.replaceChildren()
  for (const id of ["h1", "#status", "#error"]) el(id).textContent = ""
  el("main").hidden = true
  el("#blank").hidden = false
  el("#notice").textContent = state ? messages[state] : ""
  el("#open").hidden = !state || state === "empty"
}
const button = (label: string, run: () => void) => {
  const node = document.createElement("button")
  node.textContent = label
  node.onclick = run
  return node
}
function question(one: Question, others: boolean) {
  const card = document.createElement("article")
  for (const text of [one.question, one.why, one.detail])
    if (text) {
      const p = document.createElement("p")
      p.textContent = text
      card.append(p)
    }
  if (one.full) {
    card.append(button("Answer in Throne", full))
    return card
  }
  const tick = document.createElement("input")
  tick.type = "checkbox"
  if (others) {
    const label = document.createElement("label")
    label.append(tick, " Also allow actions in my Chrome for marked answers")
    card.append(label)
  }
  for (const option of one.options)
    card.append(
      button(
        option.label + (others && option.grants ? " · can act in Chrome" : ""),
        () => void send({ do: "answer", ask: one.id, choice: option.id, allow: tick.checked }),
      ),
    )
  if (one.other) {
    const text = document.createElement("textarea")
    text.placeholder = "Your answer"
    text.setAttribute("aria-label", "Your answer")
    card.append(
      text,
      button("Answer", () => {
        if (text.value.trim())
          void send({ do: "answer", ask: one.id, text: text.value, allow: tick.checked })
      }),
    )
  }
  return card
}
function draw(data: Chat) {
  const fresh = agent !== data.agent || machine !== data.machine
  if (fresh) clear()
  agent = data.agent
  machine = data.machine
  if (fresh && tabId) {
    const draft = drafts.get(tabId)
    if (draft && draft.machine === machine && draft.agent === agent) box.value = draft.text
  }
  el("#blank").hidden = true
  el("main").hidden = false
  const status = data.asks.length ? "Waiting for you" : data.working ? "Working" : "Ready"
  if (el("#status").textContent !== status) el("#status").textContent = status
  el("h1").textContent = data.title
  el("#stop").hidden = !data.working
  const follow = fresh || log.scrollHeight - log.scrollTop - log.clientHeight < 40
  data.lines.forEach(({ kind, text }, index) => {
    const old = log.children[index]
    if (old?.className === kind && old.textContent === text) return
    const p = document.createElement("p")
    p.className = kind
    p.textContent = text
    p.setAttribute(
      "aria-label",
      `${kind === "user" ? "You" : kind === "tool" ? "Action" : "Agent"}: ${text}`,
    )
    if (old) old.replaceWith(p)
    else log.append(p)
  })
  while (log.children.length > data.lines.length) log.lastChild!.remove()
  const key = JSON.stringify([data.asks, data.others])
  if (signature !== key) {
    signature = key
    asks.replaceChildren(...data.asks.map((one) => question(one, data.others)))
  }
  if (follow) log.scrollTop = log.scrollHeight
  if (fresh || el("#ticks").hidden === data.others || always.checked !== data.always)
    allow.checked = always.checked = data.always
  el("#ticks").hidden = !data.others
}
async function send(action?: { do: string; [key: string]: unknown }) {
  if (sending || !tabId) return
  clearTimeout(timer)
  const turn = ++generation
  sending = !!action
  const result = (await chrome.runtime
    .sendMessage({ tabId, agent, action })
    .catch(() => undefined)) as Result | undefined
  if (turn !== generation) return
  sending = false
  if (!result) clear("offline")
  else if ("ok" in result) {
    el("#error").textContent = result.ok
      ? ""
      : "That didn’t go through. Check Throne before trying again."
    if (result.ok && action?.do === "send") {
      if (box.value === action.text) {
        drafts.delete(tabId)
        box.value = ""
      }
      allow.checked = always.checked
    }
  } else if (result.state === "chat") draw(result)
  else clear(result.state)
  timer = setTimeout(
    () => void send(),
    action ? 0 : result && "working" in result && result.working ? 800 : 1800,
  )
}
function full() {
  void chrome.runtime.sendMessage({ tabId, agent, action: { do: "full" } })
}
el("#open").onclick = el("#full").onclick = full
el("#stop").onclick = () => void send({ do: "stop" })
el("#take").onclick = () => {
  if (tabId) void chrome.tabs.ungroup(tabId)
}
el("#off").onclick = () => void change({ on: false })
always.onchange = () => {
  allow.checked = always.checked
  void send({ do: "always", allow: always.checked })
}
el("#compose").onsubmit = (event) => {
  event.preventDefault()
  if (box.value.trim())
    void send({ do: "send", text: box.value, allow: !el("#ticks").hidden && allow.checked })
}
box.onkeydown = (event) => {
  if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
    event.preventDefault()
    el<HTMLFormElement>("#compose").requestSubmit()
  }
}
async function follow() {
  clearTimeout(timer)
  const turn = ++generation
  clear()
  tabId = undefined
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true })
  if (generation !== turn) return
  windowId = tab?.windowId
  tabId = tab?.id
  void send()
}
chrome.runtime.onMessage.addListener((message, from) => {
  if (from.id !== chrome.runtime.id) return
  const update = message as { refresh?: boolean; forget?: boolean }
  if (update.forget) drafts.clear()
  if (update.refresh) void follow()
})
chrome.tabs.onActivated.addListener((tab) => {
  if (tab.windowId === windowId || windowId === undefined) void follow()
})
chrome.tabs.onUpdated.addListener((id, change) => {
  if (id === tabId && change.groupId !== undefined) void follow()
})
chrome.storage.onChanged.addListener((change) => {
  if (change.settings) {
    const previous = change.settings.oldValue as Settings | undefined,
      next = change.settings.newValue as Settings | undefined
    if (!next?.on || previous?.machine !== next.machine || previous?.account !== next.account)
      drafts.clear()
  }
  // A new tab in another agent's name must not even blur the composer.
  const assignment = (value: unknown) =>
    Object.entries((value ?? {}) as Record<string, number>).find(([, id]) => id === tabId)?.[0]
  const reassigned =
    change.tabs && assignment(change.tabs.oldValue) !== assignment(change.tabs.newValue)
  if (change.settings || reassigned || change.groups) void follow()
})
window.addEventListener("pagehide", () => {
  generation++
  drafts.clear()
  clearTimeout(timer)
  clear()
})
void follow()
