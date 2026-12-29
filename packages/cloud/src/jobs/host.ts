// What a machine asks of the Worker that guards it, and cannot do itself: its alarm, which a facet
// has none of, and the isolates its jobs' scripts run in. A script never runs in the machine's
// isolate. It is given nothing of the machine's: no env, no storage, no binding, and of the network
// what anyone reaches (Net). All it can ask throne is the calls of its own part of a run, through
// an object that the machine made for that part alone.
import { WorkerEntrypoint } from "cloudflare:workers"
import { createHash } from "node:crypto"
import type { Definition } from "../../../server/src/gateway/codemode-messages.ts"
import type { CodeCalls } from "../apps/code.ts"
import type { Env, Guard } from "../guard.ts"
import kitText from "../job-kit.ts"
import { isHookOf } from "../address.ts"
import { type Most, mostOf, type Refusal, type Seen } from "../limits.ts"
import { isPublic } from "../public.ts"
import { foreign } from "../settings.ts"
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
/** How long one part of a run may compute, code mode's code, and the look at one event's schema. */
const partMs = 60_000
const codeMs = 10_000
const schemaMs = 1000
const version = createHash("sha256")
  .update(JSON.stringify([foreign, partMs, main, "no webhook of its own"]))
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
  read(pipeline: boolean): Promise<string>
  part(env: PartEnv, sdk: PartSdk): Promise<number>
}

/** What the guard counts by (limits.ts). */
type Guarded = DurableObjectNamespace<Guard>
/**
 * Does `work` in an isolate, which is counted by the guard: at most `most` ms, and less once it is
 * known. Where it `asks`, it is refused when the day's computing is spent.
 */
export async function counted<A>(
  guards: Guarded,
  machine: string,
  { isolate, most, asks }: { isolate: string; most: number; asks: boolean },
  work: () => Promise<A>,
): Promise<A> {
  const guard = guards.get(guards.idFromString(machine))
  const id = crypto.randomUUID()
  const no = await guard.computes(id, isolate, most, asks)
  if (no) throw new Error(no.why)
  try {
    return await work()
  } finally {
    await guard.computed(id)
  }
}

/** Hears from Cloudflare what each use of an isolate took. */
export class Measured extends WorkerEntrypoint<
  Env,
  { readonly machine: string; readonly isolate: string }
> {
  async tail(events: ReadonlyArray<{ readonly cpuTime?: number }>): Promise<void> {
    const { machine, isolate } = this.ctx.props
    const { GUARDS } = this.env
    const guard = GUARDS.get(GUARDS.idFromString(machine))
    for (const { cpuTime } of events) await guard.measured(isolate, cpuTime ?? 0)
  }
}

/** Reached by a machine alone: the guard names it in `props`, where no request can. */
export class Host extends WorkerEntrypoint<Env, { readonly machine: string }> {
  private get guard() {
    const { GUARDS } = this.env
    return GUARDS.get(GUARDS.idFromString(this.ctx.props.machine))
  }
  /** Has the machine woken at `at`, or not at all. */
  lookAt(at: number | null): Promise<void> {
    return this.guard.lookAt(at)
  }

  /** What this machine may (limits.ts). */
  most(): Most {
    return mostOf(this.env, this.ctx.props.machine)
  }
  /** Why a run may not begin (`begins`), or go on, now; null when it may. */
  async mayRun(run: string, begins: boolean): Promise<Refusal | null> {
    return this.guard.mayRun(run, begins)
  }
  /** Why no run could begin, or nothing compute, now. */
  async may(kind: "run" | "compute"): Promise<Refusal | null> {
    return this.guard.may(kind)
  }
  atLimit(limit: Seen): Promise<void> {
    return this.guard.atLimit(limit)
  }
  /** Why a bot begins no turn now that the person didn't ask for; null when it may, and then it is counted. */
  async mayTurn(other: boolean): Promise<Refusal | null> {
    return this.guard.mayTurn(other)
  }
  /** Why no rule asks a model now; null when it may, and then it is counted. */
  async mayDecide(): Promise<Refusal | null> {
    return this.guard.mayDecide()
  }
  /** Why agents and jobs may start no agent now; null when they may, and then it is counted. */
  async mayAgent(): Promise<Refusal | null> {
    return this.guard.mayAgent()
  }

  /**
   * The isolate of one revision's code. Its id is the same for each part and each run of it:
   * Cloudflare counts every new one, and one that is there needs no loading.
   */
  private script<A>(
    id: string,
    code: () => Promise<Modules>,
    asks: boolean,
    use: (script: Script) => Promise<A>,
  ): Promise<A> {
    const { exports, props } = this.ctx
    const { machine } = props
    // What it is loaded with is part of its name.
    const subRequests = this.most().requests
    const isolate = `job:${machine}:${id}:${version}:${subRequests}`
    const script = this.env.LOADER.get(isolate, async () => ({
      ...foreign,
      mainModule: "main.js",
      modules: whole(await code()),
      env: {},
      globalOutbound: exports.Net({ props: { script: machine } }),
      // Said, so that a script that never stops computing is ended whatever the default is.
      limits: { cpuMs: partMs, subRequests },
      tails: [exports.Measured({ props: { machine, isolate } })],
    })).getEntrypoint() as Script
    return counted(this.env.GUARDS, machine, { isolate, most: partMs, asks }, () => use(script))
  }

  /**
   * What a job says of itself, as JSON: a script its contract, a pipeline what it wires. It is only loaded, which is computing too:
   * refused at the limit where it is for a save (`asks`), and not for a run that was let go on.
   */
  read(
    id: string,
    code: () => Promise<Modules>,
    asks: boolean,
    pipeline: boolean,
  ): Promise<string> {
    return this.script(id, code, asks, (script) => script.read(pipeline))
  }

  /** Runs one part of a run: 0 done, 1 failed, 75 stopped to wait. */
  part(id: string, code: () => Promise<Modules>, env: PartEnv, sdk: PartSdk): Promise<number> {
    return this.script(id, code, false, (script) => script.part(env, sdk))
  }

  /** Whether a connected server's schemas are sound, and what is given fits them (apps/schema.ts). */
  schema(request: string): Promise<boolean> {
    const { machine } = this.ctx.props
    const name = `schema:${machine}:${version}`
    // One for all of a machine's checks: nothing of one stays for the next, and each has the limit.
    const isolate = this.env.LOADER.get(name, () => ({
      ...foreign,
      mainModule: "main.js",
      modules: withKit({ "main.js": { js: `export { default } from "./kit/schema.js"\n` } }, [
        "schema.js",
      ]),
      env: {},
      globalOutbound: null,
      limits: { cpuMs: schemaMs, subRequests: 1 },
      tails: [this.ctx.exports.Measured({ props: { machine, isolate: name } })],
    })).getEntrypoint() as { check(request: string): Promise<boolean> }
    return counted(this.env.GUARDS, machine, { isolate: name, most: schemaMs, asks: true }, () =>
      isolate.check(request),
    )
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
    const { machine } = this.ctx.props
    const name = `code:${machine}:${crypto.randomUUID()}`
    const isolate = this.env.LOADER.get(name, () => ({
      compatibilityDate: "2026-12-17",
      compatibilityFlags: ["disable_ctx_exports"],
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
      limits: { cpuMs: codeMs, subRequests: 50 },
      tails: [this.ctx.exports.Measured({ props: { machine, isolate: name } })],
    })).getEntrypoint() as { run(...given: unknown[]): Promise<string> }
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      // As this call is answered, Cloudflare ends whatever of it still goes on.
      return await counted(
        this.env.GUARDS,
        machine,
        { isolate: name, most: codeMs, asks: true },
        () =>
          Promise.race([
            isolate.run(tools, calls),
            new Promise<never>((_, no) => {
              timer = setTimeout(() => no(new Error("Sandbox timeout")), timeoutMs)
            }),
          ]),
      )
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
 * `script`: the machine whose script or program this is for. It reaches no webhook of its own machine:
 * what it started there would be nobody's doing, however many led to it (agents.ts, `runDepth`).
 *
 * `deployed`: only for what the deployment itself names, its models, which it may have beside it.
 */
export class Net extends WorkerEntrypoint<
  Env,
  { readonly deployed?: true; readonly script?: string }
> {
  override async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url)
    const { script } = this.ctx.props
    if (script !== undefined && isHookOf(script, url))
      return new Response(
        "throne: a script calls no webhook of its own throne. Start the job with start or call, or push to it with push.",
        { status: 403 },
      )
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
