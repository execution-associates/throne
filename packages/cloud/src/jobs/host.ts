// What a machine asks of the Worker that guards it, and cannot do itself: its alarm, which a facet
// has none of, and the isolates its jobs' scripts run in. A script never runs in the machine's
// isolate. It is given nothing of the machine's: no env, no storage, no binding, and of the network
// what anyone reaches (JobNet). All it can ask throne is the calls of its own part of a run, through
// an object that the machine made for that part alone.
import { WorkerEntrypoint } from "cloudflare:workers"
import { createHash } from "node:crypto"
import ipaddr from "ipaddr.js"
import type { Definition } from "../../../server/src/gateway/codemode-messages.ts"
import type { CodeCalls } from "../apps/code.ts"
import type { Env } from "../guard.ts"
import kitText from "../job-kit.ts"
import type { Modules } from "./modules.ts"
import type { PartEnv, PartSdk } from "./part.ts"

/** The library, Effect and what starts a script: each module's code, and what it needs of the others. */
interface Kit {
  readonly [name: string]: { readonly js: string; readonly needs: ReadonlyArray<string> }
}
let kit: Kit | undefined
const version = createHash("sha256").update(kitText).digest("hex").slice(0, 12)

const main = `import "./kit/bare.js"
import definition from "./job/main.ts"
import { scriptWorker } from "./kit/part.js"
export default scriptWorker(definition)
`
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
      compatibilityDate: "2026-12-17",
      compatibilityFlags: ["nodejs_compat"],
      mainModule: "main.js",
      modules: whole(await code()),
      env: {},
      globalOutbound: exports.JobNet({}),
      // Said, so that a script that never stops computing is ended whatever the default is.
      limits: { cpuMs: 60_000, subRequests: 1000 },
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

/** Whether anyone on the internet reaches it by this name. */
export function isPublic(url: URL): boolean {
  if (url.protocol !== "https:" && url.protocol !== "http:") return false
  const host = url.hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "")
  return ipaddr.isValid(host)
    ? ipaddr.process(host).range() === "unicast"
    : host.includes(".") && !/\.(localhost|local|internal|home\.arpa)$/i.test(host)
}

/**
 * All the network that a script has, and the machine itself: what an address in a connected app, a
 * webhook or a calendar leads to is anyone's to write. A place that a site sends one on to is asked
 * for by whoever asked anew, and is looked at as the first was.
 */
export class JobNet extends WorkerEntrypoint<Env> {
  override async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url)
    if (!isPublic(url))
      return new Response(
        `throne: what runs in the cloud reaches public addresses only, not ${url.host}`,
        {
          status: 403,
        },
      )
    return this.out(request)
  }
  protected out(request: Request): Promise<Response> {
    return fetch(request, { redirect: "manual" })
  }
}
