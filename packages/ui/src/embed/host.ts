// Throne's page inside Claude: an MCP App, in a sandboxed frame beside the
// conversation, that `open_throne` shows (packages/server/src/app-bridge.ts). This
// is its side of the MCP Apps protocol: JSON-RPC over postMessage with Claude.
import type { HostContext } from "./look.ts"
import { viewKey } from "./marker.ts"

/** What `open_throne` answers the page and not the model. */
export interface Opened {
  readonly ticket: string
  readonly path: string
  /** Throne's own address, for links that leave Claude; "" when it has none. */
  readonly origin: string
}

interface Rpc {
  readonly jsonrpc?: string
  readonly id?: number | string
  readonly method?: string
  readonly params?: Record<string, unknown>
  readonly result?: unknown
  readonly error?: { readonly code?: number; readonly message?: string }
}

export interface ToolAnswer {
  readonly isError?: boolean
  readonly content?: ReadonlyArray<{
    readonly type: string
    readonly text?: string
    /** An image's bytes, base64. */
    readonly data?: string
    readonly mimeType?: string
  }>
  readonly structuredContent?: object
  readonly _meta?: Record<string, unknown>
}

const waiting = new Map<number, { ok: (value: unknown) => void; no: (error: Error) => void }>()
let next = 1

const post = (message: Rpc) => window.parent.postMessage({ jsonrpc: "2.0", ...message }, "*")

export const ask = <T>(method: string, params: Record<string, unknown>, limitMs = 60_000) =>
  new Promise<T>((resolve, reject) => {
    const id = next++
    const timer = setTimeout(() => {
      if (waiting.delete(id)) reject(new Error(`${method}: Claude did not answer`))
    }, limitMs)
    waiting.set(id, {
      ok: (value) => (clearTimeout(timer), resolve(value as T)),
      no: (error) => (clearTimeout(timer), reject(error)),
    })
    post({ id, method, params })
  })

/** Opens an address in the person's browser. */
export const openLink = (url: string): void =>
  void ask("ui/open-link", { url }).catch(() => undefined)

/** How tall the page asks to be while it sits in the conversation instead of the side panel. */
const inlineHeight = 640

/** The tools the page itself offers Claude (drive.ts). */
export interface Offered {
  readonly tools: ReadonlyArray<object>
  readonly run: (name: unknown, args: Record<string, unknown>) => Promise<ToolAnswer>
}

/** Greets Claude, and answers with what `open_throne` said. */
export const greet = async (
  offered: Offered,
  /** Told what Claude says of its look, first and at each change. */
  look: (context: HostContext | undefined) => void,
): Promise<Opened | undefined> => {
  const told = Promise.withResolvers<Opened | undefined>()
  window.addEventListener("message", (event) => {
    if (event.source !== window.parent) return
    const message = event.data as Rpc | null
    if (message?.jsonrpc !== "2.0") return
    if (message.method === undefined) {
      const one = waiting.get(Number(message.id))
      waiting.delete(Number(message.id))
      if (message.error) one?.no(new Error(message.error.message ?? "Claude refused"))
      else one?.ok(message.result)
      return
    }
    if (message.method === "ui/notifications/tool-result") {
      const meta = (message.params as ToolAnswer | undefined)?._meta
      told.resolve(meta?.[viewKey] as Opened | undefined)
    }
    if (message.method === "ui/notifications/host-context-changed")
      look(message.params as HostContext | undefined)
    const { id } = message
    if (message.method === "tools/list" && id !== undefined)
      return post({ id, result: { tools: offered.tools } })
    if (message.method === "tools/call" && id !== undefined) {
      const { name, arguments: args } = message.params ?? {}
      void offered.run(name, (args ?? {}) as Record<string, unknown>).then(
        (result) => post({ id, result }),
        (error: unknown) => post({ id, error: { code: -32603, message: String(error) } }),
      )
      return
    }
    // A ping, or word that the page is about to go: nothing here has to be put away.
    if (id !== undefined) post({ id, result: {} })
  })
  const hello = await ask<{ hostContext?: HostContext }>("ui/initialize", {
    protocolVersion: "2026-01-26",
    appInfo: { name: "throne", version: "1" },
    appCapabilities: { tools: {}, availableDisplayModes: ["inline", "fullscreen"] },
  })
  look(hello?.hostContext)
  post({ method: "ui/notifications/initialized", params: {} })
  post({ method: "ui/notifications/size-changed", params: { height: inlineHeight } })
  setTimeout(() => told.resolve(undefined), 20_000)
  return told.promise
}
