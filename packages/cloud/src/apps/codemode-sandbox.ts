// In the place of the server's codemode-sandbox.ts: code mode's code in an isolate of its own
// (code.ts), where a machine has an interpreter in a thread. It is simpler than carrying that
// interpreter along, and Cloudflare keeps the isolates apart, as it does every other's.
import { RpcTarget } from "cloudflare:workers"
import { normalize } from "../../../server/src/gateway/codemode-catalog.ts"
import {
  atOnce,
  bounded,
  callsMost,
  type SandboxResult,
  ToolError,
} from "../../../server/src/gateway/codemode-messages.ts"
import type { sandbox as onMachine } from "../../../server/src/gateway/codemode-sandbox.ts"
import { object, RpcError } from "../../../server/src/gateway/protocol.ts"
import type { Host } from "../jobs/host.ts"
import type { CodeCalls } from "./code.ts"

let host: Pick<Host, "code"> | undefined
/** What starts an isolate. Once, as the machine starts. */
export const codeOn = (one: Pick<Host, "code">): void => {
  host = one
}

class Calls extends RpcTarget implements CodeCalls {
  #answer: (name: string, args: string) => Promise<string>
  constructor(answer: (name: string, args: string) => Promise<string>) {
    super()
    this.#answer = answer
  }
  call(name: string, args: string): Promise<string> {
    return this.#answer(String(name), String(args))
  }
}

let running = 0
export const sandbox: typeof onMachine = async (code, tools, call, timeoutMs = 60_000) => {
  const failure = (error: string): SandboxResult => ({ status: "error", error, logs: [] })
  if (!host) return failure("Sandbox failed")
  if (running >= atOnce) return failure("busy")
  running++
  const over = new AbortController()
  const byName = new Map(tools.map((one) => [one.name, one]))
  let count = 0
  const calls =
    call &&
    new Calls(async (name, args) => {
      const tool = byName.get(name)
      if (over.signal.aborted) throw new Error("Sandbox stopped")
      if (++count > callsMost) return JSON.stringify({ error: "Tool call limit exceeded" })
      try {
        const given = JSON.parse(bounded(args)) as unknown
        if (!tool || given !== object(given))
          return JSON.stringify({ error: "Invalid tool request" })
        const value = await call(tool, given as Record<string, unknown>, over.signal)
        return bounded(JSON.stringify({ value: value ?? null }))
      } catch (error) {
        const said = error instanceof ToolError || error instanceof RpcError
        const large = error instanceof Error && error.message.startsWith("Sandbox message")
        return JSON.stringify({
          error: said || large ? (error as Error).message : "Upstream tool call failed",
        })
      }
    })
  try {
    return JSON.parse(
      bounded(
        await host.code(
          bounded(normalize(code)),
          call ? tools.map((one) => ({ ...one, description: "", inputSchema: {} })) : tools,
          calls ?? null,
          timeoutMs,
        ),
      ),
    ) as SandboxResult
  } catch (error) {
    // The runtime's own words: that it is no JavaScript, or took too much or too long.
    return failure((error instanceof Error ? error.message : "Sandbox failed").slice(0, 2048))
  } finally {
    running--
    over.abort()
  }
}
