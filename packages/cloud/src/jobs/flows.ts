// What keeps a run going here, as DBOS does on a machine (server/src/jobs/workflow.ts): the stage a
// run is at is a row, written as each stage is over, and an alarm wakes the machine for the next.
// What comes after what is throne's own rule (`next`, server/src/jobs/next.ts). A stage that was cut
// off is carried out again: a part finds the steps it finished in job_run_steps, and starts none of
// them twice.
import type { Db } from "@throne/chat-server/pg"
import {
  first,
  type JobWorkService,
  next,
  type RunInput,
  type Stage,
  waitSeconds,
} from "../../../server/src/jobs/next.ts"
import type { Refusal } from "../limits.ts"
import { writing } from "../db/room.ts"
import { underway } from "./build.ts"
import type { RunControl } from "../../../server/src/jobs/runner.ts"

interface Flow {
  readonly run: string
  readonly input: string
  readonly stage: string
  readonly wake_at: number | null
  readonly woken: number
  readonly tries: number
  /** Why it waits before it computes: for a place among those that do, or at one of the limits. */
  readonly held_for:
    | "place"
    | "runs"
    | "cpu_minutes"
    | "isolates"
    | "requests_day"
    | "storage_mb"
    | "container_minutes"
    | null
  readonly held_since: number | null
}
/** Those held at a limit look this often, should a deployment have changed it meanwhile. */
const againMs = 3_600_000
const lookAt = ({ until }: Refusal) => Math.min(until ?? Infinity, Date.now() + againMs)
/** How often one stage is begun with nothing to show for it: past it the run fails, or it would wake the machine for ever. */
const mostTries = 10

export interface FlowDeps {
  readonly db: Db
  readonly work: JobWorkService
  /** How many may compute at the same time. */
  readonly atOnce: number
  /** As many do. */
  readonly noPlace: () => void
  /** Why a run may not begin, or go on, now (limits.ts). */
  readonly may: (run: string, begins: boolean) => Promise<Refusal | null>
  /** The same of any: whether one could begin, and whether one could go on. */
  readonly mayBegin: () => Promise<Refusal | null>
  readonly mayCompute: () => Promise<Refusal | null>
  /** The same of one that runs programs: only those wait for it. */
  readonly mayBox: () => Promise<Refusal | null>
  /** Keeps the machine while this is under way. */
  readonly hold: (work: Promise<unknown>) => void
  /** When to look next may have changed. */
  readonly changed: () => Promise<void>
  readonly log: (line: string) => void
  /** A run is over, however it ended. */
  readonly ended?: (run: string) => void
}

export class Flows implements RunControl {
  /** Runs being moved on now. */
  private readonly moving = new Set<string>()
  /** Runs that compute now. As the machine goes, so do they. */
  private readonly computing = new Set<string>()
  constructor(private readonly deps: FlowDeps) {}

  // ---- what the runner asks (RunControl) ----------------------------------------------------

  async start(run: string, input: RunInput): Promise<void> {
    // One start for an id, however often it is asked for.
    await this.deps.db.run(
      "INSERT INTO job_flows(run,input,stage) VALUES(?,?,?) ON CONFLICT(run) DO NOTHING",
      run,
      JSON.stringify(input),
      JSON.stringify(first),
    )
    this.move(run)
  }
  async cancel(run: string): Promise<void> {
    await this.over(run)
  }
  async wake(run: string): Promise<void> {
    await this.deps.db.run("UPDATE job_flows SET woken=1 WHERE run=?", run)
    this.move(run)
  }

  // ---- time ---------------------------------------------------------------------------------

  /** Moves on every run whose time has come, or that was cut off. */
  async due(): Promise<void> {
    const runs = await this.deps.db.all<{ run: string }>(
      "SELECT run FROM job_flows WHERE held_for IS NULL AND (wake_at IS NULL OR wake_at<=? OR woken=1)",
      Date.now(),
    )
    for (const { run } of runs) this.move(run)
    await this.heldDue()
  }
  /** When the next one waits until, and whether any is under way. */
  async times(): Promise<{ at: number | null; busy: boolean }> {
    const row = await this.deps.db.get<{ at: number | null; busy: number }>(
      "SELECT min(wake_at) AS at, count(*)-count(wake_at) AS busy FROM job_flows",
    )
    return { at: row?.at ?? null, busy: (row?.busy ?? 0) > 0 }
  }

  // ---- limits -------------------------------------------------------------------------------

  /** Whether a trigger has a run that waits to begin. */
  async waits(trigger: string): Promise<boolean> {
    return !!(await this.deps.db.get(
      "SELECT 1 AS n FROM job_flows f JOIN job_runs r ON r.id=f.run WHERE r.trigger_id=? AND r.status='queued' AND f.held_for IS NOT NULL LIMIT 1",
      trigger,
    ))
  }
  /**
   * How long a run was held, or one that it waits for, at any depth: none of it is its own time. A
   * run that another waits for has that one's id before its own (runner.ts, `child`).
   */
  async held(run: string): Promise<number> {
    const holds = await this.deps.db.all<{ since: number; until: number | null }>(
      "SELECT since, until FROM job_holds WHERE run=? OR (run>=? AND run<?) ORDER BY since",
      run,
      `${run}.c`,
      `${run}.d`,
    )
    let ms = 0
    // Of two at the same time, the time counts once.
    let to = 0
    for (const { since, until } of holds) {
      const end = until ?? Date.now()
      if (end <= to) continue
      ms += end - Math.max(since, to)
      to = end
    }
    return ms
  }
  /** Has each that is held look again now: a deployment may have let the machine do more. */
  async again(): Promise<void> {
    await this.deps.db.run(
      "UPDATE job_flows SET wake_at=? WHERE held_for IS NOT NULL AND held_for<>'place'",
      Date.now(),
    )
  }

  private async hold(flow: Flow, why: NonNullable<Flow["held_for"]>, at: number | null) {
    const { db } = this.deps
    if (flow.held_for === why && flow.wake_at === at) return
    const now = Date.now()
    await db.tx(async () => {
      const { changes } = await db.run(
        "UPDATE job_flows SET held_for=?, held_since=coalesce(held_since,?), wake_at=? WHERE run=?",
        why,
        now,
        at,
        flow.run,
      )
      if (changes > 0 && flow.held_since === null)
        await db.run(
          "INSERT INTO job_holds(run,since) VALUES(?,?) ON CONFLICT(run,since) DO NOTHING",
          flow.run,
          now,
        )
    })
  }
  /** Lets a run begin, or its next part, or has it wait where it is: nothing of it is lost. */
  private async let(flow: Flow, begins: boolean): Promise<boolean> {
    const { db, atOnce } = this.deps
    const { run } = flow
    // Behind those that wait already for what it needs too, without asking again for each.
    if (flow.held_for === null) {
      const before = await db.get<{ held_for: Flow["held_for"]; wake_at: number }>(
        `SELECT held_for, wake_at FROM job_flows WHERE wake_at>? AND held_for IS NOT NULL AND held_for NOT IN ('place','container_minutes','isolates')${begins ? "" : " AND held_for<>'runs'"} ORDER BY wake_at LIMIT 1`,
        Date.now(),
      )
      if (before) {
        await this.hold(flow, before.held_for!, before.wake_at)
        return false
      }
    }
    if (this.computing.size >= atOnce) {
      this.deps.noPlace()
      await this.hold(flow, "place", null)
      return false
    }
    // Taken before anything is waited for, or two would have the same one; `step` gives it back.
    if (!begins) this.computing.add(run)
    const no = await this.deps.may(run, begins)
    if (no) {
      if (no.soon) await this.hold(flow, "place", null)
      else await this.hold(flow, no.limit as Flow["held_for"] & string, lookAt(no))
      return false
    }
    if (flow.held_since !== null)
      await db.tx(async () => {
        await db.run(
          "UPDATE job_flows SET held_for=NULL, held_since=NULL, wake_at=NULL WHERE run=?",
          run,
        )
        await db.run("UPDATE job_holds SET until=? WHERE run=? AND until IS NULL", Date.now(), run)
      })
    return true
  }
  /** Some of what the held wait for may be there now: as many go on as there are places, longest held first. */
  async room(): Promise<void> {
    const { db, atOnce } = this.deps
    const places = atOnce - this.computing.size
    if (places <= 0) return
    const next = await db.all<{ run: string }>(
      "SELECT run FROM job_flows WHERE held_for='place' ORDER BY held_since LIMIT ?",
      places,
    )
    if (next.length === 0) return
    // Asked once for all of them.
    const no = await this.deps.mayCompute()
    if (no?.soon) return
    if (no) {
      await db.run(
        "UPDATE job_flows SET held_for=?, wake_at=? WHERE held_for='place'",
        no.limit,
        lookAt(no),
      )
      return
    }
    for (const { run } of next) this.move(run)
  }
  /** Those held for the day, or for room: asked for once by what they wait for, and then in turn. */
  private async heldDue(): Promise<void> {
    const { db } = this.deps
    const kinds = await db.all<{ held_for: string }>(
      "SELECT DISTINCT held_for FROM job_flows WHERE held_for IS NOT NULL AND held_for NOT IN ('place','isolates') AND wake_at<=?",
      Date.now(),
    )
    for (const { held_for } of kinds) {
      const no =
        held_for === "runs"
          ? await this.deps.mayBegin()
          : held_for === "container_minutes"
            ? await this.deps.mayBox()
            : await this.deps.mayCompute()
      if (no && !no.soon)
        await db.run(
          "UPDATE job_flows SET held_for=?, wake_at=? WHERE held_for=?",
          // What it waits for now may be another; one that began waits for no run to begin.
          held_for === "runs" ? "runs" : no.limit,
          lookAt(no),
          held_for,
        )
      else
        await db.run(
          "UPDATE job_flows SET held_for='place', wake_at=NULL WHERE held_for=?",
          held_for,
        )
    }
    // What waits for a new script waits for its own: one that was loaded meanwhile goes on.
    const unloaded = await db.all<{ run: string }>(
      "SELECT run FROM job_flows WHERE held_for='isolates' AND wake_at<=?",
      Date.now(),
    )
    for (const { run } of unloaded) this.move(run)
    await this.room()
  }
  /** What is left of a run's holds, once nobody waits for it. */
  private async over(run: string): Promise<void> {
    const { db } = this.deps
    this.deps.ended?.(run)
    await db.tx(async () => {
      await db.run("DELETE FROM job_flows WHERE run=?", run)
      // Whoever waits for it counts them still.
      if (/\.c[^.]*$/.test(run))
        await db.run("UPDATE job_holds SET until=? WHERE run=? AND until IS NULL", Date.now(), run)
      else
        await db.run(
          "DELETE FROM job_holds WHERE run=? OR (run>=? AND run<?)",
          run,
          `${run}.c`,
          `${run}.d`,
        )
    })
  }

  // ---- one run ------------------------------------------------------------------------------

  private get(run: string): Promise<Flow | undefined> {
    return this.deps.db.get<Flow>("SELECT * FROM job_flows WHERE run=?", run)
  }

  private move(run: string): void {
    if (this.moving.has(run)) return
    this.moving.add(run)
    this.deps.hold(
      // What it writes down of a run is the machine's own to write (db/room.ts).
      writing("own", async () => {
        try {
          while (await this.step(run));
        } catch (error) {
          this.deps.log(`jobs: run ${run} stumbled: ${error}`)
        } finally {
          this.moving.delete(run)
        }
        // It may have been woken just as it stopped to wait.
        const flow = await this.get(run)
        if (flow?.woken && (JSON.parse(flow.stage) as Stage).at === "wait") this.move(run)
        await this.deps.changed()
      }),
    )
  }

  /** Carries out the stage a run is at; false when there is nothing to do for now. */
  private async step(run: string): Promise<boolean> {
    const { db } = this.deps
    const flow = await this.get(run)
    if (!flow) return false
    const stage = JSON.parse(flow.stage) as Stage
    const waits = stage.at === "wait" || stage.at === "rest"
    if (waits) {
      const woken = stage.at === "wait" && flow.woken === 1
      if (!woken && (flow.wake_at ?? 0) > Date.now()) return false
    }
    let answer: unknown
    let computed = false
    try {
      if (!waits) {
        if (
          (stage.at === "begin" || stage.at === "part") &&
          !(await this.let(flow, stage.at === "begin"))
        )
          return false
        if (flow.tries >= mostTries) return await this.giveUp(run, stage)
        await db.run("UPDATE job_flows SET tries=tries+1 WHERE run=?", run)
        computed = this.computing.has(run)
        answer = await underway.run(true, () => this.carryOut(flow, stage))
      }
    } finally {
      this.computing.delete(run)
      // One that got no further gave back only what it took.
      if (computed) await this.room()
    }
    const after = next(stage, answer as never)
    if (after.at === "over") {
      await this.over(run)
      return false
    }
    const now = Date.now()
    const seconds =
      after.at === "wait"
        ? waitSeconds(after.wakeAt, now)
        : after.at === "rest"
          ? after.seconds
          : undefined
    // What woke it during a part is still to be looked at once it waits, and is nothing to any other
    // stage. A run that was cancelled meanwhile has no row, and stays so.
    await db.run(
      `UPDATE job_flows SET stage=?, wake_at=?, tries=0${after.at === "wait" ? "" : ", woken=0"} WHERE run=?`,
      JSON.stringify(after),
      seconds === undefined ? null : now + seconds * 1000,
      run,
    )
    return true
  }

  /** A stage that never comes to anything: the run fails, or what is after its end is left. */
  private async giveUp(run: string, stage: Stage): Promise<boolean> {
    const { db, log } = this.deps
    const error = `it was cut off ${mostTries} times at the same place`
    log(`jobs: run ${run}: ${error} (${stage.at})`)
    if (stage.at !== "begin" && stage.at !== "part") {
      await this.over(run)
      return false
    }
    await db.run(
      "UPDATE job_flows SET stage=?, tries=0 WHERE run=?",
      JSON.stringify({ at: "end", status: "failed", error } satisfies Stage),
      run,
    )
    return true
  }

  private carryOut(flow: Flow, stage: Stage): Promise<unknown> {
    const { work } = this.deps
    switch (stage.at) {
      case "begin":
        return work.begin(flow.run, JSON.parse(flow.input) as RunInput)
      case "part":
        return work.part(flow.run, stage.n)
      case "end":
        return work.end(flow.run, stage.status, stage.error)
      case "tell":
        return this.wake(stage.parent)
      case "retry":
        return work.prepareRetry(flow.run)
      case "start":
        return this.start(stage.id, stage.input)
      case "drop":
        return work.dropRetry(flow.run)
      case "wait":
      case "rest":
      case "over":
        return Promise.resolve()
    }
  }
}
