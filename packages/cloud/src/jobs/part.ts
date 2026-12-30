// A job's script in its isolate, as throne asks it: what it says of itself, and one part of a run.
// How a run goes is throne's own (server/src/jobs/sdk/core.ts). Parts of several runs of one
// revision may be here at once, so what is a part's is kept with the part.
import { WorkerEntrypoint } from "cloudflare:workers"
import { __begin, __read, type JobDefinition } from "../../../server/src/jobs/sdk/core.ts"
import { early, printing } from "./bare.ts"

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
