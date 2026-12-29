// The one machine that a throne in the cloud has: Linux in its person's own browser, with herdr-core
// in it, while a page that runs it is open. Its terminals are in the fleet as another machine's are on
// any throne (`browser/t3`), and what throne's actions ask of one is asked of that herdr-core, over
// the page's socket (link.ts): {id, method, params} there, {id, result} or {id, error} back, and
// {fleet} whenever something in it changes.
//
// What runs in that Linux may be anybody's program, and can ask its herdr-core for what it likes. So
// of a terminal only what it looks like is taken from there: how it is labelled, whose child it is,
// is kept here as throne said it, and no program in it is taken for an agent or for a question.
import type { Db } from "@throne/chat-server/pg"
import { writing } from "../db/room.ts"
import { toTerminal } from "../../../server/src/fleet.ts"
import { browserShell, type Terminal } from "@throne/protocol"

/** Its name, before the address of each of its terminals. */
export const browser = "browser"
const prefix = `${browser}/`
export const inBrowser = (address: string): boolean => address.startsWith(prefix)

export const closed =
  "The shell runs in the person's own browser, and needs Throne open there. No page has it open now."

/** What is asked of that herdr-core, and nothing else that it could do. */
const asked = new Set([
  "terminal.run",
  "terminal.get",
  "terminal.read",
  "terminal.send",
  // The page's own: types a line where there is one, waits for what comes of it and reads the screen.
  "terminal.typed",
  "terminal.keys",
  "terminal.interrupt",
  "terminal.wait",
  "terminal.kill",
])
/** How long an answer may take, and how long when Linux has to start first. */
const answerMs = 20_000
const startMs = 90_000
/** How long a page that was only just loaded has to offer its shell, before there is said to be none. */
const soonMs = 5_000
const mostTerminals = 50
/** How many terminals' labels are kept, of those that may come back when the page does. */
const mostKept = 300

type Raw = Record<string, unknown>
interface Seen {
  /** The page that has them, and its Linux. */
  readonly page: string
  readonly core: string
  readonly terminals: ReadonlyArray<Raw>
}
type Labels = Readonly<Record<string, Readonly<Record<string, string>>>>

export class ShellError extends Error {
  constructor(
    message: string,
    readonly kind: string,
    readonly status = 409,
  ) {
    super(message)
  }
}

/** What was asked went with the page: nothing of it is left. */
class PageLeft extends ShellError {
  constructor() {
    super("The page with the shell was closed meanwhile.", "unavailable")
  }
}

export interface ShellDeps {
  readonly db: Db
  /** The pages that are open and could run it, the newest first. */
  readonly pages: () => Promise<ReadonlyArray<string>>
  readonly say: (page: string, text: string) => Promise<boolean>
  readonly changed: () => void
}

const text = (value: unknown, most: number): string =>
  // oxlint-disable-next-line no-control-regex
  typeof value === "string" ? value.replaceAll(/[\u0000-\u001f\u007f]/g, " ").slice(0, most) : ""
const number = (value: unknown, most: number): number =>
  typeof value === "number" && value >= 0 && value <= most ? Math.floor(value) : 0
const own = /^t[0-9a-z]{1,10}$/
/** Of what a page says of a terminal, as much as is shown. */
const looks = (one: Raw): Raw => {
  const front = one.foreground as { name?: unknown; cwd?: unknown } | null | undefined
  return {
    address: one.address,
    title: text(one.title, 200),
    cwd: text(one.cwd, 500),
    cols: number(one.cols, 1000),
    rows: number(one.rows, 1000),
    created_ms: number(one.created_ms, Number.MAX_SAFE_INTEGER),
    foreground: front ? { name: text(front.name, 60), cwd: text(front.cwd, 500) } : null,
  }
}

export class Shell {
  private seen: Seen | undefined
  private labels: Labels = {}
  private readonly waiting = new Map<
    string,
    { page: string; done: (value: unknown) => void; fail: (error: Error) => void }
  >()

  constructor(private readonly deps: ShellDeps) {}

  /** As the machine starts: a page may have been there all along. */
  async load(): Promise<void> {
    const { db, pages } = this.deps
    const kept = async <A>(key: string) => {
      const row = await db.get<{ value: string }>("SELECT value FROM kv WHERE key=?", key)
      return row && (JSON.parse(row.value) as A)
    }
    this.labels = (await kept<Labels>("cloud:shell-labels")) ?? {}
    const seen = await kept<Seen>("cloud:shell")
    if (seen && (await pages()).includes(seen.page)) this.seen = seen
  }
  private keep(key: string, value: unknown): Promise<unknown> {
    // It says what there is, and is little: a machine that is full writes it down too.
    return writing("own", () =>
      this.deps.db.run(
        "INSERT INTO kv(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
        key,
        JSON.stringify(value),
      ),
    )
  }

  /** Whether Linux runs in a page now. */
  get open(): boolean {
    return this.seen !== undefined
  }
  private labelled(core: string, { address, created_ms }: Raw): string {
    return `${core}:${String(address)}:${String(created_ms)}`
  }
  private raw(one: Raw): Raw {
    return {
      ...looks(one),
      address: prefix + String(one.address),
      name: null,
      state: "live",
      status: null,
      turn: 0,
      labels: {
        ...(this.labels[this.labelled(this.seen?.core ?? "", one)] ?? {
          "throne.kind": "terminal",
        }),
        ...browserShell,
      },
    }
  }
  /** How many are being opened. */
  private opening = 0
  terminals(): ReadonlyArray<Terminal> {
    const { core, terminals } = this.seen ?? { core: "", terminals: [] }
    return (
      terminals
        // The page tells of a new one before it is known whose it is, and a page shows an agent's own
        // beside it as it comes: so it comes once that is known.
        .filter((one) => this.opening === 0 || this.labels[this.labelled(core, one)] !== undefined)
        .map((one) => toTerminal(this.raw(one)))
    )
  }

  /** What a page said. */
  async heard(page: string, said: string): Promise<void> {
    let message: {
      id?: unknown
      result?: unknown
      error?: { message?: unknown; kind?: unknown }
      fleet?: { core?: unknown; terminals?: unknown }
    }
    try {
      message = JSON.parse(said)
    } catch {
      return
    }
    if (typeof message.id === "string") {
      const one = this.waiting.get(message.id)
      // Each is answered by the page that was asked.
      if (!one || one.page !== page) return
      this.waiting.delete(message.id)
      if (message.error)
        one.fail(
          new ShellError(
            text(message.error.message, 500) || "it failed",
            text(message.error.kind, 40),
            message.error.kind === "not_found" ? 404 : 409,
          ),
        )
      else one.done(message.result)
      return
    }
    if (!message.fleet || !Array.isArray(message.fleet.terminals)) return
    // Another browser has it already, for as long as it is there.
    if (
      this.seen &&
      this.seen.page !== page &&
      (await this.deps.pages()).includes(this.seen.page)
    ) {
      await this.deps.say(page, JSON.stringify({ taken: true }))
      return
    }
    const all = message.fleet.terminals as Raw[]
    const terminals = all
      .filter((one) => own.test(String(one?.address)) && one.state === "live")
      .slice(0, mostTerminals)
      .map(looks)
    const seen: Seen = { page, core: text(message.fleet.core, 64), terminals }
    // A program that writes its title again and again has nobody told of it.
    if (JSON.stringify(seen) === JSON.stringify(this.seen)) return
    const which = (one: Seen | undefined) =>
      JSON.stringify([one?.page, one?.core, one?.terminals.map((of) => this.labelled("", of))])
    const written = which(seen) === which(this.seen)
    this.seen = seen
    // Which terminals there are is written down. How they look now is told, and nothing is written for
    // it: a machine that begins anew has them as they were, until the page says more.
    if (!written) await this.keep("cloud:shell", this.seen)
    this.deps.changed()
  }

  /** A page is gone, and what it was asked is not answered any more. */
  async left(page: string): Promise<void> {
    for (const [id, one] of this.waiting)
      if (one.page === page) {
        this.waiting.delete(id)
        one.fail(new PageLeft())
      }
    if (this.seen?.page !== page) return
    this.seen = undefined
    await this.keep("cloud:shell", null)
    this.deps.changed()
  }

  private async ask(method: string, params: Raw, ms: number): Promise<unknown> {
    const page = this.seen?.page ?? (await this.deps.pages())[0]
    const no = new ShellError(closed, "unavailable")
    if (page === undefined) throw no
    const id = crypto.randomUUID()
    const answer = new Promise<unknown>((done, fail) => this.waiting.set(id, { page, done, fail }))
    answer.catch(() => undefined)
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      if (!(await this.deps.say(page, JSON.stringify({ id, method, params })))) {
        // It went without a word, as a page does whose computer was shut.
        await this.left(page)
        throw method === "terminal.run" ? new PageLeft() : no
      }
      const late = new Promise<never>(
        (_, fail) =>
          (timer = setTimeout(
            () => fail(new ShellError("The page with the shell did not answer.", "unavailable")),
            ms,
          )),
      )
      return await Promise.race([answer, late])
    } finally {
      clearTimeout(timer)
      this.waiting.delete(id)
    }
  }

  /** Asks its herdr-core about one of its terminals, whose address here has the machine's name before it. */
  async call(method: string, params: Raw): Promise<unknown> {
    if (!asked.has(method))
      throw new ShellError("a shell in the browser has no such thing", "unsupported")
    if (!this.seen && (await this.deps.pages()).length > 0 && method !== "terminal.run")
      throw new ShellError("no such terminal", "not_found", 404)
    const terminal = String(params.terminal).slice(prefix.length)
    if (!own.test(terminal)) throw new ShellError("no such terminal", "not_found", 404)
    const wait =
      method === "terminal.wait"
        ? Number(params.timeout ?? 45) * 1000
        : method === "terminal.typed"
          ? Number(params.seconds) * 1000
          : 0
    const got = await this.ask(method, { ...params, terminal }, answerMs + wait)
    if (method === "terminal.get") {
      const one = got as Raw
      if (one?.address !== terminal) throw new ShellError("no such terminal", "not_found", 404)
      return this.raw(one)
    }
    if (method === "terminal.read") {
      const { text: shown, complete } = got as { text?: unknown; complete?: unknown }
      return { text: String(shown ?? "").slice(0, 400_000), complete: complete === true }
    }
    return got
  }

  /** Types a line into one, if there is one, and answers the screen once it has ended or after so long. */
  async typed(address: string, seconds: number, line?: string): Promise<string> {
    const got = (await this.call("terminal.typed", {
      terminal: address,
      seconds,
      ...(line === undefined ? {} : { text: line }),
    })) as { text?: unknown; ended?: unknown }
    return JSON.stringify({
      ended: got?.ended === true,
      screen: String(got?.text ?? "").slice(-40_000),
    })
  }

  /** Opens one: a shell, or a command in one that stays when it has ended. */
  async run(params: Raw, labels: Readonly<Record<string, string>>): Promise<{ address: string }> {
    this.opening++
    try {
      return await this.begin(params, labels)
    } finally {
      this.opening--
      this.deps.changed()
    }
  }
  /** Loaded anew, a page is gone for a moment, and what it was asked is asked of it again. */
  private async starts(params: Raw): Promise<Raw> {
    const ask = async () => {
      for (const until = Date.now() + soonMs; !this.seen && Date.now() < until;) {
        if ((await this.deps.pages()).length > 0) break
        await new Promise((done) => setTimeout(done, 200))
      }
      return (await this.ask("terminal.run", params, this.seen ? answerMs : startMs)) as Raw
    }
    try {
      return await ask()
    } catch (error) {
      if (!(error instanceof PageLeft)) throw error
      return ask()
    }
  }
  private async begin(
    params: Raw,
    labels: Readonly<Record<string, string>>,
  ): Promise<{ address: string }> {
    const { argv, cwd, env, stay } = params
    const got = await this.starts({
      // A command's shell stays when it has ended, as throne has it on a machine (launch.ts); without
      // one it is a login shell alone.
      ...(stay === true
        ? {
            argv: ["sh", "-lc", 'eval "$1"; exec "${SHELL:-sh}" -l', "sh", (argv as string[])[2]],
          }
        : {}),
      ...(cwd === undefined ? {} : { cwd }),
      ...(env === undefined ? {} : { env }),
      // It is there again when the page is loaded again, and gone when its shell is left.
      keep: true,
      rm: true,
    })
    if (!own.test(String(got?.address)))
      throw new ShellError("no terminal was opened", "spawn_failed")
    const created = (await this.ask("terminal.get", { terminal: got.address }, answerMs)) as Raw
    const { core = "" } = this.seen ?? {}
    this.labels = Object.fromEntries(
      [
        ...Object.entries(this.labels),
        [this.labelled(core, { ...created, address: got.address }), labels] as const,
      ].slice(-mostKept),
    )
    await this.keep("cloud:shell-labels", this.labels)
    return { address: prefix + String(got.address) }
  }

  /** The terminals that were opened under an agent end with it, as on any machine. */
  async ended(agent: string): Promise<void> {
    for (const one of this.terminals())
      if (one.labels["throne.parent"] === agent)
        await this.call("terminal.kill", { terminal: one.address }).catch(() => undefined)
  }
}
