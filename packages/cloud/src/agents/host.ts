// What the machine asks of the guard's Worker for its agents: a model's answer, a public page's words,
// a program run in an isolate of its own, and word to the open pages. Reached by a machine alone, as
// jobs' Host is (jobs/host.ts).
import { WorkerEntrypoint } from "cloudflare:workers"
import type { Answer } from "../browser/browser.ts"
import type { Env } from "../guard.ts"
import { counted } from "../jobs/host.ts"
import { isPublic } from "../public.ts"
import { foreign } from "../settings.ts"
import type { Begins, SharingMeter } from "../share/line.ts"
import type { Live } from "./pages.ts"
import type { Offer } from "../shell/link.ts"
import { type ModelCall, modelsOf } from "./model.ts"
import { readPage, type Page } from "./web.ts"

const runner = `import { exports, WorkerEntrypoint } from "cloudflare:workers"
import { format } from "node:util"
import program from "./program.js"
const said = []
let size = 0
for (const name of ["log", "info", "debug", "warn", "error"])
  console[name] = (...all) => {
    const line = format(...all)
    if ((size += line.length) <= 200000) said.push(line)
  }
Object.defineProperty(globalThis, "caches", { value: undefined })
// It can't call itself (jobs/alone.ts).
Object.defineProperty(exports, "default", { value: undefined })
export default class extends WorkerEntrypoint {
  async run() {
    let answer, error
    try {
      const value = await program()
      answer = value === undefined ? undefined : typeof value === "string" ? value : JSON.stringify(value, null, 2)
    } catch (thrown) {
      error = String(thrown?.stack ?? thrown).slice(0, 4000)
    }
    return { said: said.join("\\n"), answer: answer?.slice(0, 200000), error }
  }
}
`
/** How long it may compute. */
const runMs = 30_000
export interface Ran {
  readonly said: string
  readonly answer?: string
  readonly error?: string
}

export class AgentHost extends WorkerEntrypoint<Env, { readonly machine: string }> {
  private get guard() {
    const { GUARDS } = this.env
    return GUARDS.get(GUARDS.idFromString(this.ctx.props.machine))
  }

  /** The public internet alone (jobs/host.ts). */
  private get net() {
    const { machine } = this.ctx.props
    return this.ctx.exports.Net({ props: { machine } }) as {
      fetch(request: Request): Promise<Response>
    }
  }

  models() {
    return modelsOf(this.env)
  }

  /** A model's answer, by the guard, which holds the books (model.ts). */
  ask(call: ModelCall): Promise<Response> {
    return this.guard.ask(call)
  }

  /** The machine waits for this call no more, or for any that it made before. */
  left(id?: string): Promise<void> {
    return this.guard.left(id)
  }

  /** A public page's words. */
  page(address: string): Promise<Page> {
    return readPage(address, isPublic, (request) => this.net.fetch(request))
  }

  /** Runs the body of an async function, with nothing to reach but, where `net`, what anyone does. */
  async run(code: string, net: boolean): Promise<Ran> {
    // A new isolate for each: nothing of one run is there in another.
    const { machine } = this.ctx.props
    const id = `code:${machine}:${crypto.randomUUID()}`
    const load = () =>
      this.env.LOADER.get(id, () => ({
        ...foreign,
        mainModule: "main.js",
        modules: {
          "main.js": { js: runner },
          "program.js": { js: `export default async () => {\n${code}\n}\n` },
        },
        env: {},
        globalOutbound: net ? this.ctx.exports.Net({ props: { script: machine } }) : null,
        limits: { cpuMs: runMs, subRequests: 50 },
        tails: [this.ctx.exports.Measured({ props: { machine, isolate: id } })],
      }))
    return counted(this.env.GUARDS, machine, { isolate: id, most: runMs, asks: true }, () =>
      (load().getEntrypoint() as { run(): Promise<Ran> }).run(),
    )
  }

  // Its browser (browser/browser.ts), as the agent at `agent`.
  private get browser() {
    const { BROWSERS } = this.env
    if (!BROWSERS) throw new Error("there is no browser here")
    return BROWSERS.getByName(this.ctx.props.machine)
  }
  async browserOpen(agent: string, url: string): Promise<Answer> {
    return this.browser.go(agent, url)
  }
  async browserRead(agent: string): Promise<Answer> {
    return this.browser.read(agent)
  }
  async browserPress(agent: string, ref: number): Promise<Answer> {
    return this.browser.press(agent, ref)
  }
  async browserType(agent: string, ref: number, text: string, enter: boolean): Promise<Answer> {
    return this.browser.type(agent, ref, text, enter)
  }
  async browserPicture(agent: string): Promise<{ picture: string } | { no: string }> {
    return this.browser.shot(agent)
  }

  /** The page in the person's own Chrome, and a word to it (browser/own.ts). */
  async pageNumber(): Promise<number> {
    return this.guard.pageNumber()
  }
  async tookNumbers(next: number): Promise<void> {
    await this.guard.tookNumbers(next)
  }
  async ownPage(wanted?: string): Promise<string | null> {
    return this.guard.ownPage(wanted)
  }
  async tellOwn(page: string, text: string): Promise<boolean> {
    return this.guard.tellOwn(page, text)
  }
  // Its shared pages (share/line.ts): whose they are, and how many there may be, is said here.
  private get shares() {
    const { SHARES } = this.env
    if (!SHARES) throw new Error("nothing is shared here")
    return SHARES
  }
  async shareMost() {
    const meter = this.env.METER as SharingMeter | undefined
    // A meter of before there was sharing gives none.
    const most = await meter?.sharing?.({ machine: this.ctx.props.machine })
    return { pages: most?.pages ?? 0, bytes: (most?.mb ?? 0) * 2 ** 20, opened: most?.opened ?? 0 }
  }
  async shareBegin(of: Omit<Begins, "machine" | "most">) {
    return this.shares.begin({
      page: of.page,
      version: of.version,
      title: of.title,
      files: of.files,
      scripts: of.scripts,
      private: of.private === true,
      machine: this.ctx.props.machine,
      most: await this.shareMost(),
    })
  }
  async sharePut(of: { page: string; version: string; hash: string }, bytes: Uint8Array) {
    await this.shares.put({ ...of, machine: this.ctx.props.machine }, bytes)
  }
  async shareFinish(of: { page: string; version: string }) {
    return this.shares.finish({ ...of, machine: this.ctx.props.machine })
  }
  async shareHide(page: string) {
    return this.shares.hide({ page, machine: this.ctx.props.machine })
  }
  async shareEnd(page: string): Promise<void> {
    await this.shares.end({ page, machine: this.ctx.props.machine })
  }
  async shareList() {
    return this.shares.list(this.ctx.props.machine)
  }

  /** The pages that could run the shell, the newest first (shell/link.ts), and a word to one of them. */
  async shells(): Promise<Offer[]> {
    return this.guard.shells()
  }
  async tellShell(page: string, text: string): Promise<boolean> {
    return this.guard.tellShell(page, text)
  }

  /** Sends the open pages an event of a stream of theirs; answers how many there are. */
  async tell(live: Live, frame: string): Promise<number> {
    return this.guard.tell(live, frame)
  }
}
