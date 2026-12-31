// In the place of the server's jobs/process.ts: a part's script in an isolate (host.ts), held by the
// runner as it holds a process.
import { RpcTarget } from "cloudflare:workers"
import type { ScriptProcess } from "../../../server/src/jobs/process.ts"
import { hosted, readyIn } from "./build.ts"
import type { PartSdk } from "./part.ts"
import type { Programs } from "../box/programs.ts"

/** Answers a script's calls as the local listener does on a machine: the runner's `serveSdk`. */
type Serve = (request: Request, op: string) => Promise<Response>
let serve: Serve | undefined
/** What a script asks for its programs (box/programs.ts), by the run that it is of. */
type Program = Pick<Programs, "ask" | "over"> & {
  /** Keeps the machine while this is under way. */
  readonly hold: (work: Promise<unknown>) => void
}
let programs: Program | undefined
/** How long a part may go on (limits.ts). */
let minutes = Infinity
export const answerWith = (one: Serve, partMinutes: number, its: Program): void => {
  serve = one
  programs = its
  minutes = partMinutes
}

/** What one part is given to ask throne with. Its token stays here: the script never has it. */
class Sdk extends RpcTarget implements PartSdk {
  #token: string
  #said: (text: string, error: boolean) => void
  #ended: Promise<number>
  #program: (op: string, body: string) => Promise<unknown>
  constructor(
    token: string,
    said: (text: string, error: boolean) => void,
    ended: Promise<number>,
    program: (op: string, body: string) => Promise<unknown>,
  ) {
    super()
    this.#program = program
    this.#token = token
    this.#said = said
    this.#ended = ended
  }
  async ask(op: string, body: string) {
    const program = /^program\/(\w+)$/.exec(String(op))?.[1]
    if (program !== undefined)
      try {
        return { status: 200, text: JSON.stringify(await this.#program(program, String(body))) }
      } catch (error) {
        const said = error instanceof Error ? error.message : String(error)
        return { status: 500, text: JSON.stringify({ error: said }) }
      }
    const answer = await serve!(
      new Request("http://throne/", {
        method: "POST",
        headers: { authorization: `Bearer ${this.#token}` },
        body: String(body),
      }),
      String(op),
    )
    return { status: answer.status, text: await answer.text() }
  }
  async say(text: string, error: boolean) {
    this.#said(String(text), error === true)
  }
  /** Answers once the runner has ended it: a call that nobody waits for goes on otherwise. */
  killed() {
    return this.#ended
  }
}

export function startScript(dir: string, env: Readonly<Record<string, string>>): ScriptProcess {
  const { THRONE_JOB_TOKEN: token, THRONE_URL: _, ...given } = env
  const code = readyIn(dir)
  if (!token || !code) throw new Error("the script is not ready")
  const bytes = new TextEncoder()
  const stream = () => {
    let into!: ReadableStreamDefaultController<Uint8Array>
    const from = new ReadableStream<Uint8Array>({ start: (controller) => void (into = controller) })
    return { from, into }
  }
  const out = stream()
  const err = stream()
  let ended: number | null = null
  let timer: ReturnType<typeof setTimeout> | undefined
  const { promise: exited, resolve } = Promise.withResolvers<number>()
  const run = env.THRONE_RUN_ID ?? ""
  /** While it waits for a program, its own time stands still: the container has a limit of its own. */
  let waiting = 0
  let waited = 0
  let since = 0
  /** Aborted as this part is over: what was asked for it begins nothing any more. */
  const part = new AbortController()
  const program = async (op: string, body: string) => {
    if (!programs || ended !== null) throw new Error("the script is over")
    if (waiting++ === 0) since = Date.now()
    try {
      return await programs.ask(
        run,
        op,
        JSON.parse(body) as Record<string, unknown>,
        given,
        part.signal,
      )
    } finally {
      if (--waiting === 0) waited += Date.now() - since
    }
  }
  const end = (exit: number) => {
    if (ended !== null) return
    ended = exit
    clearTimeout(timer)
    part.abort()
    // 75: it stopped to wait, and goes on in another part.
    programs?.hold(
      programs
        .over(run, exit !== 75)
        .catch((error: unknown) =>
          console.log(`jobs: the container of ${run} was not ended: ${String(error)}`),
        ),
    )
    out.into.close()
    err.into.close()
    resolve(exit)
  }
  const said = (text: string, error: boolean) => {
    if (ended === null) (error ? err : out).into.enqueue(bytes.encode(text))
  }
  return {
    pid: 0,
    stdout: out.from,
    stderr: err.from,
    exited,
    get exitCode() {
      return ended
    },
    signalCode: null,
    begin: () => {
      if (ended !== null) return
      // Or one that waits for an answer that never comes would keep its place from all others.
      const begun = Date.now()
      const late = () => {
        const now = Date.now()
        const its = now - begun - waited - (waiting > 0 ? now - since : 0)
        const left = minutes * 60_000 - its
        if (left > 0) timer = setTimeout(late, Math.min(left, 2 ** 31 - 1))
        else {
          said(
            `throne: the script went on for ${minutes} minute${minutes === 1 ? "" : "s"} without stopping to wait, and no longer is allowed here. Give what it asks for a time limit, and wait with sleep or waitFor.\n`,
            true,
          )
          end(1)
        }
      }
      late()
      hosted()
        .part(code.id, async () => code.modules, given, new Sdk(token, said, exited, program))
        .then(end, (error: unknown) => {
          said(`${error instanceof Error ? error.message : error}\n`, true)
          end(1)
        })
    },
    release: () => {},
    kill: () => end(137),
  }
}
