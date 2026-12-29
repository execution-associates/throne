// What a run does next: one rule, whatever keeps the run going meanwhile. On a machine that is
// DBOS (workflow.ts), in the cloud a row and an alarm. Each carries out the stage a run is at with
// what the runner (runner.ts) gives, keeps what it came to, and asks `next` for the stage after it.
import { Schema } from "effect"

const S = Schema

export const RunInput = S.Struct({
  job: S.String,
  revision: S.Number,
  trigger_kind: S.String,
  trigger_id: S.optionalKey(S.String),
  input: S.Unknown,
})
export type RunInput = typeof RunInput.Type

export const PartEnd = S.Union([
  S.Struct({ kind: S.Literal("done"), output: S.optionalKey(S.Unknown) }),
  S.Struct({ kind: S.Literal("failed"), error: S.String }),
  /** Stopped to wait; wakeAt, when the first of its sleeps and waits ends. */
  S.Struct({ kind: S.Literal("suspended"), wakeAt: S.optionalKey(S.Number) }),
])
export type PartEnd = typeof PartEnd.Type

/** What a failed run's retry is to do now: start it, wait for the run going, or nothing. */
export const RetryPlan = S.Union([
  S.Struct({ kind: S.Literal("start"), id: S.String, input: RunInput }),
  S.Struct({ kind: S.Literal("wait") }),
  S.Struct({ kind: S.Literal("none") }),
])
export type RetryPlan = typeof RetryPlan.Type

export const EndAnswer = S.Struct({
  parent: S.NullOr(S.String),
  /** A failed run with retries left: seconds before its retry. */
  retryIn: S.optionalKey(S.Number),
})
export type EndAnswer = typeof EndAnswer.Type

/** What a run needs of throne at its stages; the runner (runner.ts) gives it. Nothing here rejects. */
export interface JobWorkService {
  readonly begin: (run: string, input: RunInput) => Promise<{ name: string }>
  readonly part: (run: string, n: number) => Promise<PartEnd>
  /** Sets how the run ended; answers the run that started it, to wake, and when to retry it. */
  readonly end: (run: string, status: "succeeded" | "failed", error?: string) => Promise<EndAnswer>
  /** A failed run's retry, once its backoff is over: its row made, or why not. */
  readonly prepareRetry: (run: string) => Promise<RetryPlan>
  /** A retry that waited its last look: dropped, and the failure told. */
  readonly dropRetry: (run: string) => Promise<void>
}

/** Where a run is: plain JSON, so it can be kept as it is. */
export type Stage =
  | { readonly at: "begin" }
  /** Its script, for the nth time from the top. */
  | { readonly at: "part"; readonly n: number }
  /** Until its time, or until something wakes it (an event sent, a child run ending). */
  | { readonly at: "wait"; readonly n: number; readonly wakeAt?: number }
  | { readonly at: "end"; readonly status: "succeeded" | "failed"; readonly error?: string }
  /** Wakes the run that started it. */
  | { readonly at: "tell"; readonly parent: string; readonly retryIn?: number }
  /** Before its retry is looked at. */
  | { readonly at: "rest"; readonly seconds: number; readonly look: number }
  | { readonly at: "retry"; readonly look: number }
  /** Its retry, a run of its own. */
  | { readonly at: "start"; readonly id: string; readonly input: RunInput }
  | { readonly at: "drop" }
  | { readonly at: "over" }

/** What carrying out a stage answers; the others answer nothing. */
interface Answers {
  readonly part: PartEnd
  readonly end: EndAnswer
  readonly retry: RetryPlan
}
export type AnswerOf<S extends Stage> = S["at"] extends keyof Answers ? Answers[S["at"]] : unknown

/** Parts a run may take: each sleep, wait or child run is one more. */
const mostParts = 2000
/** How long a run waits between parts with nothing set to wake it but a message. */
const longestWaitSeconds = 30 * 86400
/** How often a retry looks again while a one-at-a-time job has a run going, and for how long (a day). */
const retryLookSeconds = 10
const mostRetryLooks = 8640

export const first: Stage = { at: "begin" }

/** The stage after `stage`, which came to `answer`. */
export function next<At extends Stage>(stage: At, answer: AnswerOf<At>): Stage
export function next(stage: Stage, answer: unknown): Stage {
  switch (stage.at) {
    case "begin":
      return { at: "part", n: 1 }
    case "part": {
      const ended = answer as PartEnd
      if (ended.kind === "done") return { at: "end", status: "succeeded" }
      if (ended.kind === "failed") return { at: "end", status: "failed", error: ended.error }
      return {
        at: "wait",
        n: stage.n,
        ...(ended.wakeAt === undefined ? {} : { wakeAt: ended.wakeAt }),
      }
    }
    case "wait":
      if (stage.n < mostParts) return { at: "part", n: stage.n + 1 }
      return {
        at: "end",
        status: "failed",
        error: `the script stopped to wait more than ${mostParts} times`,
      }
    case "end": {
      const { parent, retryIn } = answer as EndAnswer
      if (parent !== null)
        return { at: "tell", parent, ...(retryIn === undefined ? {} : { retryIn }) }
      return retryAfter(retryIn)
    }
    case "tell":
      return retryAfter(stage.retryIn)
    case "rest":
      return stage.look > mostRetryLooks ? { at: "drop" } : { at: "retry", look: stage.look }
    case "retry": {
      const plan = answer as RetryPlan
      if (plan.kind === "none") return { at: "over" }
      if (plan.kind === "start") return { at: "start", id: plan.id, input: plan.input }
      return { at: "rest", seconds: retryLookSeconds, look: stage.look + 1 }
    }
    case "start":
    case "drop":
    case "over":
      return { at: "over" }
  }
}

const retryAfter = (seconds: number | undefined): Stage =>
  seconds === undefined ? { at: "over" } : { at: "rest", seconds, look: 1 }

/** How long a run that waits is left alone, unless something wakes it. */
export const waitSeconds = (wakeAt: number | undefined, now: number): number =>
  wakeAt === undefined
    ? longestWaitSeconds
    : Math.min(Math.max(Math.ceil((wakeAt - now) / 1000), 0), longestWaitSeconds)
