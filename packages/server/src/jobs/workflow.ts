// A job's run as a DBOS workflow (`job-run`), its id the run's, so a run
// begun before a crash or a restart goes on after it.
//
// Its checkpoints: `begin`, then one `part#N` for each part of the script
// (runner.ts), then `end`. A part that stops to wait answers when to look
// again; between parts the workflow sleeps durably until then, or until
// something wakes it (an event sent, a child run ending): a `wake` message.
// Then the next part replays the script, whose finished steps throne answers
// from job_run_steps without running them again. A part cut off by a crash
// runs again on recovery the same way, and so does one a restart cut off:
// the runner leaves a part unanswered once throne is stopping, so no
// `part#N` is checkpointed for it.
//
// What comes after what is `next`'s to say (next.ts); here each stage is
// carried out as DBOS keeps it. Their names and order are what DBOS finds a
// run it recovers by.
//
// A run that fails with retries left (settings.retries) goes on past its
// `end`: it sleeps durably for its backoff, then `retry#N` makes the retry's
// row (a one-at-a-time job's waits, looking again every ten seconds, while a
// run is going), and the workflow starts the retry's own `job-run`, a start
// DBOS checkpoints. So a restart in between neither loses the retry nor
// starts it twice.
import { Context, Effect, Schema } from "effect"
import * as Durable from "effect-dbos"
import {
  EndAnswer,
  first,
  type JobWorkService,
  next,
  PartEnd,
  RetryPlan,
  RunInput,
  type Stage,
  waitSeconds,
} from "./next.ts"

const S = Schema

const Ended = S.Struct({ status: S.String, error: S.optionalKey(S.String) })

export class JobWork extends Context.Service<JobWork, JobWorkService>()("throne/JobWork") {}

/** Carries out the stage a run is at, and answers what it came to. */
const carryOut = (work: JobWorkService, run: string, input: RunInput, stage: Stage) =>
  Effect.gen(function* () {
    switch (stage.at) {
      case "begin":
        return yield* Durable.step(
          "begin",
          Effect.promise(() => work.begin(run, input)),
          { success: S.Struct({ name: S.String }) },
        )
      case "part":
        return yield* Durable.step(
          `part#${stage.n}`,
          Effect.promise(() => work.part(run, stage.n)),
          { success: PartEnd },
        )
      case "wait": {
        const seconds = waitSeconds(stage.wakeAt, yield* Durable.now)
        if (seconds > 0)
          yield* Durable.receive(S.Unknown, { topic: "wake", timeout: `${seconds} seconds` })
        return
      }
      case "end":
        return yield* Durable.step(
          "end",
          Effect.promise(() => work.end(run, stage.status, stage.error)),
          { success: EndAnswer },
        )
      case "tell":
        // From the workflow itself, checkpointed: DBOS takes no send from inside a step.
        return yield* Durable.send(stage.parent, S.Unknown, null, { topic: "wake" })
      case "rest":
        if (stage.seconds > 0) yield* Durable.sleep(`${stage.seconds} seconds`)
        return
      case "retry":
        return yield* Durable.step(
          `retry#${stage.look}`,
          Effect.promise(() => work.prepareRetry(run)),
          { success: RetryPlan },
        )
      case "start":
        // Its own workflow, started from this one.
        yield* jobRun.start(stage.input, { id: stage.id })
        return
      case "drop":
        return yield* Durable.step(
          "retry-dropped",
          Effect.promise(() => work.dropRetry(run)),
          { success: S.Void },
        )
      case "over":
        return
    }
  })

// Typed by hand: the workflow starts runs of itself (retries), which inference cannot see through.
export const jobRun: Durable.Workflow<RunInput, typeof Ended.Type, never, JobWork> =
  Durable.workflow("job-run", {
    input: RunInput,
    success: Ended,
    execute: (input) =>
      Effect.gen(function* () {
        const work = yield* JobWork
        const run = yield* Durable.workflowId
        let ended: typeof Ended.Type = { status: "failed" }
        for (let stage = first; stage.at !== "over"; ) {
          if (stage.at === "end")
            ended = {
              status: stage.status,
              ...(stage.error === undefined ? {} : { error: stage.error }),
            }
          stage = next(stage, (yield* carryOut(work, run, input, stage)) as never)
        }
        return ended
      }),
  })
