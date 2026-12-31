// First of all that loads in a script's isolate: what it is not to have is taken away, and what it
// prints is told to the part of a run that printed it, as several may be at work here at once.
import "./alone.ts"
import { AsyncLocalStorage } from "node:async_hooks"
import { format } from "node:util"

/** Where what is printed goes. */
export const printing = new AsyncLocalStorage<(text: string, error: boolean) => void>()
/** What the script printed as it was loaded: for the first part to tell. */
export const early: Array<readonly [text: string, error: boolean]> = []

for (const [name, error] of [
  ["log", false],
  ["info", false],
  ["debug", false],
  ["dir", false],
  ["table", false],
  ["group", false],
  ["groupCollapsed", false],
  ["warn", true],
  ["error", true],
  ["trace", true],
] as const)
  console[name] = (...all: unknown[]) => {
    const text = `${format(...all)}\n`
    const told = printing.getStore()
    if (told) told(text, error)
    else if (early.length < 1000) early.push([text, error])
  }
console.groupEnd = () => {}

const elsewhere = "Run this job on a machine of your own for that."
const absent: Readonly<Record<string, string>> = {
  $: "starts programs by throne's Command.run alone",
  spawn: "starts programs by throne's Command.run alone",
  spawnSync: "starts programs by throne's Command.run alone",
  file: "has no disk to keep files on",
  write: "has no disk to keep files on",
  serve: "opens no ports",
  listen: "opens no ports",
}
const none = { configurable: false, writable: false }
Object.defineProperties(globalThis, {
  // Cloudflare's cache is not one isolate's alone.
  caches: { ...none, value: undefined },
  Bun: {
    ...none,
    value: new Proxy(
      {},
      {
        get: (_, name) => {
          // What a library looks at to know where it is.
          if (typeof name === "symbol" || name === "version") return undefined
          throw new Error(
            `a job in the cloud ${absent[name] ?? "does not run on Bun"} (Bun.${name}).${/Command/.test(absent[name] ?? "") ? "" : ` ${elsewhere}`}`,
          )
        },
      },
    ),
  },
})
