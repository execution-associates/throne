import bootstrap from "./codemode-guest.js" with { type: "text" }
import variant from "@jitl/quickjs-singlefile-cjs-release-sync"
import { newQuickJSWASMModuleFromVariant, newVariant, type QuickJSHandle } from "quickjs-emscripten"
import { lookupIn, normalize } from "./codemode-catalog.ts"
import {
  bounded,
  type Definition,
  type FromWorker,
  type SandboxResult,
} from "./codemode-messages.ts"
import { object } from "./protocol.ts"
// This worker serves exactly one execution. The guest can only submit JSON to
// this pump. Upstream identities, credentials and call dispatch stay in Throne.
const send = (message: FromWorker) => postMessage(message)
interface Request {
  code: string
  tools: Definition[]
  execute: boolean
  timeoutMs: number
}
async function run({ code, tools, execute, timeoutMs }: Request): Promise<SandboxResult> {
  const deadline = performance.now() + timeoutMs,
    logs: string[] = []
  const timedOut = () => performance.now() >= deadline
  // QuickJS's own limit misses most of what arrays and buffers take, so the
  // WebAssembly memory is capped too: 64 MiB, in 64 KiB pages.
  const wasmMemory = new WebAssembly.Memory({ initial: 256, maximum: 1024 })
  const module = await newQuickJSWASMModuleFromVariant(newVariant(variant, { wasmMemory }))
  const vm = module.newContext()
  let pump: QuickJSHandle | undefined
  try {
    vm.runtime.setMemoryLimit(32 * 1024 * 1024)
    vm.runtime.setMaxStackSize(512 * 1024)
    vm.runtime.setInterruptHandler(timedOut)
    if (!execute) {
      const answers = lookupIn(tools)
      const lookup = vm.newFunction("lookup", (op, arg) => {
        return vm.newString(bounded(answers(vm.getString(op), vm.getString(arg))))
      })
      vm.setProp(vm.global, "lookup", lookup)
      lookup.dispose()
    }
    const config = bounded(JSON.stringify([execute ? tools : null, normalize(code)]))
    const init = vm.evalCode(`(${bootstrap})(...JSON.parse(${JSON.stringify(config)}))`)
    if (init.error) {
      init.error.dispose()
      throw new Error("Invalid JavaScript or sandbox memory limit exceeded")
    }
    pump = init.value

    let reply = "",
      pending = 0
    const queue: string[] = []
    let wake: (() => void) | undefined
    globalThis.addEventListener("message", ({ data }: MessageEvent<string>) => {
      queue.push(data)
      wake?.()
    })
    for (;;) {
      if (timedOut()) throw new Error("Sandbox timeout")
      const jobs = vm.runtime.executePendingJobs(100)
      if (jobs.error) {
        jobs.error.dispose()
        throw new Error("Sandbox job failed")
      }
      const arg = vm.newString(reply)
      const output = vm.callFunction(pump, vm.undefined, arg)
      arg.dispose()
      if (output.error) {
        output.error.dispose()
        throw new Error("Cannot serialize result or sandbox memory limit exceeded")
      }
      const json = output.value.consume((v) => vm.getString(v))
      const state = JSON.parse(bounded(json))
      // Guest code can mutate its own built-ins, so also enforce bounds
      // here, independently of the guest console implementation.
      if (
        !Array.isArray(state.logs) ||
        state.logs.length > 100 ||
        state.logs.some((line: unknown) => typeof line !== "string") ||
        state.logs.join("").length > 8192
      )
        throw new Error("Invalid sandbox logs")
      logs.splice(0, logs.length, ...state.logs)
      if (state.done) {
        if (state.error !== undefined) throw new Error(String(state.error))
        return { status: "completed", result: state.result ?? null, logs }
      }

      if (
        !Array.isArray(state.calls) ||
        state.calls.length > 32 ||
        state.calls.some((item: unknown) => {
          const row = object(item)
          return (
            item !== row ||
            !Number.isSafeInteger(row.id) ||
            typeof row.name !== "string" ||
            row.args !== object(row.args)
          )
        })
      )
        throw new Error("Invalid sandbox calls")
      if (state.calls.length) {
        pending += state.calls.length
        send({ type: "calls", calls: state.calls, logs })
      }
      reply = ""
      if (vm.runtime.hasPendingJob()) continue
      if (!pending) throw new Error("Sandbox promise did not settle")
      if (!queue.length)
        await new Promise<void>((resolve) => {
          wake = resolve
        })
      wake = undefined
      pending--
      reply = queue.shift()!
    }
  } catch (error) {
    return {
      status: "error",
      error: timedOut()
        ? "Sandbox timeout"
        : (error instanceof Error ? error.message : "Sandbox failed").slice(0, 2048),
      logs,
    }
  } finally {
    pump?.dispose()
    vm.dispose()
  }
}
const catalog: Definition[] = []
async function receive({ data }: MessageEvent<string>) {
  try {
    const message = JSON.parse(bounded(data))
    if (Array.isArray(message)) {
      for (const tool of message) catalog.push(tool)
      return
    }
    globalThis.removeEventListener("message", receive)
    send({ type: "done", result: await run({ ...message, tools: catalog }) })
  } catch {
    send({ type: "done", result: { status: "error", error: "Invalid sandbox request", logs: [] } })
  }
}
globalThis.addEventListener("message", receive)
