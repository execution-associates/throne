// What starts a job's main.ts on a machine: a process of Bun's for each part of
// a run, which asks throne on the local listener and ends with the part. How a
// run goes is core.ts's. Private: a job imports `throne`, never this file.
//
// Copied into each job's folder by throne (build.ts); it needs nothing but Bun.
import { Database } from "bun:sqlite"
import {
  __begin,
  type __Host,
  __read,
  type __Touch,
  type JobDefinition,
  type ServiceDefinition,
} from "./core.ts"

const env = (name: string): string => {
  const value = process.env[name]
  if (value === undefined) throw new Error(`throne: ${name} is not set; throne runs this script`)
  return value
}

/** What throne's starter file calls: read as it is saved, run after. */
export async function __main(
  definition: { graph?: unknown; contract?: unknown; run?: unknown } | undefined,
  kind: "script" | "service" | "pipeline",
): Promise<void> {
  const file = kind === "pipeline" ? env("THRONE_GRAPH_FILE") : process.env.THRONE_GRAPH_FILE
  if (file !== undefined) {
    await Bun.write(file, JSON.stringify(__read(definition, kind)))
    // What it opened as it was loaded does not keep it.
    if (kind !== "pipeline") process.exit(0)
    return
  }
  if (kind === "service") await serve(definition as ServiceDefinition)
  else await __begin(definition as JobDefinition, false, here())
}

/** Starts a service: its `fetch` served on loopback, its `run` begun; it ends only if run throws or answers. */
async function serve(definition: ServiceDefinition | undefined): Promise<void> {
  if (typeof definition?.fetch === "function") {
    const answer = definition.fetch.bind(definition)
    Bun.serve({
      hostname: "127.0.0.1",
      port: Number(env("PORT")),
      fetch: (request) => answer(request),
    })
  }
  if (typeof definition?.run === "function")
    await __begin(definition as JobDefinition, true, here())
}

/** This process, as a part of a run stands on it. */
function here(): __Host {
  const url = env("THRONE_URL")
  const token = env("THRONE_JOB_TOKEN")
  env("THRONE_RUN_ID")
  return {
    env: process.env,
    ask: async (op, body) => {
      const answer = await fetch(`${url}/api/job-sdk/${op}`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body,
      })
      return { status: answer.status, text: await answer.text() }
    },
    exit: (code) => process.exit(code),
    uses: {
      all: () => [...touches.values()],
      forget: () => touches.clear(),
      onNew: (told) => {
        touching = told
      },
    },
  }
}

const touches = new Map<string, __Touch>()
let touching: (() => void) | undefined
function touch(kind: __Touch["kind"], name: string | undefined): void {
  if (!name) return
  const one = { kind, name: name.slice(0, 200) }
  const key = `${kind} ${one.name}`
  if (touches.has(key) || touches.size >= 200) return
  touches.set(key, one)
  touching?.()
}
/** The machine an ssh goes to: its first word that is no option or an option's value. */
const sshHost = (words: ReadonlyArray<string>): string | undefined => {
  for (let i = 0; i < words.length; i++) {
    const word = words[i]!
    if (/^-[BbcDEeFIiJLlmOoPpQRSWw]$/.test(word)) i++
    else if (!word.startsWith("-")) return word.split("@").at(-1)
  }
  return undefined
}
/**
 * Notes what a script uses as it uses it, for the page that shows what each
 * part reaches. It only looks: whatever goes wrong here, the call goes on. A
 * shell line run with `$` is not seen.
 */
function watchUse(): void {
  const noted = <A extends unknown[], R>(
    fn: (this: unknown, ...args: A) => R,
    look: (self: unknown, args: A) => void,
  ) =>
    function (this: unknown, ...args: A): R {
      try {
        look(this, args)
      } catch {}
      return fn.apply(this, args)
    }
  try {
    const own = new URL(env("THRONE_URL")).host
    globalThis.fetch = Object.assign(
      noted(globalThis.fetch as unknown as (...args: unknown[]) => unknown, (_, [to]) => {
        const { host } = new URL(to instanceof Request ? to.url : String(to))
        if (host !== own) touch("host", host)
      }),
      globalThis.fetch,
    ) as typeof fetch
    const proto = Database.prototype as unknown as Record<string, (...args: unknown[]) => unknown>
    for (const name of ["query", "prepare", "run", "exec"])
      proto[name] = noted(proto[name]!, (self) => {
        const { filename } = self as Database
        if (filename !== ":memory:") touch("database", filename)
      })
    const programs = Bun as unknown as Record<string, (...args: unknown[]) => unknown>
    for (const name of ["spawn", "spawnSync"])
      programs[name] = noted(programs[name]!, (_, [given]) => {
        const words = (Array.isArray(given) ? given : (given as { cmd: string[] }).cmd) as string[]
        const program = words[0]!.split("/").at(-1)!
        const host = program === "ssh" ? sshHost(words.slice(1)) : undefined
        touch("program", host ? `ssh ${host}` : program)
      })
  } catch {}
}
if (process.env.THRONE_JOB_TOKEN !== undefined) watchUse()
