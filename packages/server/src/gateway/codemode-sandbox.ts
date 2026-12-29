// Where the code of code mode runs: a QuickJS of its own in a thread that is ended with it. A throne
// that has another place to run code in puts a module with the same export in this one's place.
import {
  atOnce,
  bounded,
  callsMost,
  type Definition,
  type FromWorker,
  limit,
  type SandboxResult,
  ToolError,
} from "./codemode-messages.ts"
import { type Fields, object, RpcError } from "./protocol.ts"

// Bun keeps the worker entry relative to the common source root (src/) in
// compiled executables. In development this module sits beside the worker.
const workerUrl = new URL(
  Bun.isStandaloneExecutable ? "./gateway/codemode-worker.ts" : "./codemode-worker.ts",
  import.meta.url,
)
let running = 0
export async function sandbox(
  code: string,
  tools: Definition[],
  call?: (tool: Definition, args: Fields, signal: AbortSignal) => Promise<unknown>,
  timeoutMs = 60000,
): Promise<SandboxResult> {
  if (running >= atOnce) return { status: "error", error: "busy", logs: [] }
  const controller = new AbortController(),
    byName = new Map(tools.map((t) => [t.name, t]))
  const warnings: string[] = []
  let logs: string[] = [],
    count = 0,
    worker: Worker | undefined,
    timer: ReturnType<typeof setTimeout> | undefined
  const failure = (error: string): SandboxResult => ({ status: "error", error, logs })
  running++
  try {
    const request = bounded(
      JSON.stringify({
        code,

        execute: !!call,
        timeoutMs,
      }),
    )
    const thread = (worker = new Worker(workerUrl))
    return await new Promise<SandboxResult>((resolve) => {
      timer = setTimeout(() => resolve(failure("Sandbox timeout")), timeoutMs)
      thread.addEventListener("error", () => resolve(failure("Sandbox worker failed")))
      thread.addEventListener("close", () => resolve(failure("Sandbox worker stopped")))
      thread.addEventListener("message", ({ data }: MessageEvent<FromWorker>) => {
        try {
          if (controller.signal.aborted) return
          if (data.type === "done")
            return resolve({ ...data.result, logs: [...warnings, ...data.result.logs] })
          logs = data.logs
          for (const { id, name, args } of data.calls) {
            const tool = byName.get(name)
            if (
              !call ||
              !tool ||
              !Number.isSafeInteger(id) ||
              args !== object(args) ||
              ++count > callsMost
            )
              return resolve(failure("Invalid tool request or call limit exceeded"))
            void call(tool, args, controller.signal)
              .then(
                (value) => ({ id, value }),
                (e) => ({
                  id,
                  error:
                    e instanceof ToolError || e instanceof RpcError
                      ? e.message
                      : "Upstream tool call failed",
                }),
              )
              .then((reply) => {
                if (!controller.signal.aborted)
                  thread.postMessage(bounded(JSON.stringify(reply)), [])
              })
              .catch(() => resolve(failure("Sandbox message exceeds 1 MiB")))
          }
        } catch {
          resolve(failure("Invalid sandbox message"))
        }
      })
      // Send bounded batches. The worker indexes the catalog outside QuickJS.
      let batch: string[] = [],
        size = 2
      for (const tool of tools) {
        let json = JSON.stringify(call ? { name: tool.name } : tool)
        if (Buffer.byteLength(json) + 3 > limit) {
          if (warnings.length < 10)
            warnings.push(`Oversized tool ${tool.name.slice(0, 150)}: schema omitted`)
          json = JSON.stringify({
            ...tool,
            description: tool.description.slice(0, 200),
            inputSchema: {},
            schemaOmitted: true,
          })
          if (Buffer.byteLength(json) + 3 > limit) continue
        }
        const bytes = Buffer.byteLength(json) + 1
        if (size + bytes > limit) {
          thread.postMessage(bounded(`[${batch.join(",")}]`), [])
          batch = []
          size = 2
        }
        batch.push(json)
        size += bytes
      }
      if (batch.length) thread.postMessage(bounded(`[${batch.join(",")}]`), [])
      thread.postMessage(request, [])
    })
  } catch (error) {
    return failure(error instanceof Error ? error.message.slice(0, 2048) : "Sandbox failed")
  } finally {
    running--
    clearTimeout(timer)
    controller.abort()
    worker?.terminate()
  }
}
