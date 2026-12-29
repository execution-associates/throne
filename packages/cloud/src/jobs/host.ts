// What a machine asks of the Worker that guards it, and cannot do itself: its alarm, which a facet
// has none of, and the isolates its jobs' scripts run in. A script never runs in the machine's
// isolate. It is given nothing of the machine's: no env, no storage, no binding, and of the network
// what anyone reaches (Net). All it can ask throne is the calls of its own part of a run, through
// an object that the machine made for that part alone.
import { WorkerEntrypoint } from "cloudflare:workers"
import { createHash } from "node:crypto"
import type { Definition } from "../../../server/src/gateway/codemode-messages.ts"
import type { CodeCalls } from "../apps/code.ts"
import type { Env } from "../guard.ts"
import kitText from "../job-kit.ts"
import { isPublic } from "../public.ts"
import { runtime } from "../settings.ts"
import type { Modules } from "./modules.ts"
import type { PartEnv, PartSdk } from "./part.ts"

/** The library, Effect and what starts a script: each module's code, and what it needs of the others. */
interface Kit {
  readonly [name: string]: { readonly js: string; readonly needs: ReadonlyArray<string> }
}
let kit: Kit | undefined

const main = `import "./kit/bare.js"
import definition from "./job/main.ts"
import { scriptWorker } from "./kit/part.js"
export default scriptWorker(definition)
`
/** For one part of a run. */
const limits = { cpuMs: 60_000, subRequests: 10_000 }
const version = createHash("sha256")
  .update(JSON.stringify([runtime, limits, main]))
  .update(kitText)
  .digest("hex")
  .slice(0, 12)

/** The job's modules with those of the kit they come to: most of Effect is not. */
function whole(job: Modules): Modules {
  const all: Record<string, Modules[string]> = { "main.js": { js: main }, ...job }
  const wanted = ["bare.js", "part.js"]
  for (const one of Object.values(job))
    if ("js" in one)
      for (const [, name] of one.js.matchAll(/"(?:\.\.\/)+kit\/([^"]+)"/g)) wanted.push(name!)
  return withKit(all, wanted)
}
function withKit(all: Record<string, Modules[string]>, wanted: string[]): Modules {
  kit ??= JSON.parse(kitText) as Kit
  for (const name of wanted) {
    const own = kit[name]
    if (!own) throw new Error(`there is no ${name.replace(/\.js$/, "")} in the cloud`)
    if (all[`kit/${name}`]) continue
    all[`kit/${name}`] = { js: own.js }
    wanted.push(...own.needs)
  }
  return all
}

interface Script {
  read(): Promise<string>
  part(env: PartEnv, sdk: PartSdk): Promise<number>
}

/** Reached by a machine alone: the guard names it in `props`, where no request can. */
export class Host extends WorkerEntrypoint<Env, { readonly machine: string }> {
  /** Has the machine woken at `at`, or not at all. */
  lookAt(at: number | null): Promise<void> {
    const { GUARDS } = this.env
    return GUARDS.get(GUARDS.idFromString(this.ctx.props.machine)).lookAt(at)
  }

  /**
   * The isolate of one revision's code. Its id is the same for each part and each run of it:
   * Cloudflare counts every new one, and one that is there needs no loading.
   */
  private script(id: string, code: () => Promise<Modules>): Script {
    const { exports, props } = this.ctx
    return this.env.LOADER.get(`job:${props.machine}:${id}:${version}`, async () => ({
      ...runtime,
      mainModule: "main.js",
      modules: whole(await code()),
      env: {},
      globalOutbound: exports.Net({}),
      // Said, so that a script that never stops computing is ended whatever the default is.
      limits,
    })).getEntrypoint() as Script
  }

  /** What a script says of itself: its contract, as JSON. It is only loaded. */
  read(id: string, code: () => Promise<Modules>): Promise<string> {
    return this.script(id, code).read()
  }

  /** Runs one part of a run: 0 done, 1 failed, 75 stopped to wait. */
  part(id: string, code: () => Promise<Modules>, env: PartEnv, sdk: PartSdk): Promise<number> {
    return this.script(id, code).part(env, sdk)
  }

  /** Whether a connected server's schemas are sound, and what is given fits them (apps/schema.ts). */
  schema(request: string): Promise<boolean> {
    // One for all of a machine's checks: nothing of one stays for the next, and each has the limit.
    const isolate = this.env.LOADER.get(`schema:${this.ctx.props.machine}:${version}`, () => ({
      ...runtime,
      mainModule: "main.js",
      modules: withKit({ "main.js": { js: `export { default } from "./kit/schema.js"\n` } }, [
        "schema.js",
      ]),
      env: {},
      globalOutbound: null,
      limits: { cpuMs: 1000, subRequests: 1 },
    })).getEntrypoint() as { check(request: string): Promise<boolean> }
    return isolate.check(request)
  }

  /**
   * Runs code mode's code once, in an isolate that nothing else ever runs in, with no network at
   * all; answers what it came to, as JSON.
   */
  async code(
    body: string,
    tools: ReadonlyArray<Definition>,
    calls: CodeCalls | null,
    timeoutMs: number,
  ): Promise<string> {
    const { props } = this.ctx
    const isolate = this.env.LOADER.get(`code:${props.machine}:${crypto.randomUUID()}`, () => ({
      compatibilityDate: "2026-12-17",
      compatibilityFlags: [],
      mainModule: "main.js",
      modules: withKit(
        {
          "main.js": {
            js: `import { codeWorker } from "./kit/code.js"\nexport default codeWorker(async (codemode, console) => {\n${body}\n})\n`,
          },
        },
        ["code.js"],
      ),
      env: {},
      globalOutbound: null,
      limits: { cpuMs: 10_000, subRequests: 50 },
    })).getEntrypoint() as { run(...given: unknown[]): Promise<string> }
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      // As this call is answered, Cloudflare ends whatever of it still goes on.
      return await Promise.race([
        isolate.run(tools, calls),
        new Promise<never>((_, no) => {
          timer = setTimeout(() => no(new Error("Sandbox timeout")), timeoutMs)
        }),
      ])
    } finally {
      clearTimeout(timer)
    }
  }
}

/**
 * All the network a machine and its scripts have. A place that a site sends them on to is asked for
 * anew, and is looked at as the first was. Nothing is kept in Cloudflare's cache, which is one for
 * every account here, whatever a script asks for in its request (`cf`).
 *
 * `deployed`: only for what the deployment itself names, its models, which it may have beside it.
 */
export class Net extends WorkerEntrypoint<Env, { readonly deployed?: true }> {
  override async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url)
    if (!this.ctx.props.deployed && !isPublic(url))
      return new Response(`throne: the cloud reaches public addresses only, not ${url.host}`, {
        status: 403,
      })
    const { method, headers, body, signal } = request
    return this.out(url, {
      method,
      headers,
      body,
      signal,
      redirect: "manual",
      cache: "no-store",
      cf: { cacheEverything: false },
    } as RequestInit)
  }
  /** Past every check. */
  protected out(url: URL, init: RequestInit): Promise<Response> {
    return fetch(url.href, init)
  }
}
