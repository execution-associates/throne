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
import type { RunControl } from "../../../server/src/jobs/runner.ts"

interface Flow {
  readonly run: string
  readonly input: string
  readonly stage: string
  readonly wake_at: number | null
  readonly woken: number
  readonly tries: number
}
/** How often one stage is begun with nothing to show for it: past it the run fails, or it would wake the machine for ever. */
const mostTries = 10

export interface FlowDeps {
  readonly db: Db
  readonly work: JobWorkService
  /** Keeps the machine while this is under way. */
  readonly hold: (work: Promise<unknown>) => void
  /** When to look next may have changed. */
  readonly changed: () => Promise<void>
  readonly log: (line: string) => void
}

export class Flows implements RunControl {
  /** Runs being moved on now. */
  private readonly moving = new Set<string>()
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
    await this.deps.db.run("DELETE FROM job_flows WHERE run=?", run)
  }
  async wake(run: string): Promise<void> {
    await this.deps.db.run("UPDATE job_flows SET woken=1 WHERE run=?", run)
    this.move(run)
  }

  // ---- time ---------------------------------------------------------------------------------

  /** Moves on every run whose time has come, or that was cut off. */
  async due(): Promise<void> {
    const runs = await this.deps.db.all<{ run: string }>(
      "SELECT run FROM job_flows WHERE wake_at IS NULL OR wake_at<=? OR woken=1",
      Date.now(),
    )
    for (const { run } of runs) this.move(run)
  }
  /** When the next one waits until, and whether any is under way. */
  async times(): Promise<{ at: number | null; busy: boolean }> {
    const row = await this.deps.db.get<{ at: number | null; busy: number }>(
      "SELECT min(wake_at) AS at, count(*)-count(wake_at) AS busy FROM job_flows",
    )
    return { at: row?.at ?? null, busy: (row?.busy ?? 0) > 0 }
  }

  // ---- one run ------------------------------------------------------------------------------

  private get(run: string): Promise<Flow | undefined> {
    return this.deps.db.get<Flow>("SELECT * FROM job_flows WHERE run=?", run)
  }

  private move(run: string): void {
    if (this.moving.has(run)) return
    this.moving.add(run)
    this.deps.hold(
      (async () => {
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
      })(),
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
    } else {
      if (flow.tries >= mostTries) return this.giveUp(run, stage)
      await db.run("UPDATE job_flows SET tries=tries+1 WHERE run=?", run)
    }
    const answer = waits ? undefined : await this.carryOut(flow, stage)
    const after = next(stage, answer as never)
    if (after.at === "over") {
      await db.run("DELETE FROM job_flows WHERE run=?", run)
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
      await db.run("DELETE FROM job_flows WHERE run=?", run)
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
