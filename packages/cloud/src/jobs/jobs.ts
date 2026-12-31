// Jobs on a cloud machine: throne's own store, runner, clock, webhooks and actions
// (server/src/jobs/), with an isolate where a machine has a process (host.ts) and a row and an alarm
// where it has DBOS (flows.ts). Nothing here looks at the time by itself: between two alarms the
// machine may be gone.
import type { Db } from "@throne/chat-server/pg"
import { ActionError, type ThroneAction } from "../../../server/src/actions.ts"
import type { AgentSecrets, Seal } from "../../../server/src/agent-secrets.ts"
import type { Alerts } from "../../../server/src/alerts.ts"
import { AskEventLog } from "../../../server/src/ask-event-log.ts"
import { JobAlerts } from "../../../server/src/jobs/alerts.ts"
import { jobActions } from "../../../server/src/jobs/api.ts"
import { JobClock } from "../../../server/src/jobs/clock.ts"
import {
  fromOutside,
  HookChecks,
  type HookDeps,
  HookLimiter,
  serveJobHook,
} from "../../../server/src/jobs/hook.ts"
import type { RunInput } from "../../../server/src/jobs/next.ts"
import { JobRunner } from "../../../server/src/jobs/runner.ts"
import { JobError, JobStore, type RunSummary } from "../../../server/src/jobs/store.ts"
import { checkMs } from "../../../server/src/jobs/hook-check.ts"
import type { JobSpec } from "../../../server/src/jobs/spec.ts"
import type { EventLog } from "../../../server/src/log/log.ts"
import type { PushStore } from "../../../server/src/push/store.ts"
import type { Telling } from "../../../server/src/push/trouble.ts"
import type { CloudBots } from "../bots/bots.ts"
import { CloudPipelines } from "./pipelines.ts"
import { jobHooks } from "../../../server/src/push/jobs.ts"
import { readable } from "../../../server/src/push/match.ts"
import { writing } from "../db/room.ts"
import { speaker } from "../agents/who.ts"
import { agentJobs, type Most, type Refusal } from "../limits.ts"
import { type Here, openPath } from "../address.ts"
import { checkIn, hosted, idOfRevision, type Ready, refused, runOn, judgedBy } from "./build.ts"
import type { Decided, Questions } from "../../../server/src/decisions/model.ts"
import type { Decision } from "../../../server/src/decisions/rules.ts"
import { Flows } from "./flows.ts"
import type { Host } from "./host.ts"
import { answerWith } from "./process.ts"
import { type BoxHost, Programs } from "../box/programs.ts"
import type { FileStore } from "../files/store.ts"
import { filesOf } from "../../../server/src/jobs/spec.ts"

const withPrograms =
  "Command.run([program, ...args], {cwd, env, stdin, log, files, keep}) runs a program in a Linux container that the run has for itself: Debian with Node, Python and uv, git, ffmpeg, ImageMagick, sqlite3, curl and jq, root in it, begun at its first program and gone with the run or as soon as the run stops to wait (sleep, waitFor, a call of another job). It works in /work, where the job's own files are, so `python3 clean.py` runs a clean.py saved beside main.ts. Of the machine's files it has those named in files, and keeps those named in keep, both by their whole paths in /files (a file or a folder); nothing else of a container is kept. It reaches the web by HTTP and HTTPS alone, and what goes by HTTPS passes throne's own handler readable, where it is neither kept nor logged. How long containers run is limited, for each and by the month. Command.unit is not here."
const noteOf = (programs: boolean) =>
  `This throne is in the cloud, so of what is said below of a machine this is otherwise: a job is a script, or a pipeline of scripts, schedules, events and webhooks (no service, no Duet, no project). It runs in an isolate of its own, with no disk and nothing of Bun's. ${programs ? withPrograms : "It runs no programs: Command is not here."} A script itself has effect, throne, its own files and Node's modules that need none of those (crypto, path, buffer, url, zlib). fetch reaches public addresses only. A save checks its syntax, its imports and its contract, not its types: check those before. What stays in memory may be there or not in a later run, so keep nothing there. agent starts one of Throne's own agents in the cloud, in no repository. tellBot reaches the bots here.`

const nobody = (what: string) => async () => {
  throw new Error(`${what} are not in the cloud yet`)
}

/** The longest a webhook's caller waits for its job's check, an isolate that has to be loaded included. */
const checkWaitMs = 5000
/** What a job's `agent()` asks of the agents here; create_agent says what each means. */
export type StartAsked = {
  readonly prompt: string
  readonly title: string
  readonly model?: string
  readonly effort?: string
  readonly archiveWhenFinished?: boolean
}
export interface JobsDeps {
  readonly db: Db
  readonly sealer: Seal
  readonly secrets: Pick<AgentSecrets, "values">
  readonly log: EventLog
  readonly host: Pick<
    Host,
    "lookAt" | "read" | "part" | "check" | "may" | "mayRun" | "atLimit" | "mayBox"
  > &
    BoxHost
  /** Whether jobs run programs here at all. */
  readonly programs: boolean
  /** The machine's files, which a program is given and leaves. */
  readonly files: () => FileStore
  /** What this machine may (limits.ts). */
  readonly most: Most
  /** Why nothing more can be kept now. */
  readonly full: () => string | undefined
  /** The same for one that is about to do what it must then write down, beside so many that do. */
  readonly fullFor: (steps: () => Promise<number>) => Promise<string | undefined>
  /** The site's origin, and this machine's name in a webhook's address (address.ts). */
  readonly site: string
  readonly here: Here
  readonly hold: (work: Promise<unknown>) => void
  readonly bots: () => CloudBots
  /** The agents here (agents/agents.ts), as a script starts and waits for them. */
  readonly createAgent: (asked: StartAsked, run: string) => Promise<{ address: string }>
  /** A run begins, for whoever counts what led to it. */
  readonly began: (run: string) => Promise<void>
  readonly agentIdle: (address: string) => boolean
  /** Something that a page may show has changed. */
  readonly changed: () => void
  readonly beside: Beside
  /** What else of the machine's comes round: when it is next due, and doing what is. */
  readonly chores: { at(): Promise<number | null>; tick(): Promise<void> }
}
/** What jobs have to do with beside themselves (parts.ts). */
export interface Beside extends Pick<ReturnType<typeof jobHooks>, "pushTo" | "bindHooks"> {
  /** Where the lines of pipelines are kept (server/src/push/store.ts). */
  readonly pushes: PushStore
  /** What a rule, or a script, asks a model in words, and why it can't (agents/decisions.ts). */
  readonly judge: (state: unknown, questions: Questions) => Promise<Decided>
  readonly badDecision: (decision: Decision) => string | undefined
  /** Throne's own alerts, in the person's Inbox. */
  readonly tell: Telling
  readonly hookNames: (ids: ReadonlyArray<string>) => Promise<ReadonlyMap<string, string>>
  readonly alerts: Alerts
  /** Holds the machine until the alerts under way are sent. */
  readonly alerted: () => void
}

/** How often a run that waits for room looks whether there is some. */
const fullMs = 600_000
/** Who starts a run and is there to hear that it can't be, or keeps what it is for and asks again. */
const told = new Set(["manual", "webhook", "push"])

/** What an agent makes a job by, or changes what it does or what starts it. */
const byAgent = new Set([
  "create_job",
  "update_job",
  "save_jobs",
  "restore_job_revision",
  "add_trigger",
  "update_trigger",
])
interface Made {
  readonly job?: string
  readonly name?: string
  readonly jobs?: ReadonlyArray<{ readonly job: string }>
  readonly trigger?: string
  readonly kind?: string
  readonly enabled?: boolean
}

/** While something is under way the machine is looked at this often, should it be cut off. */
const underWayMs = 20_000

export class Jobs {
  readonly store: JobStore
  readonly actions: ReadonlyArray<ThroneAction>
  readonly runner: JobRunner
  private readonly flows: Flows
  private readonly clock: JobClock
  private readonly asks: AskEventLog
  private readonly hooks: HookDeps
  private readonly alerts: JobAlerts
  readonly pipelines: CloudPipelines

  constructor(private readonly deps: JobsDeps) {
    const { db, log } = deps
    const say = (line: string) => console.log(line)
    runOn(deps.host)
    const store = (this.store = new JobStore(db, Date.now, deps.sealer, {
      leastSeconds: deps.most.schedule_seconds,
      cloudFlows: true,
    }))
    const { beside } = deps
    this.alerts = new JobAlerts(store, beside.alerts, say)
    judgedBy(beside.badDecision)
    const runner = (this.runner = new JobRunner({
      store,
      secrets: deps.secrets,
      root: "/jobs",
      localUrl: async () => "",
      sendToBot: async (bot, text, sentAs) => {
        // The runner names what it sends by the run it is of (runner.ts).
        const id = /^job-(run_[0-9a-z]+)-/.exec(sentAs)?.[1] ?? ""
        const run = await store.run(id)
        if (!run) throw new Error("no run says it")
        return deps.bots().tell(bot, text, sentAs, { run: id, job: run.job })
      },
      botJobs: {
        fire: (run, due) => deps.bots().jobs().fire(run, due),
        state: (run) => deps.bots().jobs().state(run),
        online: (bot) => deps.bots().jobs().online(bot),
      },
      createAgent: async ({ repo, run, ...asked }) => {
        if (repo !== "scratch") throw new Error("there are no repositories in the cloud")
        return deps.createAgent(asked, run)
      },
      agentIdle: deps.agentIdle,
      decide: ({ state, questions, model }) => {
        if (model !== undefined && model !== null)
          throw new Error("in the cloud Throne's own model judges: name none")
        return beside.judge(state, questions)
      },
      push: beside.pushTo,
      ended: async (run) => {
        await this.happened("run_ended", {
          job: run.job,
          job_id: run.job_id,
          status: run.status,
          run: run.id,
        })
        await this.alert(run)
        // What it answered goes on along the lines it is on.
        if (run.trigger_kind === "pipeline" || run.trigger_kind === "retry") this.pipelines.poke()
      },
      pipelines: () => this.pipelines,
      unretried: (run) => this.alert(run),
      mayStart: (how) => this.mayStart(how),
      held: (run) => this.flows.held(run),
      mayStep: async () => {
        const why = await deps.fullFor(async () => {
          const row = await db.get<{ n: number }>(
            "SELECT count(*) AS n FROM job_run_steps s JOIN job_runs r ON r.id=s.run_id WHERE s.status='running' AND r.ended_at IS NULL",
          )
          return row?.n ?? 0
        })
        if (why !== undefined) throw new JobError(why, 507)
      },
      log: say,
    }))
    // What a run did is written down, or it would be done again: a machine that is full says so before
    // the next step begins (`mayStep`).
    this.pipelines = new CloudPipelines({
      db,
      jobs: store,
      push: beside.pushes,
      start: (job, how) => runner.startRun(job, how),
      cancel: (run, why) => runner.cancel(run, why),
      wake: (run) => runner.wake(run),
      // A script that failed has its own alert; a run of a pipeline is one item's way through it.
      ended: (run) =>
        this.happened("run_ended", {
          job: run.job,
          job_id: run.job_id,
          status: run.status,
          run: run.id,
        }),
      bot: async (name) => (await deps.bots().chat.store.botByName(name)).id,
      project: nobody("Claude projects"),
      held: () => true,
      tell: beside.tell,
      under: (work) => deps.hold(this.changing(() => writing("own", work))),
      log: say,
    })
    const programs = new Programs({
      host: deps.host,
      files: deps.files(),
      jobFiles: async (id) => {
        const run = await store.run(id)
        if (!run) throw new Error("there is no such run")
        return filesOf(await store.specAt(run.job_id, run.revision))
      },
    })
    if (deps.programs)
      deps.hold(
        programs.tidy().catch((error: unknown) => say(`jobs: what was half kept stays: ${error}`)),
      )
    answerWith(
      (request, op) =>
        writing(op === "step/end" || op === "done" ? "kept" : "own", () =>
          runner.serveSdk(request, op),
        ),
      deps.most.part_minutes,
      Object.assign(programs, { hold: deps.hold }),
    )
    this.flows = new Flows({
      db,
      work: runner,
      atOnce: deps.most.runs_at_once,
      noPlace: () => deps.hold(deps.host.atLimit("runs_at_once").catch(() => undefined)),
      may: async (run, begins) =>
        this.noRoom() ??
        (begins && (await this.runsPrograms(run)) ? await this.mayBox() : null) ??
        (await deps.host.mayRun(run, begins, await this.codeOf(run))),
      mayBox: () => this.mayBox(),
      mayBegin: async () => this.noRoom() ?? (await deps.host.may("run")),
      mayCompute: async () => this.noRoom() ?? (await deps.host.may("compute")),
      hold: deps.hold,
      changed: () => this.look(),
      log: say,
      // Also one that no script of this machine's was at: it waited, or the machine that ran it is gone.
      ended: (run) => {
        if (deps.programs)
          deps.hold(
            programs
              .over(run, true)
              .catch((error: unknown) =>
                say(`jobs: the container of ${run} was not ended: ${error}`),
              ),
          )
      },
    })
    const { flows } = this
    runner.control = {
      start: async (run, input) => {
        await deps.began(run)
        return flows.start(run, input)
      },
      cancel: (run) => flows.cancel(run),
      wake: (run) => flows.wake(run),
    }
    this.clock = new JobClock(store, runner, say, Date.now, (event) =>
      this.pipelines.happened(event),
    )
    // No file is written: an ask's change is only what a job may start on.
    this.asks = new AskEventLog(db, {
      dir: "/tmp/ask-events",
      enabled: () => false,
      onChange: (line) =>
        this.happened("ask_changed", {
          event_id: line.event_id,
          ask_id: line.ask_id,
          kind: line.kind,
          source: line.source,
          state: line.state,
          asker: "agent" in line.asker ? line.asker.agent : line.asker.bot,
          ask: line,
        }),
    })
    /** The checks that a caller was let in to, by what their isolate is called. */
    const checking = new Map<string, Ready>()
    this.hooks = {
      store,
      runner: {
        ready: (ms) => runner.ready(ms),
        // Only a caller who proved itself comes this far, and only then is there an alarm to set.
        startRun: (job, how) => this.changing(() => runner.startRun(job, how)),
        checkCode: async (job) => {
          const one = checkIn(job.id, job.revision, job.spec)
          if (one) checking.set(one.id, one)
          return one?.id
        },
        outcome: (run, ms) => runner.outcome(run, ms),
      },
      limiter: new HookLimiter(),
      checks: new HookChecks({
        run: async ({ code, ...call }, { known }) => {
          const one = checking.get(code)
          if (!one) throw new Error("the job is not ready")
          // Cloudflare ends one that computes too long. Its caller is not kept for it.
          const began = Date.now()
          const over = await Promise.race([
            hosted()
              .check(one.id, async () => one.modules, call, known)
              .then(
                (said) => ({ said }),
                (error: unknown) => ({
                  error: error instanceof Error ? error.message : String(error),
                }),
              ),
            new Promise<{ error: string }>((done) =>
              setTimeout(() => done({ error: "the check took too long" }), checkWaitMs),
            ),
          ])
          // As long as it lasted, of which it computed a part: only its guard hears how much (limits.ts).
          return { ...over, ms: Math.min(checkMs, Math.max(1, Date.now() - began)) }
        },
        secrets: (names, by) => deps.secrets.values(names, false, by),
      }),
      started: async ({ trigger, run_id, input, delivery }) =>
        log.later({
          kind: "push",
          source: `webhook:${trigger.id}`,
          externalId: delivery ?? run_id,
          from: "webhook",
          to: `job:${(await store.get(trigger.job_id))?.name ?? trigger.job_id}`,
          thread: run_id,
          text: typeof input === "string" ? input : readable(input),
        }),
    }
    this.actions = jobActions({
      store,
      runner,
      pipelines: this.pipelines,
      hooks: this.hooks,
      hookPath: (trigger) => openPath(`/hooks/jobs/${trigger}`, deps.here),
      url: (path) => deps.site + path,
      alerts: this.alerts,
      bind: beside.bindHooks,
      hookNames: beside.hookNames,
      here: { note: noteOf(deps.programs), refuses: refused },
    }).map((one) =>
      one.method === "GET"
        ? one
        : {
            ...one,
            run: (args: never) =>
              this.changing(() =>
                byAgent.has(one.name)
                  ? this.asMade(args as never, async () => one.run(args))
                  : Promise.resolve(one.run(args)),
              ),
          },
    )
  }

  /**
   * What an agent makes of a job is as deep as the agent, so that what it starts counts on from there
   * (agents.ts, `runDepth`), and there are only so many such jobs that start by themselves.
   */
  private async asMade<A>(args: Made, work: () => Promise<A>): Promise<A> {
    const { depth } = speaker()
    if (depth === 0) return work()
    const { store, deps } = this
    const { db } = deps
    const named = async () => {
      const refs = [args.job, args.name, ...(args.jobs ?? []).map((one) => one.job)]
      if (args.trigger !== undefined) refs.push((await store.trigger(args.trigger))?.job_id)
      const found = await Promise.all(
        refs.map((ref) => (ref === undefined ? undefined : store.get(ref))),
      )
      return [...new Set(found.flatMap((one) => (one ? [one.id] : [])))]
    }
    // Something would start it by itself that doesn't yet.
    if (args.enabled === true || (args.kind !== undefined && args.enabled !== false)) {
      const mine = await named()
      const by = await db.all<{ id: string }>(
        "SELECT id FROM jobs WHERE enabled AND id IN (SELECT job FROM cloud_jobs) AND id IN (SELECT job_id FROM job_triggers WHERE enabled)",
      )
      if (by.length >= deps.most.agent_jobs && !by.some((one) => mine.includes(one.id))) {
        deps.hold(deps.host.atLimit("agent_jobs").catch(() => undefined))
        throw new ActionError(agentJobs(deps.most).why, 429)
      }
    }
    const answer = await work()
    for (const id of await named())
      await db.run(
        "INSERT INTO cloud_jobs(job,depth) VALUES(?,?) ON CONFLICT(job) DO UPDATE SET depth=max(depth,excluded.depth)",
        id,
        depth,
      )
    return answer
  }

  private async alert(run: RunSummary): Promise<void> {
    await this.alerts.ended(run)
    this.deps.beside.alerted()
  }
  /**
   * At one of the day's limits, a run that somebody asks for is refused, and one that is due waits
   * (flows.ts): a schedule's next firings are then the run that waits, or a day of them would come at once.
   */
  private async mayStart(how: { trigger_kind: string; trigger_id?: string }): Promise<void> {
    if (
      how.trigger_kind === "schedule" &&
      how.trigger_id &&
      (await this.flows.waits(how.trigger_id))
    )
      throw new JobError("the run of its last firing still waits to begin", 429)
    if (!told.has(how.trigger_kind)) return
    const no = this.noRoom() ?? (await this.deps.host.may("run"))
    if (no && !no.soon) throw new JobError(no.why, 429)
  }
  /** Whether its code runs programs, as far as that can be read in it. */
  private async runsPrograms(id: string): Promise<boolean> {
    const run = await this.store.run(id)
    if (!run) return false
    const { settings: _, ...spec } = await this.store.specAt(run.job_id, run.revision)
    return Object.values(filesOf(spec)).some((text) => /\bCommand\s*\.\s*run\b/.test(text))
  }
  /**
   * Why a run that runs programs waits before it begins. Where nothing says that it will be otherwise
   * later, or it can't be asked, it begins, and its first program says why it isn't run.
   */
  private async mayBox(): Promise<Refusal | null> {
    const no = await this.deps.host.mayBox().catch(() => null)
    return no !== null && no.until !== null ? no : null
  }
  /** What a run's script is loaded under, so that one that was loaded today goes on (limits.ts). */
  private async codeOf(id: string): Promise<string | undefined> {
    const run = await this.store.run(id)
    if (!run) return undefined
    const spec = await this.store.specAt(run.job_id, run.revision)
    return spec.bot ? undefined : idOfRevision(run.job_id, run.revision, spec)
  }
  private noRoom(): Refusal | null {
    const why = this.deps.full()
    return why === undefined ? null : { limit: "storage_mb", why, until: Date.now() + fullMs }
  }
  /** Computing that was set aside is there again. */
  returned(): Promise<void> {
    return this.flows.room()
  }
  /** Starts a run of what was pushed to a job. */
  start(...given: Parameters<JobRunner["startRun"]>): Promise<RunSummary> {
    return this.runner.startRun(...given)
  }

  /** An event that jobs may start on; one that none waits for is not kept, or it would be an alarm for nothing. */
  async happened(...[event, fields]: Parameters<JobStore["emit"]>): Promise<void> {
    if ((await this.store.eventTriggers(event)).length > 0 || (await this.pipelines.hears(event)))
      await this.store.emit(event, fields)
  }

  /** The jobs whose settings name each secret. */
  async using(): Promise<ReadonlyMap<string, ReadonlyArray<string>>> {
    const by = new Map<string, string[]>()
    for (const job of await this.store.list())
      for (const name of job.spec.settings?.secrets ?? [])
        by.set(name, [...(by.get(name) ?? []), job.name])
    return by
  }

  // ---- when to look -------------------------------------------------------------------------

  /** Changes under way: the machine may be cut off in the middle of one. */
  private changes = 0
  private told: number | null | undefined
  private looking: Promise<void> = Promise.resolve()

  /** Does `work`, an alarm set before it begins, so that nothing it starts is ever left lying. */
  async changing<A>(work: () => Promise<A>): Promise<A> {
    return this.during(work).finally(() => this.deps.changed())
  }
  /** The same for work that shows on a page only by what it leads to, which says so itself. */
  async during<A>(work: () => Promise<A>): Promise<A> {
    this.changes++
    try {
      await this.look()
      return await work()
    } finally {
      this.changes--
      await this.look()
    }
  }
  /** Does what may make, change or answer an ask, which a job may start on. */
  async asking<A>(work: () => Promise<A>): Promise<A> {
    const does = async () => {
      const answer = await work()
      await this.asks.drain()
      return answer
    }
    const waited = (await this.store.eventTriggers("ask_changed")).length > 0
    // One that nothing waits for may still run out by itself.
    // The open pages are not told of this look: it is what follows on telling them.
    return waited ? this.during(does) : does().finally(() => this.look())
  }

  /** Has the machine woken when there is next something to do. */
  private look(): Promise<void> {
    this.looking = this.looking.then(async () => {
      try {
        const at = await this.next()
        if (at === this.told) return
        await this.deps.host.lookAt(at)
        this.told = at
      } catch (error) {
        this.told = undefined
        console.log(`jobs: the next look was not set: ${error}`)
      }
    })
    return this.looking
  }

  private async next(): Promise<number | null> {
    const { db } = this.deps
    const now = Date.now()
    const { at, busy } = await this.flows.times()
    const fires = await db.get<{ at: number | null }>(
      "SELECT min(t.next_fire) AS at FROM job_triggers t JOIN jobs j ON j.id = t.job_id WHERE t.enabled AND j.enabled AND t.kind = 'schedule'",
    )
    const times = [
      at,
      fires?.at,
      await this.deps.chores.at(),
      await this.watched(now),
      await this.pipelines.next(),
      ...(await this.limits()),
    ]
    if ((await this.store.pendingEvents()).length > 0) times.push(now)
    if (busy || this.changes > 0) {
      // The one that is set will do, or each look would write another.
      const set = this.told
      times.push(set && set > now && set <= now + underWayMs ? set : now + underWayMs)
    }
    const soonest = Math.min(...times.filter((one): one is number => typeof one === "number"))
    // Never twice in one second, whatever is wrong.
    return Number.isFinite(soonest) ? Math.max(soonest, this.ticked + 1000) : null
  }
  /** When each run that is going has had its time (settings.timeout_seconds). */
  private async limits(): Promise<number[]> {
    const out: number[] = []
    // Many runs of one job may be going, an item each: its settings are read once.
    const known = new Map<string, JobSpec["settings"]>()
    for (const run of await this.store.live()) {
      const key = `${run.job_id} ${run.revision}`
      if (!known.has(key))
        known.set(key, (await this.store.specAt(run.job_id, run.revision)).settings)
      const settings = known.get(key)
      // Past it, as the runner counts it.
      if (settings?.timeout_seconds !== undefined)
        out.push(
          run.started_at + settings.timeout_seconds * 1000 + (await this.flows.held(run.id)) + 1,
        )
    }
    return out
  }

  /** When the rules that watch for a slow run or a late job are to be looked at again. */
  private async watched(now: number): Promise<number | undefined> {
    const kinds = (await this.alerts.rules()).map((one) => one.rule.when)
    if (kinds.includes("longer_than") && (await this.store.live()).length > 0) return now + 60_000
    return kinds.includes("no_success") ? now + 15 * 60_000 : undefined
  }

  private ticked = 0
  /** The alarm: whatever is due. Never rejects. */
  async tick(): Promise<void> {
    this.ticked = Date.now()
    this.told = undefined
    await this.asks.drain().catch((error: unknown) => console.log(`jobs: asks: ${error}`))
    // The clock looks at time limits now and then; an alarm set for one is that moment.
    await this.runner.expire()
    await this.clock.tick()
    await this.flows.due()
    await writing("own", () => this.pipelines.due())
    await this.alerts.tick()
    this.deps.beside.alerted()
    await this.look()
    // Not waited for: what a connected server or a webhook has due may take its time, and there is one
    // alarm, which the person's own jobs are not to wait behind.
    // Each says itself what it changed.
    this.deps.hold(this.during(() => this.deps.chores.tick()))
  }

  /** As the machine starts: goes on with what it was cut off from. */
  async begin(): Promise<void> {
    // A run whose row was made, and then nothing.
    const { db } = this.deps
    const left = await db.all<Record<string, unknown>>(
      "SELECT id,job_id,revision,trigger_kind,trigger_id,input FROM job_runs WHERE status='queued' AND ended_at IS NULL AND id NOT IN (SELECT run FROM job_flows)",
    )
    for (const one of left)
      await this.flows.start(String(one.id), {
        job: String(one.job_id),
        revision: Number(one.revision),
        trigger_kind: String(one.trigger_kind),
        ...(one.trigger_id === null ? {} : { trigger_id: String(one.trigger_id) }),
        input: one.input ?? null,
      } satisfies RunInput)
    await this.asks.drain()
    await this.flows.again()
    await this.flows.due()
    await this.look()
  }

  /** A webhook's caller, who proves itself with the webhook's own key or signature. */
  hook(request: Request, trigger: string): Promise<Response> {
    // The door puts there where the site says that the caller is (worker.ts).
    return serveJobHook(request, trigger, this.hooks, { from: fromOutside(request) })
  }
}
