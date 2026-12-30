// Runs jobs' own checks of who calls (hook-check.ts), one after the other, each in a QuickJS of its own:
// nothing of one request is there for the next, and there is no network, disk, program or environment in
// it. What is given is copied in. The thread itself is ended by checks.ts if one keeps it.
import variant from "@jitl/quickjs-singlefile-cjs-release-sync"
import {
  newQuickJSWASMModuleFromVariant,
  newVariant,
  type QuickJSContext,
  type QuickJSHandle,
} from "quickjs-emscripten"
import { createHmac } from "node:crypto"
import { type CheckCall, checkMs } from "./hook-check.ts"

/** `load`: it is only loaded, as a save does, to say whether it can be. */
export type ToCheck = {
  readonly id: number
  /** `throne/webhook` as this throne has it, and never as it was when the job was saved. */
  readonly library: string
} & (CheckCall | { readonly code: string; readonly load: true })
export type FromCheck = { readonly id: number } & (
  | { readonly said: string }
  | { readonly error: string }
) & {
    /** How long it took. */
    readonly ms: number
  }

const engine = () =>
  // What QuickJS counts itself misses arrays: 64 MiB, in pages of 64 KiB, is all there is.
  newQuickJSWASMModuleFromVariant(
    newVariant(variant, { wasmMemory: new WebAssembly.Memory({ initial: 256, maximum: 1024 }) }),
  )
let made: ReturnType<typeof engine> | undefined

const bytesOf = (vm: QuickJSContext, handle: QuickJSHandle): Uint8Array => {
  // A text is JSON: as it is it would end at the first zero in it (sdk/webhook.ts, `handed`).
  if (vm.typeof(handle) === "string")
    return new TextEncoder().encode(JSON.parse(vm.getString(handle)) as string)
  const buffer = vm.getProp(handle, "buffer")
  const from = vm.getProp(handle, "byteOffset").consume((one) => vm.getNumber(one))
  const length = vm.getProp(handle, "byteLength").consume((one) => vm.getNumber(one))
  return buffer.consume((one) =>
    vm.getArrayBuffer(one).consume(({ value }) => value.slice(from, from + length)),
  )
}
/** What was thrown in it, in words. */
const thrown = (vm: QuickJSContext, error: QuickJSHandle): Error => {
  const said = error.consume((one) => vm.dump(one)) as { message?: unknown } | undefined
  return new Its(String(said?.message ?? said).slice(0, 500))
}

/** The check's own doing, and not the engine's: the next can go on with that. */
class Its extends Error {}
const main = `import * as own from "/webhook.ts"
import { __judge } from "throne/webhook"
if (typeof own.default !== "function") throw new Error("it has no check as its default export")
globalThis.__throneCheck = (request, secrets) => __judge(own.default, request, secrets)
`
const places = ["", ".ts", ".js", "/index.ts"]

/**
 * How long this thread has computed. A check is held to that, as in the cloud, and not to the clock: on a
 * busy computer it waits for its turn, and a service that is right would be refused for it. A check that
 * the clock is too long for is ended from outside (checks.ts).
 */
const computed = (): number => {
  const { user, system } = process.threadCpuUsage()
  return (user + system) / 1000
}

async function judge(call: ToCheck): Promise<string> {
  const { code } = call
  const { files } = JSON.parse(code) as { readonly files: Readonly<Record<string, string>> }
  const { library } = call
  const vm = (await (made ??= engine())).newContext()
  try {
    vm.runtime.setMemoryLimit(32 * 1024 * 1024)
    vm.runtime.setMaxStackSize(512 * 1024)
    const until = computed() + checkMs
    vm.runtime.setInterruptHandler(() => computed() >= until)
    vm.newFunction("__throneHmac", (algorithm, encoding, secret, ...parts) => {
      const [kind, as] = [vm.getString(algorithm), vm.getString(encoding)]
      if (!["sha1", "sha256", "sha512"].includes(kind) || !["hex", "base64"].includes(as))
        throw new Error("signed knows sha256, sha1 and sha512, in hex or base64")
      const hmac = createHmac(kind, bytesOf(vm, secret))
      for (const one of parts) hmac.update(bytesOf(vm, one))
      return vm.newString(hmac.digest(as as "hex" | "base64"))
    }).consume((one) => vm.setProp(vm.global, "__throneHmac", one))
    // Its files, by where they stand in the job, and throne's module: there is nothing else to be found.
    vm.runtime.setModuleLoader(
      (name) => {
        const own = name === "throne/webhook" ? library : files[name.slice(1)]
        return own ?? { error: new Error(`there is no ${name}`) }
      },
      (from, name) => {
        if (name === "throne/webhook" || name === "/webhook.ts") return name
        if (!/^\.{1,2}\//.test(name)) return { error: new Error(`${name} is not given to a check`) }
        const at = new URL(name, `file://${from}`).pathname
        const own = places.map((end) => at + end).find((one) => Object.hasOwn(files, one.slice(1)))
        return own ?? { error: new Error(`the job has no file ${name}`) }
      },
    )
    const loaded = vm.evalCode(main, "/main.js", { type: "module" })
    if (loaded.error) throw thrown(vm, loaded.error)
    loaded.value.dispose()
    const late = vm.runtime.executePendingJobs()
    if (late.error) throw thrown(vm, late.error)
    if ("load" in call) {
      const is = vm.getProp(vm.global, "__throneCheck").consume((one) => vm.typeof(one))
      if (is !== "function") throw new Its("it waits as it loads: a check answers at once")
      return ""
    }
    const { request, bytes, secrets } = call
    const given = JSON.stringify([request, secrets])
    // The text only where it is looked at. Every byte that is there: a mark at the head of it would
    // otherwise be left out. As JSON, in which a zero does not end it.
    vm.newFunction("__text", () =>
      vm.newString(JSON.stringify(new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes))),
    ).consume((one) => vm.setProp(vm.global, "__text", one))
    vm.newString(given).consume((one) => vm.setProp(vm.global, "__given", one))
    vm.newArrayBuffer(bytes.slice().buffer).consume((one) => vm.setProp(vm.global, "__bytes", one))
    const said = vm.evalCode(
      "(() => { const [request, secrets] = JSON.parse(__given); let text; return __throneCheck({ ...request, get body() { return (text ??= JSON.parse(__text())) }, bytes: new Uint8Array(__bytes) }, secrets) })()",
    )
    if (said.error) {
      const error = thrown(vm, said.error)
      throw computed() >= until ? new Its(`the check took over ${checkMs} ms`) : error
    }
    return said.value.consume((one) => vm.getString(one))
  } finally {
    try {
      vm.dispose()
    } catch {
      // What it left behind can't be cleared away: the next has an engine of its own.
      made = undefined
    }
  }
}

globalThis.addEventListener("message", ({ data }: MessageEvent<ToCheck>) => {
  const began = computed()
  const ms = () => computed() - began
  void judge(data).then(
    (said) => postMessage({ id: data.id, said, ms: ms() } satisfies FromCheck),
    (error: unknown) => {
      // What a failure of the engine's own left behind is nobody's.
      if (!(error instanceof Its)) made = undefined
      postMessage({
        id: data.id,
        ms: ms(),
        error: error instanceof Error ? error.message : "the check failed",
      } satisfies FromCheck)
    },
  )
})
