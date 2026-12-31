// Keep every credential, raw record and tool input on the signed-in page.
import type { Terminal } from "@throne/protocol"
import type { Ask } from "../domain/chat.ts"
import { chatOfRecords } from "../domain/transcript.ts"
import { emptyLive, foldSdkEvents, onScreen } from "../domain/sdk.ts"
import { alwaysTick, opensChrome } from "../now/OwnChromeLine.ts"
import { remember, remembered } from "../storage.ts"
import { machines } from "../machines/machines.ts"
import { onMachine } from "../domain/machineId.ts"
interface Action {
  do: "send" | "answer" | "stop" | "always"
  text?: string
  ask?: string
  choice?: string
  allow?: boolean
}
interface Query {
  id: string
  agent: string
  action?: Action
}
export interface Port {
  onMessage: { addListener(fn: (query: Query) => void): void }
  onDisconnect: { addListener(fn: () => void): void }
  postMessage(result: unknown): void
  disconnect(): void
}
interface Place {
  id?: string
  ask(path: string, init?: RequestInit): Promise<Response>
}
// HTTP failures on a single machine. Hosted machines also publish reach changes.
const state = (status: number) =>
  status === 401 ? "signedOut" : status === 403 || status === 409 ? "locked" : "offline"
export function servePanel(port: Port, front: Place, machine: string) {
  let gone = false
  const all = machines()
  const access = () => {
    const current = front.id ? all?.get(front.id)?.reach : undefined
    return current?.at === "locked" && current.signedOut ? "signedOut" : current?.at
  }
  let reach = access()
  const unlisten = all?.hear(() => {
    const next = access()
    if (reach !== next) {
      if (next !== "open") document.getElementById("show-panel")?.remove()
      reach = next
      port.postMessage({ id: "reach", result: next })
    }
  })
  port.onDisconnect.addListener(() => {
    gone = true
    unlisten?.()
  })
  async function read({ agent, action }: Query) {
    const check = await front.ask("/api/own-chrome")
    if (!check.ok) return { state: state(check.status) }
    if (((await check.json()) as { machine: string }).machine !== machine)
      return { state: "signedOut" }
    const path = `/api/terminals/${encodeURIComponent(agent)}`
    const get = async <T>(path: string) => {
      const response = await front.ask(path)
      if (!response.ok) throw response
      return (await response.json()) as T
    }
    const [fleet, inbox] = await Promise.all([
      get<{ terminals: Terminal[] }>("/api/fleet"),
      get<{ asks: Ask[] }>("/api/agent-asks"),
    ])
    const term = fleet.terminals.find((one) => one.address === agent && one.live)
    if (!term) return { state: "ended" }
    const key = alwaysTick(front.id ? { ...term, address: onMachine(front.id, agent) } : term)
    const asks = inbox.asks.filter((one) => one.agent?.address === agent && one.state === "open")
    const others = opensChrome(term)
    if (gone) return
    if (action) {
      const post = async (url: string, body: object) => {
        const response = await front.ask(url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        })
        return response.ok ? { ok: true } : { ok: false }
      }
      const tick = others ? `?own_chrome=${action.allow === true ? 2 : 0}` : ""
      switch (action.do) {
        case "always":
          remember(key, action.allow ? "1" : "0")
          return { ok: true }
        case "send":
          return post(`${path}/send${tick}`, { text: action.text })
        case "stop":
          return post(`${path}/interrupt`, {})
        case "answer": {
          const ask = asks.find((one) => one.id === action.ask)
          if (!ask || ask.group || ask.agent?.terminal_only) return { ok: false }
          const option = ask.options.find((one) => one.id === action.choice)
          if (!option && (!ask.allow_other || !action.text)) return { ok: false }
          const lets = others && ask.options.length && !option?.grants ? "?own_chrome=0" : tick
          return post(
            `/api/agent-asks/${encodeURIComponent(ask.id)}/answer${lets}`,
            option ? { choice: option.id } : { other: action.text },
          )
        }
      }
    }
    const working = term.status?.state === "working" || term.status?.state === "blocked"
    const [tail, live] = await Promise.all([
      get<{ records: unknown[] }>(`${path}/transcript?tail=1`),
      working ? get<{ events: unknown[] }>(`${path}/stream`) : undefined,
    ])
    const events = chatOfRecords(tail.records)
    const lines = events.flatMap(({ kind, text, name }) => {
      if (kind === "tool") return [{ kind: "tool", text: name ?? "Tool" }]
      if (kind === "interrupted") return [{ kind: "tool", text: "Stopped" }]
      return text && (kind === "text" || kind === "user") ? [{ kind, text }] : []
    })
    if (live)
      for (const { block, text } of onScreen(
        { ...emptyLive, ...foldSdkEvents(emptyLive, live.events), shown: Infinity },
        events,
      )) {
        if (block.kind === "text") lines.push({ kind: "text", text })
        if (block.kind === "tool") lines.push({ kind: "tool", text: block.name ?? "Tool" })
      }
    return {
      state: "chat",
      agent,
      title: term.title || term.name || agent,
      working,
      others,
      always: remembered(key) === "1",
      lines,
      asks: asks.map(({ id, question, why, options, allow_other, permission, group, agent }) => ({
        id,
        question,
        why,
        detail: permission?.input_preview,
        options: options.map(({ id, label, grants }) => ({ id, label, grants })),
        other: allow_other,
        full: !!group || agent?.terminal_only,
      })),
    }
  }
  port.onMessage.addListener((query) => {
    void read(query)
      .catch((error: unknown) => ({
        state: error instanceof Response ? state(error.status) : "offline",
      }))
      .then((result) => {
        if (gone) return
        const current = access()
        port.postMessage({
          id: query.id,
          result:
            current === "locked" || current === "signedOut"
              ? { state: current }
              : front.id && current !== "open"
                ? { state: "offline" }
                : result,
        })
      })
      .catch(() => {})
  })
}
