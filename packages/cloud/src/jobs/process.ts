// In the place of the server's jobs/process.ts: a part's script in an isolate (host.ts), held by the
// runner as it holds a process.
import { RpcTarget } from "cloudflare:workers"
import type { ScriptProcess } from "../../../server/src/jobs/process.ts"
import { hosted, readyIn } from "./build.ts"
import type { PartSdk } from "./part.ts"

/** Answers a script's calls as the local listener does on a machine: the runner's `serveSdk`. */
type Serve = (request: Request, op: string, size: number) => Promise<Response>
let serve: Serve | undefined
export const answerWith = (one: Serve): void => {
  serve = one
}

/** What one part is given to ask throne with. Its token stays here: the script never has it. */
class Sdk extends RpcTarget implements PartSdk {
  #token: string
  #said: (text: string, error: boolean) => void
  #ended: Promise<number>
  constructor(token: string, said: (text: string, error: boolean) => void, ended: Promise<number>) {
    super()
    this.#token = token
    this.#said = said
    this.#ended = ended
  }
  async ask(op: string, body: string) {
    const answer = await serve!(
      new Request("http://throne/", {
        method: "POST",
        headers: { authorization: `Bearer ${this.#token}` },
        body: String(body),
      }),
      String(op),
      String(body).length,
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
  const { promise: exited, resolve } = Promise.withResolvers<number>()
  const end = (exit: number) => {
    if (ended !== null) return
    ended = exit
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
      hosted()
        .part(code.id, async () => code.modules, given, new Sdk(token, said, exited))
        .then(end, (error: unknown) => {
          said(`${error instanceof Error ? error.message : error}\n`, true)
          end(1)
        })
    },
    release: () => {},
    kill: () => end(137),
  }
}
