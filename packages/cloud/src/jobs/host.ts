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
import { isAnyHook, isHookOf, ownFrame } from "../address.ts"
import { type Most, mostOf, type Refusal, type Seen } from "../limits.ts"
import { among, isPublic, isPushService, ownHosts, publicPage, unnamed } from "../public.ts"
import { foreign } from "../settings.ts"
import { type CheckCall, checkMs } from "../../../server/src/jobs/hook-check.ts"
import type { Modules } from "./modules.ts"
import type { PartEnv, PartSdk } from "./part.ts"
import { type BoxFile, boxOf } from "../box/box.ts"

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
/** A request with no answer after so long is held, to be ended with the machine's way out. */
const slowMs = 1000
/** When a guard that failed is asked again, and after how long held its failing counts as the first. */
const againMs = 200
const steadyMs = 5000
/** How long one part of a run may compute, code mode's code, and the look at one event's schema. */
const partMs = 60_000
const codeMs = 10_000
const schemaMs = 1000
/** What a check of who calls is loaded with: its own files, and nothing of the job's script. */
const checkMain = `import { checkWorker } from "./kit/check.js"
import check from "./job/webhook.ts"
export default checkWorker(check)
`
const version = createHash("sha256")
  .update(JSON.stringify([foreign, partMs, main, checkMain, checkMs, "no webhook of its own"]))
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
/** A check's modules: what webhook.ts comes to, of the job's files and of the kit, and no more. */
function ofCheck(job: Modules): Modules {
  const all: Record<string, Modules[string]> = { "main.js": { js: checkMain } }
  const wanted = ["check.js"]
  const files = ["job/webhook.ts"]
  for (const name of files) {
    const one = job[name]
    if (!one || all[name]) continue
    all[name] = one
    if (!("js" in one)) continue
    for (const [, kit] of one.js.matchAll(/"(?:\.\.\/)+kit\/([^"]+)"/g)) {
      if (kit !== "throne/webhook.js")
        throw new Error(
          "webhook.ts is loaded for whoever calls: it imports throne/webhook and files of its own",
        )
      wanted.push(kit)
    }
    for (const [, own] of one.js.matchAll(/"(?:\.\.\/)+(job\/[^"]+)"/g)) files.push(own!)
  }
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
  async mayRun(run: string, begins: boolean, code?: string): Promise<Refusal | null> {
    return this.guard.mayRun(run, begins, code === undefined ? undefined : this.scriptName(code))
  }
  /** What the isolate of a revision's code is called (`script`). */
  private scriptName(id: string): string {
    return `job:${this.ctx.props.machine}:${id}:${version}:${this.most().requests}`
  }
  /** For how many seconds a webhook that was just refused is to be left alone; null when no limit did it. */
  async hookRetry(status: number): Promise<number | null> {
    return this.guard.hookRetry(status)
  }
  /** Why no run could begin, or nothing compute, now. */
  async may(kind: "run" | "compute"): Promise<Refusal | null> {
    return this.guard.may(kind)
  }
  atLimit(limit: Seen): Promise<void> {
    return this.guard.atLimit(limit)
  }
  /** Why a bot begins no turn now that the person didn't ask for; null when it may, and then it is counted. */
  async mayTurn(): Promise<Refusal | null> {
    return this.guard.mayTurn()
  }
  /** Why no rule asks a model now; null when it may, and then it is counted. */
  async mayDecide(): Promise<Refusal | null> {
    return this.guard.mayDecide()
  }
  /** Why agents and jobs may start no agent now; null when they may, and then it is counted. */
  async mayAgent(): Promise<Refusal | null> {
    return this.guard.mayAgent()
  }

  // ---- the container of a run (box/box.ts) ----------------------------------------------------

  /** Why a run that runs programs may not begin now, where it is worth waiting for. */
  async mayBox(): Promise<Refusal | null> {
    return this.env.BOXES ? this.guard.mayBox() : null
  }
  private box(run: string) {
    const { BOXES } = this.env
    if (!BOXES) throw new Error("this throne has no containers for programs")
    // The machine names a run; whose it is, is said here.
    if (!/^[\w.-]{1,200}$/.test(run)) throw new Error("that is no run")
    return BOXES.getByName(boxOf(this.ctx.props.machine, run))
  }
  /** Has one there for this run; `no`: why not, `soon` when it is worth asking again in a moment. */
  async boxOpen(run: string): Promise<{ no: Refusal | null; isNew: boolean }> {
    const there = await this.box(run).there()
    if (there) return { no: null, isNew: there === "new" }
    for (let failed = false; ;) {
      try {
        const begun = await this.boxBegun(run)
        if (begun) return begun
      } catch (error) {
        // Cloudflare fails to begin one now and then, above all just after a deploy: another is tried once.
        if (failed) throw error
        failed = true
        await new Promise((done) => setTimeout(done, 2000))
      }
    }
  }
  /** Undefined where the one that was on the books is over: it is asked for anew. */
  private async boxBegun(run: string): Promise<{ no: Refusal | null; isNew: boolean } | undefined> {
    const { guard } = this
    let terms
    try {
      terms = await guard.boxOpens(run)
    } catch {
      return {
        no: {
          limit: "container_minutes",
          why: "Throne could not ask how long programs may run here, so none was started. Try again in a minute.",
          until: null,
        },
        isNew: false,
      }
    }
    if (!("id" in terms)) return { no: terms, isNew: false }
    // A lost reply may mean the container is running. Only its object or the guard's
    // reconciliation may release that reservation. A retry reuses the same id.
    const how = await this.box(run).open(this.ctx.props.machine, terms)
    if (how === "again") return undefined
    if (how !== "no") return { no: null, isNew: how === "new" }
    return {
      no: {
        limit: "container_minutes",
        why: "The programs of this run were ended before they began.",
        until: null,
      },
      isNew: false,
    }
  }
  // What goes in and what comes out passes here, and is read by the machine alone (box/box.ts).
  async boxHas(run: string, id: string): Promise<boolean> {
    return this.box(run).has(id)
  }
  boxPut(run: string, path: string, from: ReadableStream<Uint8Array>): Promise<void> {
    return this.box(run).put(path, from)
  }
  /** The job's own files are in it now. */
  async boxFilled(run: string): Promise<void> {
    await this.box(run).filled()
  }
  boxStart(
    run: string,
    id: string,
    turn: string,
    anew: boolean,
    asked: ReadableStream<Uint8Array>,
  ): Promise<"started" | "lost" | "stopped" | { readonly why: string }> {
    return this.box(run).start(id, turn, anew, asked)
  }
  boxFollow(
    run: string,
    id: string,
    out: number,
    err: number,
  ): Promise<ReadableStream<Uint8Array>> {
    return this.box(run).follow(id, out, err)
  }
  boxKill(run: string, id: string, turn: string, there: boolean): Promise<void> {
    return this.box(run).kill(id, turn, there)
  }
  boxFiles(run: string, path: string, most: number): Promise<ReadableStream<Uint8Array>> {
    return this.box(run).files(path, most)
  }
  boxGet(run: string, file: BoxFile): Promise<ReadableStream<Uint8Array>> {
    return this.box(run).get(file)
  }
  /** Its script waits for what goes on in it. */
  boxStays(run: string): Promise<void> {
    return this.box(run).stays()
  }
  /** Why it is over; null while it is there. */
  async boxWhy(run: string): Promise<string | null> {
    return this.box(run).why()
  }
  boxFail(run: string, why: string): Promise<void> {
    return this.box(run).endThis(why)
  }
  /** Its container goes, by the guard's books, and with `whole` all that is kept of the run beside it. */
  async boxEnd(run: string, whole: boolean): Promise<void> {
    if (this.env.BOXES) await this.guard.boxOver(run, whole)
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
    const isolate = this.scriptName(id)
    const load = () =>
      this.env.LOADER.get(isolate, async () => ({
        ...foreign,
        mainModule: "main.js",
        modules: whole(await code()),
        env: {},
        globalOutbound: exports.Net({ props: { script: machine } }),
        // Said, so that a script that never stops computing is ended whatever the default is.
        limits: { cpuMs: partMs, subRequests },
        tails: [exports.Measured({ props: { machine, isolate } })],
      })).getEntrypoint() as Script
    return counted(this.env.GUARDS, machine, { isolate, most: partMs, asks }, () => use(load()))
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

  /**
   * Asks a job's own check who calls, for a stranger's request: with no network at all, and little time.
   * Its isolate stays for the next, as a service may have to be answered in a few seconds.
   */
  check(
    id: string,
    code: () => Promise<Modules>,
    call: Omit<CheckCall, "code">,
    /** Whether somebody was let in lately from where the caller is: those have a part of their own (limits.ts). */
    known: boolean,
  ): Promise<string> {
    const { machine } = this.ctx.props
    const isolate = `check:${known ? "known" : "new"}:${machine}:${id}:${version}`
    const load = () =>
      this.env.LOADER.get(isolate, async () => ({
        ...foreign,
        mainModule: "main.js",
        modules: ofCheck(await code()),
        env: {},
        globalOutbound: null,
        limits: { cpuMs: checkMs, subRequests: 1 },
        tails: [this.ctx.exports.Measured({ props: { machine, isolate } })],
      })).getEntrypoint() as unknown as { check(call: Omit<CheckCall, "code">): Promise<string> }
    return counted(this.env.GUARDS, machine, { isolate, most: checkMs, asks: true }, () =>
      load().check(call),
    )
  }

  /** Whether a connected server's schemas are sound, and what is given fits them (apps/schema.ts). */
  schema(request: string): Promise<boolean> {
    const { machine } = this.ctx.props
    const name = `schema:${machine}:${version}`
    // One for all of a machine's checks: nothing of one stays for the next, and each has the limit.
    const load = () =>
      this.env.LOADER.get(name, () => ({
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
      load().check(request),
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
    const load = () =>
      this.env.LOADER.get(name, () => ({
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
            load().run(tools, calls),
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
 * All the network a machine and its scripts have, and every request is counted by the guard, which may
 * refuse it (`reaches`). A place that a site sends them on to is asked for anew, and is looked at and
 * counted as the first was. Nothing is kept in Cloudflare's cache, which is one for every account
 * here, whatever a script asks for in its request (`cf`).
 *
 * `machine`: whose request it is. `script`: the same, where a script or program asks. It reaches no
 * webhook of its own machine: what it started there would be nobody's doing, however many led to it
 * (agents.ts, `runDepth`). Of the hosts of whoever runs the cloud, nothing of a machine's reaches more
 * than what is there for anybody: machines' webhooks, the files of its own pages and the public pages.
 *
 * What goes on for longer than an answer takes, a socket or a stream, is ended as the machine rests or
 * loses its way out: Cloudflare doesn't end what runs for having nobody who waits for it.
 *
 * `deployed`: only for what the deployment itself names, its models, which it may have beside it.
 * Those are neither counted nor changed.
 */
export class Net extends WorkerEntrypoint<
  Env,
  { readonly deployed?: true; readonly machine?: string; readonly script?: string }
> {
  override async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url)
    const { deployed, script, machine = script } = this.ctx.props
    const no = (why: string, status = 403) =>
      new Response(`throne: ${why}`, { status, headers: { "x-throne-refused": "1" } })
    if (script !== undefined && isHookOf(script, url))
      return no(
        "a script calls no webhook of its own throne. Start the job with start or call, or push to it with push.",
      )
    if (
      machine !== undefined &&
      among(url.hostname, ownHosts(this.env)) &&
      !isAnyHook(url) &&
      ownFrame(url.pathname, machine) === undefined &&
      !(/^(GET|HEAD)$/.test(request.method) && publicPage(url, this.env.OWN_PUBLIC))
    )
      return no(
        "that address of the cloud's own is not reached from here: only webhooks, public pages and your own pages are",
      )
    if (!deployed) {
      if (!isPublic(url)) return no(`the cloud reaches public addresses only, not ${url.host}`)
      // Without one there is nobody to count it: nothing of the cloud's asks so.
      if (machine === undefined) return no("this request is nobody's")
      const { GUARDS } = this.env
      // Word to the person's own devices, which no script sends.
      const person = script === undefined && isPushService(url.hostname)
      const refused = await GUARDS.get(GUARDS.idFromString(machine)).reaches(person)
      if (refused) return no(refused, 429)
    }
    const { method, headers, body, signal } = request
    const init = {
      method,
      headers: deployed ? headers : unnamed(headers),
      body,
      signal,
      redirect: "manual",
      cache: "no-store",
      cf: { cacheEverything: false },
    } as RequestInit
    if (deployed || machine === undefined) return this.out(url, init)
    const stop = new AbortController()
    // One that is soon answered is not worth holding.
    const off = this.whenOff(machine, () => stop.abort(new Error("throne: switched off")), slowMs)
    let got: Response
    try {
      got = await this.out(url, { ...init, signal: AbortSignal.any([signal, stop.signal]) })
    } finally {
      off()
    }
    if ((got as { webSocket?: unknown }).webSocket) return this.socket(got, machine)
    // One whose length is known is soon over, and nothing more goes out for it.
    if (!got.body || got.headers.has("content-length")) return got
    const { readable, writable } = new TransformStream()
    const cut = new AbortController()
    const over = this.whenOff(machine, () => cut.abort(new Error("throne: switched off")))
    this.ctx.waitUntil(
      got.body
        .pipeTo(writable, { signal: cut.signal })
        .catch(() => undefined)
        .finally(over),
    )
    return new Response(readable, got)
  }
  /**
   * Calls `cut` once the machine reaches nobody any more: its guard is asked, `after` so long, and
   * answers when that comes (guard.ts, `hold`). A guard that is begun anew, as with each deploy, or too
   * busy for a moment is asked once more, of a new stub; only where that fails too is it a cut. Answers
   * how to let go.
   */
  private whenOff(machine: string, cut: () => void, after = 0): () => void {
    const { GUARDS } = this.env
    const guard = () => GUARDS.get(GUARDS.idFromString(machine))
    const id = crypto.randomUUID()
    let held = false
    let over = false
    let failed = 0
    let later: ReturnType<typeof setTimeout> | undefined
    const ask = () => {
      held = true
      const at = Date.now()
      void Promise.resolve()
        .then(() => guard().hold(id))
        .then(
          (off) => {
            if (off && !over) cut()
          },
          () => {
            if (over) return
            // One that was held for a while had not failed before.
            failed = Date.now() - at > steadyMs ? 1 : failed + 1
            if (failed > 1) cut()
            else later = setTimeout(ask, againMs)
          },
        )
    }
    if (after > 0) later = setTimeout(ask, after)
    else ask()
    return () => {
      if (over) return
      over = true
      clearTimeout(later)
      if (held)
        this.ctx.waitUntil(
          Promise.resolve()
            .then(() => guard().release(id))
            .catch(() => undefined),
        )
    }
  }
  /** A socket of the far side's, handed on through one of this Worker's own, which can end it. */
  private socket(got: Response, machine: string): Response {
    const far = (got as unknown as { webSocket: WebSocket & { accept(): void } }).webSocket
    const { 0: near, 1: here } = new WebSocketPair()
    far.accept()
    here.accept()
    far.binaryType = "arraybuffer"
    here.binaryType = "arraybuffer"
    let over = () => {}
    const end = (code?: number, reason?: string) => {
      over()
      for (const one of [far, here])
        try {
          one.close(code, reason)
        } catch {
          // A code that is only ever heard, or it is closed.
          try {
            one.close()
          } catch {}
        }
    }
    over = this.whenOff(machine, () => end(1001, "throne: switched off"))
    for (const [from, to] of [
      [far, here],
      [here, far],
    ] as const) {
      from.addEventListener("message", ({ data }) => {
        try {
          to.send(data as string)
        } catch {
          end()
        }
      })
      from.addEventListener("close", ({ code, reason }) => end(code, reason))
      from.addEventListener("error", () => end())
    }
    return new Response(null, { status: 101, headers: got.headers, webSocket: near })
  }
  /** Past every check. */
  protected out(url: URL, init: RequestInit): Promise<Response> {
    return fetch(url.href, init)
  }
}
