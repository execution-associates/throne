// Jobs as actions (/api/jobs… and the tools of the same names): jobs, their
// triggers, and their runs with steps and logs. A webhook's key or secret is
// answered once, when it is made, rotated or given another auth kind, and
// never listed.
import { overLink } from "../gateway/http.ts"
import { isMasked, maskRefusal } from "../managed/masks.ts"
import { jobUiHelp, type JobUi } from "@throne/protocol"
import { randomBytes } from "node:crypto"
import { Schema } from "effect"
import { action, ActionError, type ThroneAction } from "../actions.ts"
import { AlertRule, type JobAlerts } from "./alerts.ts"
import { type JobRunner, runLog } from "./runner.ts"
import type { Services } from "./services.ts"
import { pipelineActions, pathOf } from "./pipeline-view.ts"
import { type Along, contractOf, type Pipelines, type Wiring } from "./pipeline.ts"
import { differing } from "./graph.ts"
import type { Build } from "./build.ts"
import { shapeOf, type ShapeStep } from "./shape.ts"
import { answers, shortJob } from "../short-lists.ts"
import {
  checkSpec,
  type Edit,
  editFiles,
  EventConfig,
  filesOf,
  hooksOf,
  importsOf,
  JobSettings,
  type JobSpec,
  kindOf,
  mainFile,
  ScheduleConfig,
  secretsOf,
  ServiceSpec,
  SpecError,
  starterPipeline,
  starterScript,
} from "./spec.ts"
import { type HookDeps, serveJobHook, signedHeaders } from "./hook.ts"
import {
  type HookAuth,
  type Job,
  JobError,
  type JobStore,
  type OwnerKind,
  type RunStatus,
  type Trigger,
} from "./store.ts"

const S = Schema
const optional = Schema.optionalKey

// A GET's arguments come as the query's strings.
const Count = S.Union([S.Number, S.String])
const Flag = S.Union([S.Boolean, S.String])
const count = (value: number | string | undefined) =>
  value === undefined || value === "" ? undefined : Number(value)
const flag = (value: boolean | string | undefined) => value === true || value === "true"

const refused = (error: unknown): never => {
  if (error instanceof JobError) throw new ActionError(error.message, error.status)
  if (error instanceof SpecError) throw new ActionError(error.message, 400)
  throw error
}

const guarded =
  <A, R>(run: (args: A) => Promise<R>) =>
  async (args: A): Promise<R> => {
    try {
      return await run(args)
    } catch (error) {
      return refused(error)
    }
  }

const WebhookConfig = S.Struct({
  check: optional(S.Boolean),
  secrets: optional(S.Array(S.String)),
  get: optional(S.Boolean),
  answer_seconds: optional(S.Number),
})
const scriptHelp =
  'A job is written with Effect and throne\'s library, main.ts: `import { Effect, Schema } from "effect"; import { Script, Step } from "throne"; export default Script.make("name", { input: Schema.Struct({...}), output: Schema.Struct({...}), run: Effect.fn(function* (input) { const rows = yield* Step.run("read", readRows); return {...} }) })`. input and output are its contract (any JSON when left out): values are checked by them as they come and go, and throne keeps them with the revision. Its types are checked as it is saved, with TypeScript\'s strict rules: a save with a type error is refused, and rejected says where. For a job others name, put `export const resize = Script.define("resize", { input, output })` in a file of its own (parts.ts), give both sides that file, and export default resize.handler((input) => effect); then resize.call(input) runs it and answers what it answered, failing with CallError when it fails, and resize.start(input) does not wait. A change to a contract is saved with everything that uses it: save_jobs. Step.run(name, [{description, retries, backoff, timeout, error, retryWhen, success}], effect) does work once per run and keeps its answer: a replay (after a sleep, a wait, a restart) answers it without running it again, so keep what touches the world in steps, and what is outside them the same on every replay. A step\'s answer is JSON, or give its `success` schema; a step that can fail names how in `error` (a Schema.TaggedError), and that failure is the same after a replay, so catchTag works on it. Step.forEach(items, (item) => effect, {concurrency}) runs steps for each of a list. sleep("2 hours") and waitFor(topic, {schema, timeout}) wait through restarts with the script stopped (send_run_event wakes a waitFor); Effect.sleep and Effect.retry last only while it runs, so they belong inside a step, and sleep, waitFor and call between steps, never in one. A step\'s timeout interrupts its work before the next try, as losing an Effect.race does. secret("NAME") is one its settings name, as a Redacted value; self is this run. Command.run([program, ...args], {cwd, env, stdin, log, files, keep}) runs a program: files are the paths it needs, looked for before it begins, and keep those it leaves; Command.unit("x.service") a systemd user unit, waiting until it ends. tellBot(name, text) messages a bot once; push("NAME", {id, title, from, text, note, data, facts}) sends to a webhook its settings bind as NAME, once; agent({repo, prompt}) starts an agent (repo "scratch" for an empty folder; model, effort and archiveWhenFinished as create_agent takes them), whose done({timeout}) waits until it stops working; ask({state, questions}) asks a decision model. Each fails with ThroneError. Give each a short literal description where it takes one: Shape shows it. For a drawing of your own, `import type { Workflow } from "throne"` and `export const workflow = [{id:"read", description:"Read notes"}, {id:"save", description:"Record totals", step:"window"}] satisfies Workflow`: display only, step linking a stage to a step\'s name, next:{"More":"read","Done":"save"} to branch, next:{} to stop. It takes no npm packages but effect, only its own files and the modules Bun and Node come with. It runs on this machine as throne\'s user. A restart of throne never fails a run: the part it cut off runs again when throne starts. A step\'s retries try that step again; settings.retries runs a whole failed run again. A webhook whose callers prove themselves in a way of their own, or first ask something, is checked by a second file, webhook.ts, which runs on each request before a run begins, at once (no async, no network, no log, half a second) and imports only throne/webhook: `import { accept, answer, check, json, refuse, signed } from "throne/webhook"; export default check(({ headers, body, bytes, query, at }, secrets) => { const said = json(body) as { type?: string; challenge?: string; id?: string } | undefined; if (said?.type === "hello") return answer({ body: said.challenge }); const time = headers["x-time"]; return signed({ secret: secrets.NAME!, signature: headers["x-signature"], prefix: "v0=", message: ["v0:", time ?? "", ":", bytes], time }) ? accept(said?.id ? { id: said.id } : {}) : refuse("signature") })`. signed compares an HMAC (algorithm sha256, sha1 or sha512; encoding hex or base64) safely over the parts the service signs, and refuses a time over five minutes off (within: seconds); a request signed so begins one run, sent again or not: where a service signs neither a time nor an id, two deliveries that are alike are one, and last_check says duplicate; accept takes the delivery\'s own id beside that, only one that is itself signed, and input, the run\'s instead of the body; json is the body read, undefined where it is none; refuse answers 401 and answer what it says, and neither begins a run. add_trigger then has {check: true, secrets: ["NAME"]}, of those the settings name; get_job\'s last_check and test_webhook say what it came to.'

const pipelineHelp =
  'Makes it a pipeline, which wires scripts and services together: throne moves items along that wiring and draws it. main.ts: `import { Pipeline } from "throne"; import * as parts from "./parts.ts"; export default Pipeline.make("name", [ ...lines ])`. It only wires, and is read once at each save; its parts are the definitions (Script.define, Service.define) their own jobs are written from, so the types say whether one takes what the one before gives, and a save is refused where it does not or where a job has another contract. Where items come from: Pipeline.from(service, {title}): what it emits, title being what the map calls it; every("5 minutes", script), cron(expr, zone, script), event("ask_changed" | "run_ended" | "agent_idle", match, script): what the script answers, each with an id once (a schedule gives it {due}, an event the event); started(script): what it answers whenever something of its own starts it; webhook(name, schema), an existing one; merge("name", [a, b]). botJob(name) shows a bot\'s job, its bot still in charge. On the way: .to(script, {title, atOnce}) goes on with its answers, a list one by one, null not at all; .where({field, op, value}); .gather({by: "facts.thread", quiet: "30 seconds", most: "5 minutes"}) before a script that takes a list; .decide("name", {rules, otherwise, questions, model, context: text or a script that answers it}) then .on("deliver" | "digest" | "log"); .digest(["06:00"], {zone}); .instructions(text); .expect({within: "10 minutes", every: "1 day"}) alerts when that line is stuck. Where they end: .to(Pipeline.duet(channel)), bot(name), project(name), which read an item\'s text (or note), title and from. A field is a path into the item, checked against its type. For one that is called and answers: `export const grow = Pipeline.define("grow", {input, output})`, and export default grow.wire(({input, answer}) => [input.to(double).to(answer)]); then grow.call(input), run_job, or .to(grow) in another. The jobs and webhooks it names must be there first. A save that takes away a line items still wait on is refused.'

const triggerHelp =
  'schedule: {cron: "30 7 * * 1-5", time_zone: "America/Los_Angeles"} | {once_at: ISO time} | {every_seconds}; webhook: {} (answers its key or secret once; auth says how callers prove themselves), or {check: true, secrets: ["NAME"]} (and get: true if it asks by GET, which the check can only answer) where a service signs in a way of its own or asks something first: the job\'s webhook.ts says who may call (create_job says how to write it) and there is no key; {answer_seconds: 1 to 10} keeps the caller waiting that long for the run\'s answer, {status, headers, body}, and else answers 202; event: {event: "agent_idle" | "run_ended" | "ask_changed", match?: {repo, title, job, status, kind, source, state, asker, ask_id}}; an ask_changed run\'s input carries the change\'s ask_id, kind (raised, revised, answered, dismissed, reopened, expired, withdrawn), source (agent or bot), state, asker and the whole ask (alert: true on throne\'s own notices, which take no answer)'

export function jobActions(deps: {
  readonly store: JobStore
  readonly runner: JobRunner
  /** What keeps the service jobs running. */
  readonly services?: Services
  readonly alerts?: JobAlerts
  readonly pipelines?: Pipelines
  /** Who is making a job: an agent's terminal, else the person. */
  readonly owner?: () => { kind: OwnerKind; name: string }
  /** What the webhooks are served with (hook.ts): test_webhook sends through it. */
  readonly hooks?: HookDeps
  /** The webhooks a job names, each by its id: made when it says how and there is none, else refused. */
  readonly bind?: (
    given: NonNullable<JobSettings["hooks"]>,
    /** The ids it is bound to already: one whose webhook is gone does not stop another change. */
    had: ReadonlyArray<string>,
    /** The job, when there is one already: a webhook that starts it is refused. */
    job?: { readonly id: string; readonly name: string },
  ) => Promise<Record<string, string>>
  /** What the webhooks with these ids are called now; one that is gone is left out. */
  readonly hookNames?: (ids: ReadonlyArray<string>) => Promise<ReadonlyMap<string, string>>
  /** A webhook's path, where it is not `/hooks/jobs/<trigger>`. */
  readonly hookPath?: (trigger: string) => string
  /** The whole address that a path of throne's is reached at from outside. */
  readonly url?: (path: string) => string
  /** Where jobs run, when it is not a machine: what to know of it, and why a job cannot be there. */
  readonly here?: {
    readonly note: string
    readonly refuses: (spec: JobSpec) => string | undefined
  }
}): ReadonlyArray<ThroneAction> {
  const { store, runner, services, pipelines } = deps
  const Auth = S.Literals(["bearer", "standard", "github"]).annotate({
    description:
      "A webhook's auth kind. bearer (the default): POST with authorization: Bearer <key>. standard: Standard Webhooks, signed with its whsec_ secret (webhook-id, webhook-timestamp within 5 minutes, webhook-signature v1,<base64 HMAC-SHA256 of id.timestamp.body>); a webhook-id seen before is refused (409). github: GitHub's X-Hub-Signature-256 (sha256=<hex HMAC-SHA256 of the body>) with its secret, set as the GitHub webhook's secret; an X-GitHub-Delivery seen before is refused (409).",
  })
  /** A webhook's key or secret as it is answered, this once. */
  const answered = (id: string, key: string, auth: HookAuth) => ({
    webhook: { path: deps.hookPath?.(id) ?? `/hooks/jobs/${id}`, key, auth },
  })
  /** Where a webhook without a key is, for whoever gives the service its address. */
  const whole = (id: string) => {
    const path = deps.hookPath?.(id) ?? `/hooks/jobs/${id}`
    return { path, ...(deps.url ? { url: deps.url(path) } : {}) }
  }
  /** A trigger as it is shown: with its address, where that says more than its id, and what its check last came to. */
  const shown = (trigger: Trigger) => {
    if (trigger.kind !== "webhook") return trigger
    const last = deps.hooks?.checks?.last.get(trigger.id)
    return {
      ...trigger,
      ...(deps.hookPath ? { path: deps.hookPath(trigger.id) } : {}),
      ...(last === undefined ? {} : { last_check: last }),
    }
  }
  /** Refuses what cannot run where jobs run. */
  const allowed = (spec: JobSpec) => {
    const why = deps.here?.refuses(spec)
    if (why !== undefined) throw new JobError(why, 422)
  }
  const note = deps.here ? ` ${deps.here.note}` : ""
  const owner = deps.owner ?? (() => ({ kind: "person" as const, name: "you" }))
  // The index polls every job. Parse a revision once, retaining no source or AST.
  const shapes = new Map<string, readonly ShapeStep[]>()
  const shape = (id: string, revision: number, code: string) => {
    const key = `${id}:${revision}`
    const cached = shapes.get(key)
    if (cached) return cached
    const steps = shapeOf(code)
    if (shapes.size >= 256) shapes.delete(shapes.keys().next().value!)
    shapes.set(key, steps)
    return steps
  }
  /** Settings as they are kept: each webhook by its id. */
  const bound = async <T extends JobSettings | undefined>(settings: T, job?: Job): Promise<T> => {
    const was = job?.spec
    if (settings?.hooks === undefined) return settings
    if (!deps.bind) throw new JobError("webhooks cannot be bound yet", 503)
    return {
      ...settings,
      hooks: await deps.bind(settings.hooks, was ? hooksOf(was).map(([, id]) => id) : [], job),
    }
  }
  const hooksView = async (spec: JobSpec) => {
    const hooks = hooksOf(spec)
    if (hooks.length === 0) return []
    const names = (await deps.hookNames?.(hooks.map(([, id]) => id))) ?? new Map<string, string>()
    return hooks.map(([as, id]) => ({ as, id, name: names.get(id) ?? null }))
  }
  const serviceView = async (job: Job) =>
    job.spec.service ? { service: (await services?.views())?.get(job.id) ?? null } : {}
  const jobView = async (ref: string) => {
    const job = await store.must(ref)
    const view = (await store.list()).find((one) => one.id === job.id)!
    return {
      job: {
        ...view,
        triggers: view.triggers.map(shown),
        secrets: secretsOf(view.spec),
        hooks: await hooksView(view.spec),
        shape: shape(view.id, view.revision, view.spec.code),
        imports: importsOf(view.spec.code),
        build: (await store.buildOf(job.id, job.revision)) ?? null,
        ...(await serviceView(view)),
      },
    }
  }
  /**
   * Waits for a service to come up as it now is. One that does not says why,
   * with the end of its log; when it ran well before (`back`), that revision
   * is made live again.
   */
  const cameUp = async (jobId: string, back?: number) => {
    const job = await store.must(jobId)
    if (!services || !job.spec.service || !job.enabled) return {}
    const how = await services.settled(job.id, job.revision)
    if (how === undefined || how.ok) return {}
    const failed = job.revision
    // The run that failed: by now the service may have started the next.
    const run = how.run ?? (await store.runs({ job: job.id, limit: 1 }))[0]?.id
    const log = run ? (await store.readLog(run, runLog)).split("\n").slice(-40).join("\n") : ""
    if (back === undefined) return { unhealthy: { error: how.error, log } }
    // Put back as a new revision, so the live one is always the newest.
    const rejected = await putBack([{ id: job.id, to: back }])
    if (rejected) return { unhealthy: { error: how.error, log, not_put_back: rejected.error } }
    await services.settled(job.id, (await store.must(job.id)).revision)
    return { rolled_back: { revision: failed, to: back, error: how.error, log } }
  }
  /** Saved and built: a revision whose packages did not install says why, and runs fail until fixed. */
  const saved = async (id: string) => {
    const job = await store.must(id)
    const build = await runner.build(job.id, job.revision)
    if (job.spec.pipeline)
      try {
        // One whose wiring fails was never there: there is nothing of it to run or draw.
        if (!pipelines) throw new JobError("pipelines are not running yet", 503)
        if (!build.ok || !build.graph) throw new JobError(build.error ?? "it wires nothing", 422)
        await pipelines.install(job, job.revision, await pipelines.place(job, build.graph))
        if (!job.enabled) await pipelines.turned(job.id, false)
      } catch (error) {
        await store.remove(job.id)
        throw error
      }
    const up = await cameUp(job.id)
    return { ...(await jobView(job.id)), ...up }
  }
  /** Builds a new revision and makes it live; when it does not build, the job stays as it was. */
  const release = (current: Job, spec: JobSpec, from?: number) =>
    releaseAll([{ current, spec, ...(from === undefined ? {} : { from }) }])
  /** What was live before, live again as it was built: it fitted then, so nothing else has a say. */
  const putBack = async (all: ReadonlyArray<{ id: string; to: number }>) =>
    releaseAll(
      await Promise.all(
        all.map(async ({ id, to }) => ({
          current: await store.must(id),
          spec: await store.specAt(id, to),
          from: to,
        })),
      ),
      true,
    )
  /** Several at once, all of them or none: each is held to what the others will be. */
  const releaseAll = async (
    all: ReadonlyArray<{
      current: Job
      spec: JobSpec
      /** The revision it is again: its folder is used as it is, while it is there. */
      from?: number
    }>,
    back = false,
  ) => {
    const drafts: Array<{ current: Job; revision: number; build: Build }> = []
    const drop = () =>
      Promise.all(
        drafts.map(({ current, revision }) =>
          store.discard(current.id, revision).catch(() => undefined),
        ),
      )
    const said = (job: Job, error: string) => ({
      error: all.length > 1 ? `${job.name}: ${error}` : error,
    })
    try {
      // Each to its end, so that what is dropped is all there is.
      const tried = await Promise.allSettled(
        all.map(async ({ current, spec, from }) => {
          const revision = await store.draft(current.id, spec, current.revision, from !== undefined)
          const draft = { current, revision, build: { ok: false, at: 0 } as Build }
          drafts.push(draft)
          draft.build =
            (from === undefined ? undefined : await runner.reuse(current.id, from, revision)) ??
            (await runner.build(current.id, revision))
          return draft
        }),
      )
      const made = tried.map((one) => {
        if (one.status === "rejected") throw one.reason
        return one.value
      })
      const ill = made.find(({ build }) => !build.ok)
      if (ill) {
        await drop()
        return said(ill.current, ill.build.error ?? "it did not build")
      }
      const along: Along = new Map(made.map(({ current, build }) => [current.id, build]))
      const placed = new Map<string, Wiring>()
      /** Why one of them would not fit what is live, or what goes live with it. */
      const unfit = async (): Promise<{ error: string } | undefined> => {
        if (back || !pipelines) return undefined
        for (const { current, build } of made) {
          const next = contractOf(build)
          const breaks = await pipelines.breaks(current, next, along)
          if (breaks !== undefined) return said(current, breaks)
          const had = contractOf(await store.buildOf(current.id, current.revision))
          if (had === undefined || next === undefined || differing(had, next) !== "input") continue
          // What waits was made for the input it had.
          const n = await pipelines.coming(current.id)
          if (n > 0)
            return said(
              current,
              `${n} ${n === 1 ? "item is" : "items are"} on the way to it, made for the input it has now: let them through first, holding what comes before`,
            )
        }
        return undefined
      }
      const early = await unfit()
      if (early) {
        await drop()
        return early
      }
      for (const { current, build } of made)
        if (build.graph && pipelines)
          placed.set(current.id, await pipelines.place(current, build.graph, along))
      let late: { error: string } | undefined
      await store.db.tx(async () => {
        // Asked again where no other save can come between.
        late = await unfit()
        if (late) return
        for (const wiring of placed.values()) if (!back) await pipelines?.fits(wiring, along)
        for (const { current, revision } of made) {
          const wiring = placed.get(current.id)
          await store.promote(
            current.id,
            revision,
            current.revision,
            wiring && pipelines ? () => pipelines.install(current, revision, wiring) : undefined,
          )
        }
      })
      if (late) {
        await drop()
        return late
      }
      if (placed.size > 0) pipelines?.poke()
      return undefined
    } catch (error) {
      await drop()
      throw error
    }
  }
  /** Refuses what a job cannot become: a service with triggers, or on another's port. */
  const fits = async (current: Job, spec: JobSpec) => {
    if (kindOf(spec) !== kindOf(current.spec)) {
      if (current.spec.pipeline || spec.pipeline)
        throw new JobError(
          "a pipeline stays one, and nothing else becomes one: make another job",
          409,
        )
      const using = (await pipelines?.using(current.id)) ?? []
      if (using.length > 0)
        throw new JobError(
          `${using.map((one) => one.name).join(", ")} has it as a ${kindOf(current.spec)}`,
          409,
        )
    }
    if (spec.service && !current.spec.service) {
      const { triggers } = (await store.list()).find((one) => one.id === current.id)!
      if (triggers.length > 0) {
        throw new JobError("nothing fires a service: remove its triggers first", 409)
      }
    }
    await services?.checkPort(spec.service?.port, current.id)
  }
  /** Whether it is a service that runs well now: then a change that does not is undone. */
  const well = async (current: Job) =>
    current.enabled && (await services?.views())?.get(current.id)?.state === "healthy"
  /** What a job's files become: code is main.ts, a null file goes, edits come last. */
  const written = (
    had: Readonly<Record<string, string>>,
    code: string | undefined,
    files: Readonly<Record<string, string | null>> | undefined,
    edits: ReadonlyArray<Edit> = [],
  ): Pick<JobSpec, "code" | "files"> => {
    if (code !== undefined && files?.[mainFile] !== undefined) {
      throw new JobError(`give ${mainFile} in code or in files, not both`)
    }
    const next: Record<string, string> = {
      ...had,
      ...(code === undefined ? {} : { [mainFile]: code }),
    }
    for (const [path, text] of Object.entries(files ?? {})) {
      if (text === null) delete next[path]
      else next[path] = text
    }
    const { [mainFile]: main, ...others } = editFiles(next, edits)
    if (main === undefined) throw new JobError(`a job needs its ${mainFile}`)
    return { code: main, ...(Object.keys(others).length === 0 ? {} : { files: others }) }
  }
  const checked = async (spec: JobSpec) => {
    const { ok, error } = await runner.check(checkSpec(spec))
    return { check: { ok, ...(error === undefined ? {} : { error }) } }
  }
  const Files = S.Record(S.String, S.NullOr(S.String)).annotate({
    description:
      'Its files by path, {"main.ts": ..., "lib/read.ts": ...}, up to 2 MB together; import them as "./lib/read.ts". Only those given change, and null removes one. code is the same as main.ts.',
  })
  const Dependencies = S.Record(S.String, S.String).annotate({
    description:
      "npm packages by name and version. A job takes none: any is refused. effect is there already.",
  })
  const Check = S.Boolean.annotate({
    description:
      "Only build it and answer check: {ok, error}, saving nothing. It finds syntax errors, imports that do not resolve and type errors.",
  })
  const Settings = JobSettings.annotate({
    description:
      'secrets: names of Connections › Secrets it reads; hooks: the webhooks it pushes to, each under the name its script has for it, {"ORDERS": "shop-orders"} by the webhook\'s name (list_webhooks), or {"ORDERS": {"name": "shop-orders", "to": {"duet": "Claude"}}} (or {"project": "<Claude project>"}, {"bot": ...}, {"agent": ...}) to make it when there is none; input: the input a run gets when none is given; one_at_a_time; timeout_seconds; retries: 0 to 10, how many times a failed run runs again by itself, as a new run (trigger_kind retry, forked_from the one that failed, attempt one more), a restart in between or not (not a cancelled or timed-out run, nor one another run started); retry_backoff_seconds: 0 to 86400, seconds before the first retry, doubled for each after (30 by default). A retry waits while a one_at_a_time job has a run going; a failed-run alert is sent only when the last try fails.',
  })
  const Service = ServiceSpec.annotate({
    description:
      'Makes it a service: a program kept running, not one that runs and ends. main.ts: `export default Service.make("name", { run: effect, fetch: (request) => Response })`, either or both: fetch (as a Hono app has) is served on 127.0.0.1 at port, run keeps going. One that is a part of pipelines: `export const inbox = Service.define("inbox", { emits: Message })` in a file it shares with them, and export default inbox.handler(stream), a Stream of what it finds, or inbox.handler((emit) => effect) to move its place in the source after each emit. port: "auto" (kept once chosen) or a number, needed for fetch; health: {http: "/healthz"} by default when it has a port, asked every 10 seconds; env: plain values; restart: "always" (default), "on_failure" or "never". It gets PORT and STATE_DIR, a folder of its own that outlives revisions. In it Step.run only runs its effect, sleep waits, and waitFor and triggers are not there. An emitted item is kept once emit returns, and one with an id is taken once. enabled starts and stops it, restart_service starts it again. Saving waits until it is healthy: when an update is not, the revision before is put back and rolled_back says why, with its log.',
  })
  const Pipeline = S.Literal(true).annotate({
    description: pipelineHelp,
  })
  const Ui = S.NullOr(S.Unknown).annotate({
    description:
      "The job's UI tab: {spec: a json-render spec} or {html: a whole document}; null removes it (update_job).",
  })
  return [
    action({
      name: "list_jobs",
      description:
        "Throne's jobs in short: each one's name, what it is for, whether it is on, what starts it, its next and last run, and a service's state. `q` keeps those with its words in their name, description or owner. get_job has the rest of one; `full` answers every script, trigger and recent run of all of them, which is megabytes.",
      method: "GET",
      path: "jobs",
      input: S.Struct({ q: optional(S.String), full: optional(Flag) }),
      toolArgs: { full: false },
      run: async ({ q, full }) => {
        const up = await services?.views()
        const found = (await store.list()).filter((job) =>
          answers(q, job.name, job.description, job.owner),
        )
        if (full !== undefined && !flag(full))
          return {
            jobs: found.map((job) =>
              shortJob({
                ...job,
                ...(job.spec.service ? { service: up?.get(job.id) ?? null } : {}),
              }),
            ),
          }
        const jobs = found.map((job) => ({
          ...job,
          triggers: job.triggers.map(shown),
          ...(job.spec.service ? { service: up?.get(job.id) ?? null } : {}),
          shape: shape(job.id, job.revision, job.spec.code),
        }))
        return { jobs }
      },
    }),
    action({
      name: "get_job",
      description:
        "One job by its name or id: its script, its shape (the steps it names), its packages and how they installed, triggers, secrets and last runs.",
      method: "GET",
      path: "jobs/:job",
      input: S.Struct({ job: S.String }),
      run: guarded(({ job }) => jobView(job)),
    }),
    action({
      name: "create_job",
      description: `Make a job.${note} name: 1 to 64 letters, digits, spaces, _, . and -. code: its script (a starter when left out). ${scriptHelp} Saving builds it; build says how that went. Add what fires it with add_trigger; run_job runs it now. ${jobUiHelp}`,
      method: "POST",
      path: "jobs",
      input: S.Struct({
        name: S.String,
        description: optional(S.String),
        code: optional(S.String),
        files: optional(Files),
        dependencies: optional(Dependencies),
        settings: optional(Settings),
        service: optional(Service),
        pipeline: optional(Pipeline),
        ui: optional(Ui),
        enabled: optional(S.Boolean),
        check: optional(Check),
      }),
      run: guarded(
        async ({ code, files, dependencies, settings, service, pipeline, ui, check, ...rest }) => {
          const who = owner()
          const text = written(
            { [mainFile]: pipeline ? starterPipeline : starterScript },
            code,
            files,
          )
          const spec: JobSpec = {
            ...text,
            ...(dependencies === undefined ? {} : { dependencies }),
            ...(settings === undefined ? {} : { settings }),
            ...(service === undefined ? {} : { service }),
            ...(pipeline ? { pipeline: true } : {}),
            ...(ui === undefined || ui === null ? {} : { ui: ui as JobUi }),
          }
          allowed(spec)
          if (check === true) return checked(spec)
          await services?.checkPort(service?.port)
          const job = await store.create({
            ...rest,
            spec: settings === undefined ? spec : { ...spec, settings: await bound(settings) },
            owner_kind: who.kind,
            owner: who.name,
          })
          return saved(job.id)
        },
      ),
    }),
    action({
      name: "update_job",
      description:
        "Change a job: its name, description, whether it is on (enabled), or its code, files, settings or ui. For a small change give edits. A change to what it runs is a new revision, built before it goes live: when it does not build, nothing changes and rejected says why. Runs going keep the revision they started on. " +
        jobUiHelp +
        note,
      method: "PATCH",
      path: "jobs/:job",
      input: S.Struct({
        job: S.String,
        name: optional(S.String),
        description: optional(S.String),
        enabled: optional(S.Boolean),
        code: optional(S.String),
        files: optional(Files),
        dependencies: optional(Dependencies),
        edits: optional(
          S.Array(S.Struct({ file: optional(S.String), old: S.String, new: S.String })).annotate({
            description:
              "Replacements made in turn, after code and files: old must occur exactly once in file (main.ts when left out).",
          }),
        ),
        revision: optional(
          S.Number.annotate({
            description:
              "The revision this change was written against (get_job's): refused when the job has a newer one.",
          }),
        ),
        settings: optional(Settings),
        service: optional(Service),
        ui: optional(Ui),
        check: optional(Check),
      }),
      run: guarded(
        async ({
          job,
          code,
          files,
          dependencies,
          edits,
          revision,
          settings,
          service,
          ui,
          check,
          ...patch
        }) => {
          const current = await store.must(job)
          const base = revision ?? current.revision
          if (base !== current.revision) {
            throw new JobError(
              `${current.name} is at revision ${current.revision}, not ${base}: read it again`,
              409,
            )
          }
          const text = written(filesOf(current.spec), code, files, edits)
          const bot = current.spec.bot
          if (bot && (text.code !== current.spec.code || text.files !== undefined)) {
            throw new JobError("a bot job's script is throne's: it fires its bot", 422)
          }
          const changes = [code, files, dependencies, edits, settings, service, ui].some(
            (one) => one !== undefined,
          )
          const { files: _files, ui: hadUi, ...kept } = current.spec
          const nextUi = ui === undefined ? hadUi : ui === null ? undefined : (ui as JobUi)
          const next = {
            ...kept,
            ...text,
            ...(dependencies === undefined ? {} : { dependencies }),
            ...(settings === undefined ? {} : { settings }),
            ...(service === undefined ? {} : { service }),
            ...(nextUi === undefined ? {} : { ui: nextUi }),
          }
          allowed(next)
          if (check === true) return checked(next)
          if (patch.name !== undefined) await store.checkName(current, patch.name)
          await fits(current, next)
          const good = changes && (await well(current))
          if (changes) {
            const hooks = await bound(settings, current)
            const rejected = await release(
              current,
              hooks === undefined ? next : { ...next, settings: hooks },
            )
            if (rejected) return { ...(await jobView(current.id)), rejected }
          }
          if (Object.keys(patch).length > 0) {
            if (patch.enabled === true && !current.enabled) await pipelines?.rewind(current.id)
            await store.update(current.id, patch)
            if (current.spec.pipeline && pipelines) {
              if (patch.name !== undefined) await pipelines.renamed(current.id, patch.name.trim())
              if (patch.enabled !== undefined && patch.enabled !== current.enabled)
                await pipelines.turned(current.id, patch.enabled)
            }
          }
          const up =
            changes || (patch.enabled === true && !current.enabled)
              ? await cameUp(current.id, good ? current.revision : undefined)
              : {}
          return { ...(await jobView(current.id)), ...up }
        },
      ),
    }),
    action({
      name: "save_jobs",
      description:
        "Change the code of several jobs at once, all of them or none: for a change to what a script takes or gives, saved with the pipelines it is in and the scripts that call it. Each as update_job takes it: job, and its files (only those given change, null removes one). When one does not build, or does not fit another, nothing changes and rejected says why. When a service among them that was well does not come up, all of them are put back and rolled_back says for which.",
      method: "POST",
      path: "jobs-saved",
      input: S.Struct({
        jobs: S.Array(
          S.Struct({ job: S.String, revision: optional(S.Number), files: Files }),
        ).annotate({ description: "1 to 40 of them." }),
      }),
      run: guarded(async ({ jobs }) => {
        if (jobs.length === 0 || jobs.length > 40) throw new JobError("give 1 to 40 jobs")
        const all = await Promise.all(
          jobs.map(async ({ job, revision, files }) => {
            const current = await store.must(job)
            if (revision !== undefined && revision !== current.revision)
              throw new JobError(
                `${current.name} is at revision ${current.revision}, not ${revision}: read it again`,
                409,
              )
            if (current.spec.bot)
              throw new JobError(`${current.name}: a bot job's script is throne's`, 422)
            const { files: _files, ...kept } = current.spec
            const spec = { ...kept, ...written(filesOf(current.spec), undefined, files) }
            allowed(spec)
            checkSpec(spec)
            return { current, spec, good: await well(current) }
          }),
        )
        if (new Set(all.map(({ current }) => current.id)).size !== all.length)
          throw new JobError("each job once")
        const rejected = await releaseAll(all)
        if (rejected) return { rejected }
        const saved = await Promise.all(
          all.map(async ({ current, good }) => {
            const up = await cameUp(current.id)
            const { name, revision } = await store.must(current.id)
            return { name, revision, good, ...up }
          }),
        )
        // One that was well and is not takes all of them back with it.
        const ill = saved.filter((one) => one.good && "unhealthy" in one)
        if (ill.length > 0) {
          const kept = await putBack(
            all.map(({ current }) => ({ id: current.id, to: current.revision })),
          )
          return {
            saved: saved.map(({ good: _good, ...one }) => one),
            ...(kept
              ? { not_put_back: kept.error }
              : { rolled_back: { because: ill.map((one) => one.name) } }),
          }
        }
        return { saved: saved.map(({ good: _good, ...one }) => one) }
      }),
    }),
    action({
      name: "list_job_revisions",
      description:
        "A job's revisions, newest first: when each was saved, whether it built, and which is live. Give revision for that one's files and settings.",
      method: "GET",
      path: "jobs/:job/revisions",
      input: S.Struct({ job: S.String, revision: optional(Count) }),
      run: guarded(async ({ job, revision }) => {
        const found = await store.must(job)
        const one = count(revision)
        if (one !== undefined) {
          const { code: _code, files: _files, ...rest } = await store.specAt(found.id, one)
          const files = filesOf(await store.specAt(found.id, one))
          return { revision: one, live: one === found.revision, files, ...rest }
        }
        return {
          revisions: (await store.revisions(found.id)).map(({ build, ...row }) => ({
            ...row,
            live: row.revision === found.revision,
            ok: build?.ok ?? null,
            ...(build?.error === undefined ? {} : { error: build.error }),
          })),
        }
      }),
    }),
    action({
      name: "restore_job_revision",
      description:
        "Put a job back to an earlier revision: its files, settings and UI, as a new revision, used as it was built then while its folder is there. Its name, triggers and whether it is on stay.",
      method: "POST",
      path: "jobs/:job/revisions/:revision/restore",
      input: S.Struct({ job: S.String, revision: Count }),
      run: guarded(async ({ job, revision }) => {
        const current = await store.must(job)
        const spec = await store.specAt(current.id, Number(revision))
        await fits(current, spec)
        const back = (await well(current)) ? current.revision : undefined
        const rejected = await release(current, spec, Number(revision))
        const up = rejected ? { rejected } : await cameUp(current.id, back)
        return { ...(await jobView(current.id)), ...up }
      }),
    }),
    action({
      name: "delete_job",
      description:
        "Delete a job with its triggers and its runs' history, and a service's data. Refused while a run is going or a service is on.",
      method: "DELETE",
      path: "jobs/:job",
      input: S.Struct({ job: S.String }),
      run: guarded(async ({ job }) => {
        const found = await store.must(job)
        if (found.spec.service && found.enabled) {
          throw new JobError(`${found.name} is a service that is on: turn it off first`, 409)
        }
        const using = (await pipelines?.using(found.id)) ?? []
        if (using.length > 0)
          throw new JobError(
            `${using.map((one) => one.name).join(", ")} ${using.length === 1 ? "has" : "have"} it as a part: take it out there first`,
            409,
          )
        if (found.spec.pipeline)
          for (const run of await store.live())
            if (run.job_id === found.id) await runner.cancel(run.id, "its pipeline was deleted")
        await store.remove(job)
        await services?.forget(found.id)
        return { deleted: job }
      }),
    }),
    action({
      name: "restart_service",
      description:
        "Stop a service job and start it again, and wait until it is healthy; a changed secret takes effect so. unhealthy says why when it does not come up.",
      method: "POST",
      path: "jobs/:job/restart",
      input: S.Struct({ job: S.String }),
      run: guarded(async ({ job }) => {
        if (!services) throw new JobError("this throne does not run services", 503)
        const { id } = await services.restart(job)
        const up = await cameUp(id)
        return { ...(await jobView(id)), ...up }
      }),
    }),
    action({
      name: "run_job",
      description:
        "Run a job now, by hand, even one turned off. input: what its script gets as input (any JSON; its settings' input when left out). Answers the run; get_run follows it.",
      method: "POST",
      path: "jobs/:job/runs",
      input: S.Struct({ job: S.String, input: optional(S.Unknown) }),
      run: guarded(async ({ job, input }) => {
        if (overLink() && isMasked(input)) throw new JobError(maskRefusal, 400)
        return { run: await runner.startRun(job, { trigger_kind: "manual", input }) }
      }),
    }),
    action({
      name: "list_runs",
      description:
        "Runs, newest first: those going (live), or of one job, in one state (queued, running, waiting, succeeded, failed, cancelled), since a time (epoch ms). Up to limit (100).",
      method: "GET",
      path: "runs",
      input: S.Struct({
        job: optional(S.String),
        status: optional(
          S.Literals(["queued", "running", "waiting", "succeeded", "failed", "cancelled"]),
        ),
        since: optional(Count),
        limit: optional(Count),
        live: optional(Flag.annotate({ description: "Only runs going or waiting, oldest first." })),
      }),
      run: async ({ live, job, status, since, limit }) => {
        // An item on its way through a pipeline may wait hours for a digest: its scripts are what runs.
        if (flag(live)) {
          const flowing = await store.pipelineIds()
          return { runs: (await store.live()).filter((one) => !flowing.has(one.job_id)) }
        }
        const filter: Parameters<JobStore["runs"]>[0] = {
          ...(job === undefined ? {} : { job }),
          ...(status === undefined ? {} : { status: status as RunStatus }),
          ...(count(since) === undefined ? {} : { since: count(since)! }),
          ...(count(limit) === undefined ? {} : { limit: count(limit)! }),
        }
        return { runs: await store.runs(filter) }
      },
    }),
    action({
      name: "get_run",
      description:
        "One run: how it stands (attempt: which try; retry_at: when a failed run runs again by itself; retries: its job's settings.retries), its input and output, each step's tries with their answers and errors (secret values cut out as ••••), the runs it started, and its revision's script. read_run_log has its log.",
      method: "GET",
      path: "runs/:run",
      input: S.Struct({ run: S.String }),
      run: guarded(async ({ run }) => {
        const found = await store.run(run)
        if (!found) throw new JobError(`no run ${run}`, 404)
        const spec = await store.specAt(found.job_id, found.revision)
        const job = await store.get(found.job_id)
        return {
          run: found,
          // What decides a retry is the job's settings now, not the revision's.
          retries: job?.spec.settings?.retries ?? 0,
          input: await store.runInput(run),
          output: (await store.runOutput(run)) ?? null,
          steps: await store.steps(run),
          children: await store.children(run),
          ...(job?.spec.pipeline ? { path: await pathOf(store.db, run) } : {}),
          code: spec.code,
          shape: shape(found.job_id, found.revision, spec.code),
        }
      }),
    }),
    action({
      name: "read_run_log",
      description:
        "A run's log: what its script printed (console.log, log, stdout and stderr), every part of it in order, or one part (each part is the script from the top, after a sleep or a wait). Kept up to 1 MB a part; secret values cut out as ••••.",
      method: "GET",
      path: "runs/:run/log",
      input: S.Struct({
        run: S.String.annotate({ description: "A run's id, or a job's name for its latest run." }),
        part: optional(Count),
        tail: optional(Count.annotate({ description: "Only this many of the last lines." })),
      }),
      run: guarded(async ({ run, part, tail }) => {
        const id = (await store.run(run))?.id ?? (await store.runs({ job: run, limit: 1 }))[0]?.id
        const log = id === undefined ? "" : await store.readLog(id, runLog, count(part))
        const lines = count(tail)
        if (lines === undefined) return { log }
        return { log: log.trimEnd().split("\n").slice(-Math.max(1, lines)).join("\n") }
      }),
    }),
    action({
      name: "cancel_run",
      description:
        "Stop a run that is going: its script is killed, and the runs it started are cancelled. On a failed run due to run again (its retry_at, settings.retries), drops that retry.",
      method: "POST",
      path: "runs/:run/cancel",
      input: S.Struct({ run: S.String }),
      run: guarded(async ({ run }) => ({ run: await runner.cancel(run) })),
    }),
    action({
      name: "retry_run",
      description:
        "Run an ended run again, as a new run with the same input and revision, its tries (settings.retries) counted from 1 again; a retry the run had due is dropped. from_step: a step's name as get_run lists it; the steps that ended before it began keep their answers and are not run again. Without it, the whole script again.",
      method: "POST",
      path: "runs/:run/retry",
      input: S.Struct({ run: S.String, from_step: optional(S.String) }),
      run: guarded(async ({ run, from_step }) => ({ run: await runner.retry(run, from_step) })),
    }),
    action({
      name: "send_run_event",
      description:
        "An event for a run's waitFor(topic), handing it value; kept until a waitFor on that topic takes it, so it may come before the script waits.",
      method: "POST",
      path: "runs/:run/events",
      input: S.Struct({ run: S.String, topic: S.String, value: optional(S.Unknown) }),
      run: guarded(async ({ run, topic, value }) => {
        await runner.send(run, topic, value ?? null)
        return { sent: topic }
      }),
    }),
    action({
      name: "add_trigger",
      description: `Make something start a job by itself. kind and config: ${triggerHelp}. A webhook answers its path and its key (bearer) or secret (standard, github) once; a POST to it with the body (up to 1 MiB) as the run's input answers 202 {run_id}. Each webhook takes 60 requests a minute, 20 at once (429 with Retry-After past that).`,
      method: "POST",
      path: "jobs/:job/triggers",
      input: S.Struct({
        job: S.String,
        kind: S.Literals(["schedule", "webhook", "event"]),
        config: optional(S.Union([ScheduleConfig, EventConfig, S.Struct({})])),
        auth: optional(Auth),
      }),
      run: guarded(async ({ job, kind, config, auth }) => {
        if (auth !== undefined && kind !== "webhook") {
          throw new JobError("only a webhook has an auth kind")
        }
        const made = await store.addTrigger(job, kind, (config ?? {}) as never, auth)
        return {
          trigger: shown(made.trigger),
          ...(made.key === undefined ? {} : answered(made.trigger.id, made.key, made.trigger.auth)),
          ...(kind === "webhook" && made.key === undefined
            ? { webhook: { ...whole(made.trigger.id), check: true } }
            : {}),
        }
      }),
    }),
    action({
      name: "update_trigger",
      description:
        "Turn a trigger on or off, change a schedule's or an event's config, or change a webhook's auth kind or its config (check, secrets, get, answer_seconds; {} goes back to a key): a new kind gets a new key or secret, answered this once, and the old one stops working at once.",
      method: "PATCH",
      path: "triggers/:trigger",
      input: S.Struct({
        trigger: S.String,
        enabled: optional(S.Boolean),
        config: optional(S.Union([ScheduleConfig, EventConfig, WebhookConfig])),
        auth: optional(Auth),
      }),
      run: guarded(async ({ trigger, ...patch }) => {
        const changed = await store.updateTrigger(trigger, patch)
        return {
          trigger: shown(changed.trigger),
          ...(changed.key === undefined
            ? {}
            : answered(changed.trigger.id, changed.key, changed.trigger.auth)),
        }
      }),
    }),
    action({
      name: "remove_trigger",
      description: "Remove a trigger; its job stays.",
      method: "DELETE",
      path: "triggers/:trigger",
      input: S.Struct({ trigger: S.String }),
      run: guarded(async ({ trigger }) => {
        await store.removeTrigger(trigger)
        return { removed: trigger }
      }),
    }),
    action({
      name: "rotate_webhook",
      description:
        "A webhook trigger's new key (bearer) or secret (standard, github), of the kind it has, answered once; the old one stops working at once.",
      method: "POST",
      path: "triggers/:trigger/rotate",
      input: S.Struct({ trigger: S.String }),
      run: guarded(async ({ trigger }) => {
        const { key, auth } = await store.rotateWebhook(trigger)
        return answered(trigger, key, auth)
      }),
    }),
    ...(pipelines === undefined ? [] : pipelineActions(store, pipelines, guarded)),
    ...(deps.hooks === undefined ? [] : [testWebhook(store, deps.hooks)]),
    ...(deps.alerts === undefined ? [] : alertRuleActions(deps.alerts)),
  ]
}

/**
 * `test_webhook`: a POST to a webhook made by throne as its callers make it,
 * signed with its secret (standard, github), through the same handler the
 * listeners serve, so it is checked, limited and started as theirs are. A
 * bearer webhook's key is kept only as its hash, so throne vouches for its own.
 */
function testWebhook(store: JobStore, hooks: HookDeps): ThroneAction {
  return action({
    name: "test_webhook",
    description:
      "Send a webhook trigger a test POST, keyed or signed as its auth kind says, through the webhook's own handler: it starts a run as a caller's would. body: the JSON to send ({test: true, sent_at} when left out); text: a body that is no JSON, sent as it stands. One with its job's own check gets the headers given, as its service would send them, and method GET and a query (a=1&b=2) where it takes them, and check says what the check came to. Answers the status and the answer the webhook gave (202 {run_id} when it started a run).",
    method: "POST",
    path: "triggers/:trigger/test",
    input: S.Struct({
      trigger: S.String,
      body: optional(S.Unknown),
      text: optional(S.String),
      headers: optional(S.Record(S.String, S.String)),
      method: optional(S.Literals(["POST", "GET"])),
      query: optional(S.String),
    }),
    run: guarded(async ({ trigger, body, text: plain, headers: given, method = "POST", query }) => {
      const found = await store.trigger(trigger)
      if (!found || found.kind !== "webhook") throw new JobError(`no webhook ${trigger}`, 404)
      const checks = (found.config as { check?: boolean }).check === true
      const bytes = new TextEncoder().encode(
        plain ?? JSON.stringify(body ?? { test: true, sent_at: new Date().toISOString() }),
      )
      const headers: Record<string, string> = {
        "content-type": "application/json",
        ...(checks ? given : {}),
      }
      if (found.auth !== "bearer") {
        const secret = await store.hookSecret(found.id)
        if (secret === undefined) throw new JobError("this webhook's secret cannot be read", 503)
        Object.assign(
          headers,
          signedHeaders(found.auth, secret, bytes, `msg_test_${randomBytes(12).toString("hex")}`),
        )
      }
      const answer = await serveJobHook(
        new Request(`http://throne/hooks/jobs/${found.id}${query ? `?${query}` : ""}`, {
          method,
          headers,
          ...(method === "POST" ? { body: bytes } : {}),
        }),
        found.id,
        hooks,
        { vouched: found.auth === "bearer" },
      )
      const last = checks ? hooks.checks?.last.get(found.id) : undefined
      const text = await answer.text()
      let response: unknown = text
      try {
        response = JSON.parse(text)
      } catch {}
      return { status: answer.status, response, ...(last === undefined ? {} : { check: last }) }
    }),
  })
}

function alertRuleActions(alerts: JobAlerts): ReadonlyArray<ThroneAction> {
  return [
    action({
      name: "list_job_alerts",
      description:
        "The rules that send jobs' alerts to alert channels (list_alert_channels): each one's job (none: every job), when it sends, its channels, and when it last sent.",
      method: "GET",
      path: "job-alerts",
      run: async () => ({ rules: await alerts.rules() }),
    }),
    action({
      name: "add_job_alert",
      description:
        'Send an alert to channels (ids from list_alert_channels) when: {when: "failed"} a run fails; {when: "no_success", hours} a job has not succeeded in that long; {when: "longer_than", minutes} a run goes on that long. job: one job; leave it out for every job. Each is sent once for what it is about.',
      method: "POST",
      path: "job-alerts",
      input: S.Struct({
        job: optional(S.String),
        rule: AlertRule,
        channel_ids: S.Array(S.Number),
      }),
      run: guarded(async (input) => ({ rule: await alerts.add(input) })),
    }),
    action({
      name: "remove_job_alert",
      description: "Remove a job alert rule.",
      method: "DELETE",
      path: "job-alerts/:rule",
      input: S.Struct({ rule: S.String }),
      run: guarded(async ({ rule }) => {
        await alerts.remove(rule)
        return { removed: rule }
      }),
    }),
  ]
}
