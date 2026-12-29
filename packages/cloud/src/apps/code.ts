// Code mode's code in its isolate (host.ts, `code`): what an agent wrote, once, with the tools'
// names to call and nothing else. It has no network, no env and no storage, and a call goes to the
// machine that asked, which looks at who asked and at what they may use.
import "../jobs/alone.ts"
import { WorkerEntrypoint } from "cloudflare:workers"
import { lookupIn } from "../../../server/src/gateway/codemode-catalog.ts"
import type { Definition } from "../../../server/src/gateway/codemode-messages.ts"

export interface CodeCalls {
  /** Answers with JSON: `{value}` or `{error}`. */
  call(name: string, args: string): Promise<string>
}
type Said = Record<"log" | "warn" | "error" | "info" | "debug", (...all: unknown[]) => void>
type Guest = (codemode: object, console: Said) => Promise<unknown>

// Cloudflare's cache is not one isolate's alone.
Object.defineProperty(globalThis, "caches", { value: undefined })

const text = (value: unknown) =>
  typeof value === "string" ? value : (JSON.stringify(value) ?? String(value))

export const codeWorker = (guest: Guest) =>
  class extends WorkerEntrypoint {
    /** What the code came to, as JSON. `calls` is given to code that may call tools, not to a search. */
    async run(tools: ReadonlyArray<Definition>, calls: CodeCalls | null): Promise<string> {
      const logs: string[] = []
      let space = 8192
      const log = (...all: unknown[]) => {
        if (space <= 0 || logs.length >= 100) return
        const line = all.map(text).join(" ").slice(0, space)
        space -= line.length
        logs.push(line)
      }
      const codemode: Record<string, unknown> = Object.create(null)
      if (calls)
        for (const { name } of tools)
          codemode[name] = async (args: unknown = {}) => {
            const { value, error } = JSON.parse(await calls.call(name, JSON.stringify(args)))
            if (error !== undefined) throw new Error(error)
            return value
          }
      else {
        const answers = lookupIn(tools)
        codemode.tools = () => JSON.parse(answers("tools", ""))
        codemode.describe = (name: unknown) => JSON.parse(answers("describe", String(name)))
        codemode.search = (query: unknown) => JSON.parse(answers("search", String(query)))
      }
      try {
        const result = await guest(codemode, { log, warn: log, error: log, info: log, debug: log })
        return JSON.stringify({ status: "completed", result: result ?? null, logs })
      } catch (error) {
        return JSON.stringify({ status: "error", error: String(error).slice(0, 2048), logs })
      }
    }
  }
