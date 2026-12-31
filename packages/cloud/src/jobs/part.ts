// A job's script in its isolate, as throne asks it: what it says of itself, and one part of a run.
// How a run goes is throne's own (server/src/jobs/sdk/core.ts). Parts of several runs of one
// revision may be here at once, so what is a part's is kept with the part.
import { WorkerEntrypoint } from "cloudflare:workers"
import { __begin, __read, type JobDefinition } from "../../../server/src/jobs/sdk/core.ts"
import { early, printing } from "./bare.ts"
import type { __Ended, __Programs } from "../../../server/src/jobs/sdk/core.ts"

/** What throne gives a part, by the names a script's process has on a machine. */
export type PartEnv = Readonly<Record<string, string>>
/** What a part can ask of throne: the calls of its own run, and to keep what it printed. */
export interface PartSdk {
  ask(op: string, body: string): Promise<{ readonly status: number; readonly text: string }>
  say(text: string, error: boolean): Promise<void>
  /** Answers when throne has ended the part, and with what. */
  killed(): Promise<number>
}

/** What a part printed, told a few times a second and before it ends. */
function teller(sdk: PartSdk) {
  let kept: Array<readonly [string, boolean]> = early.splice(0)
  let timer: ReturnType<typeof setTimeout> | undefined
  let telling: Promise<unknown> = Promise.resolve()
  const flush = () => {
    clearTimeout(timer)
    timer = undefined
    const all = kept
    kept = []
    for (const error of [false, true]) {
      const text = all.flatMap(([one, its]) => (its === error ? [one] : [])).join("")
      if (text !== "") telling = telling.then(() => sdk.say(text, error)).catch(() => undefined)
    }
  }
  return {
    print: (text: string, error: boolean) => {
      kept.push([text, error])
      timer ??= setTimeout(flush, 250)
    },
    end: () => {
      flush()
      return telling
    },
  }
}

/** Runs a program in the run's container (box/box.ts), and waits for it however long that takes. */
const programsOf =
  (sdk: PartSdk): __Programs =>
  async ({ said, ...given }, signal) => {
    const { id, keep } = given
    /** This try of it, and no later one by the same id: what is ended before it began never begins. */
    const turn = crypto.randomUUID()
    const asked = { ...given, turn }
    const call = async <A>(op: string, body: object): Promise<A> => {
      const { status, text } = await sdk.ask(`program/${op}`, JSON.stringify(body))
      const answer = JSON.parse(text) as A & { error?: string }
      if (status >= 300) throw new Error(answer.error ?? "throne did not say why")
      return answer
    }
    const quit = () => void call("kill", { id, turn }).catch(() => undefined)
    signal.addEventListener("abort", quit)
    try {
      interface Told {
        readonly out: string
        readonly err: string
        readonly waits?: boolean
        readonly over?: { readonly code: number; readonly why?: string }
      }
      const ended = (code: number, why?: string): __Ended => ({
        out,
        err,
        code,
        ...(why === undefined ? {} : { why }),
      })
      let [out, err] = ["", ""]
      /** What of each was told, up to the end of a line. */
      const told = { out: 0, err: 0 }
      const tell = (way: "out" | "err", all: string, end: boolean) => {
        const to = end ? all.length : all.lastIndexOf("\n") + 1
        if (to > told[way]) said?.(all.slice(told[way], to).replace(/\n$/, ""))
        told[way] = Math.max(told[way], to)
      }
      for (;;) {
        if (signal.aborted) throw new Error("it was stopped")
        const begun = await call<Told>("start", asked)
        if (begun.over) return ended(begun.over.code, begun.over.why)
        if (signal.aborted) throw new Error("it was stopped")
        if (!begun.waits) break
        // Another run has the place: throne waited a while, and is asked again.
      }
      const since = Date.now()
      for (;;) {
        // Its lines come soon at first. Each look is one of what a part may ask.
        const gone = Date.now() - since
        const ms = said === undefined || gone > 600_000 ? 50_000 : gone < 60_000 ? 2000 : 15_000
        const more = await call<Told>("wait", {
          id,
          turn,
          out: out.length,
          err: err.length,
          ms,
          keep,
        })
        out += more.out
        err += more.err
        const end = more.over !== undefined
        if (said) {
          tell("out", out, end)
          tell("err", err, end)
        }
        if (more.over) return ended(more.over.code, more.over.why)
      }
    } finally {
      signal.removeEventListener("abort", quit)
    }
  }

export const scriptWorker = (definition: unknown) =>
  class extends WorkerEntrypoint {
    read(pipeline: boolean): string {
      return JSON.stringify(__read(definition as never, pipeline === true ? "pipeline" : "script"))
    }
    async part(env: PartEnv, sdk: PartSdk): Promise<number> {
      const told = teller(sdk)
      let over = false
      try {
        return await printing.run(
          told.print,
          () =>
            new Promise<number>((exit, fail) => {
              __begin(definition as JobDefinition, false, {
                env,
                programs: programsOf(sdk),
                // A process is gone once it has ended. Here what is left of the script waits for ever.
                ask: (op, body) => (over ? new Promise(() => {}) : sdk.ask(op, body)),
                exit: (code) => {
                  over = true
                  exit(code)
                },
              }).catch(fail)
              // As this call is answered, Cloudflare ends whatever of it still goes on. A machine
              // that is gone takes its scripts along.
              sdk.killed().then(exit, () => exit(137))
            }),
        )
      } finally {
        over = true
        await told.end()
      }
    }
  }
