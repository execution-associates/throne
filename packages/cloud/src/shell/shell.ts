// The machines that a throne in the cloud has: Linux in its person's own browsers, with herdr-core in
// it, while a page that runs it is open. Each browser has its own, with files of its own, and goes by
// the device it is on: its terminals are in the fleet as another machine's are on any throne
// (`browser-mac/t3`, `browser-iphone/t1`), and what throne's actions ask of one is asked of that herdr-core, over
// the page's socket (link.ts): {id, method, params} there, {id, result} or {id, error} back, and
// {fleet} whenever something in it changes.
//
// What runs in that Linux may be anybody's program, and can ask its herdr-core for what it likes. So
// of a terminal only what it looks like is taken from there: how it is labelled, whose child it is,
// is kept here as throne said it, and no program in it is taken for an agent or for a question.
import { AsyncLocalStorage } from "node:async_hooks"
import type { Db } from "@throne/chat-server/pg"
import { writing } from "../db/room.ts"
import { toTerminal } from "../../../server/src/fleet.ts"
import { browserShell, type Terminal } from "@throne/protocol"
import type { Offer } from "./link.ts"

/** A browser's name comes before the address of each of its terminals. */
const addressed = /^(browser-[a-z\d-]{1,40})\/(t[\da-z]{1,10})$/
export const inBrowser = (address: string): boolean => addressed.test(address)
/** The agent that opens a terminal, where it is not its person who does. */
const starter = new AsyncLocalStorage<string>()
export const openedBy = <A>(agent: string, work: () => A): A => starter.run(agent, work)
/** The browser that the person's page says its request comes from. */
const asking = new AsyncLocalStorage<string>()
/** It only says which of the person's own pages to take first, and lets nobody do anything. */
export const askedFrom = <A>(browser: string | null, work: () => A): A =>
  browser === null ? work() : asking.run(browser, work)
/** What an agent does from here is its own, and comes from no browser. */
export const askedFromNone = <A>(work: () => A): A => asking.exit(work)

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
/** A page that is awake answers at once, whatever it has to start: one that doesn't is passed over. */
const aliveMs = 5_000
/** How many browsers are known by name. */
const mostBrowsers = 30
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

/** It is there, and says nothing. */
class PageQuiet extends ShellError {
  constructor() {
    super("The page with the shell did not answer.", "unavailable")
  }
}

export interface ShellDeps {
  readonly db: Db
  /** The pages that are open and could run it: the one that its person was at last first (link.ts). */
  readonly pages: () => Promise<ReadonlyArray<Offer>>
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
  /** By browser, those whose Linux runs. */
  private readonly seen = new Map<string, Seen>()
  /** What each browser goes by. */
  private browsers: Readonly<Record<string, { readonly name: string; readonly label: string }>> = {}
  /** The browser that each agent's person last wrote to it from. */
  private readonly wroteFrom = new Map<string, string>()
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
    this.browsers = (await kept<Shell["browsers"]>("cloud:shell-browsers")) ?? {}
    const seen = Object.entries((await kept<Record<string, Seen>>("cloud:shell-seen")) ?? {})
    if (seen.length === 0) return
    const open = new Set((await pages()).map((one) => one.page))
    for (const [browser, one] of seen) if (open.has(one.page)) this.seen.set(browser, one)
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

  /** The browsers whose Linux runs now, by name. */
  get open(): ReadonlyArray<string> {
    return [...this.seen.keys()].flatMap((one) => this.browsers[one]?.name ?? [])
  }
  /** What a person calls the browser that a terminal is in: "Safari on iPhone". */
  labelOf(address: string): string | undefined {
    const name = addressed.exec(address)?.[1]
    return Object.values(this.browsers).find((one) => one.name === name)?.label
  }
  /** An agent's person says something to it: what it opens next, it opens before them. */
  async wrote(agent: string): Promise<void> {
    // Their page says which browser it is. Where it was at last may be told later than what they wrote.
    const at = asking.getStore() ?? (await this.deps.pages())[0]?.browser
    if (at) this.wroteFrom.set(agent, at)
  }
  /** A name for good: the device's, and a number where there are two of a kind. */
  private async nameOf({ browser, label }: Offer): Promise<string> {
    const known = this.browsers[browser]
    if (known?.label === label) return known.name
    const device = label.split(" on ").at(-1)!.toLowerCase()
    const slug = device
      .replaceAll(/[^a-z\d]+/g, "-")
      .replaceAll(/^-|-$/g, "")
      .slice(0, 30)
    const taken = new Set(Object.values(this.browsers).map((one) => one.name))
    let name = known?.name ?? `browser-${slug || "other"}`
    for (let n = 2; !known && taken.has(name); n++) name = `browser-${slug || "other"}-${n}`
    const { [browser]: _, ...rest } = this.browsers
    this.browsers = Object.fromEntries(
      [...Object.entries(rest), [browser, { name, label }] as const].slice(-mostBrowsers),
    )
    await this.keep("cloud:shell-browsers", this.browsers)
    return name
  }
  private labelled(core: string, { address, created_ms }: Raw): string {
    return `${core}:${String(address)}:${String(created_ms)}`
  }
  private raw(browser: string, one: Raw): Raw {
    return {
      ...looks(one),
      address: `${this.browsers[browser]?.name}/${String(one.address)}`,
      name: null,
      state: "live",
      status: null,
      turn: 0,
      labels: {
        ...(this.labels[this.labelled(this.seen.get(browser)?.core ?? "", one)] ?? {
          "throne.kind": "terminal",
        }),
        ...browserShell,
      },
    }
  }
  /** How many are being opened. */
  private opening = 0
  terminals(): ReadonlyArray<Terminal> {
    return (
      [...this.seen]
        .flatMap(([browser, { core, terminals }]) =>
          terminals.map((one) => ({ browser, core, one })),
        )
        // The page tells of a new one before it is known whose it is, and a page shows an agent's own
        // beside it as it comes: so it comes once that is known.
        .filter(
          ({ core, one }) =>
            this.opening === 0 || this.labels[this.labelled(core, one)] !== undefined,
        )
        .map(({ browser, one }) => toTerminal(this.raw(browser, one)))
    )
  }

  /** What a page said. */
  async heard(offer: Offer, said: string): Promise<void> {
    const { page, browser } = offer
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
    const all = message.fleet.terminals as Raw[]
    const terminals = all
      .filter((one) => own.test(String(one?.address)) && one.state === "live")
      .slice(0, mostTerminals)
      .map(looks)
    const seen: Seen = { page, core: text(message.fleet.core, 64), terminals }
    // A program that writes its title again and again has nobody told of it.
    const before = this.seen.get(browser)
    if (JSON.stringify(seen) === JSON.stringify(before)) return
    const name = await this.nameOf(offer)
    // It has to know which terminals are its own.
    if (before?.page !== page) await this.deps.say(page, JSON.stringify({ called: name }))
    const which = (one: Seen | undefined) =>
      JSON.stringify([one?.page, one?.core, one?.terminals.map((of) => this.labelled("", of))])
    this.seen.set(browser, seen)
    // Which terminals there are is written down. How they look now is told, and nothing is written for
    // it: a machine that begins anew has them as they were, until the page says more.
    if (which(seen) !== which(before)) await this.keepSeen()
    this.deps.changed()
  }

  /** A page is gone, and what it was asked is not answered any more. */
  async left(page: string): Promise<void> {
    for (const [id, one] of this.waiting)
      if (one.page === page) {
        this.waiting.delete(id)
        one.fail(new PageLeft())
      }
    const [browser] = [...this.seen].find(([, one]) => one.page === page) ?? []
    if (browser === undefined) return
    this.seen.delete(browser)
    await this.keepSeen()
    this.deps.changed()
  }
  private keepSeen(): Promise<unknown> {
    return this.keep("cloud:shell-seen", Object.fromEntries(this.seen))
  }

  private async ask(page: string, method: string, params: Raw, ms: number): Promise<unknown> {
    const id = crypto.randomUUID()
    const answer = new Promise<unknown>((done, fail) => this.waiting.set(id, { page, done, fail }))
    answer.catch(() => undefined)
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      if (!(await this.deps.say(page, JSON.stringify({ id, method, params })))) {
        // It went without a word, as a page does whose computer was shut.
        await this.left(page)
        throw new PageLeft()
      }
      const late = new Promise<never>(
        (_, fail) => (timer = setTimeout(() => fail(new PageQuiet()), ms)),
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
    const [, name, terminal] = addressed.exec(String(params.terminal)) ?? []
    const [browser, { label }] = Object.entries(this.browsers).find(
      ([, one]) => one.name === name,
    ) ?? ["", { label: "" }]
    if (label === "") throw new ShellError("no such terminal", "not_found", 404)
    const seen = this.seen.get(browser)
    if (!seen)
      throw new ShellError(
        (await this.deps.pages()).length === 0
          ? closed
          : `That terminal is in Throne in ${label}, and Throne isn't open there now.`,
        "unavailable",
      )
    const wait =
      method === "terminal.wait"
        ? Number(params.timeout ?? 45) * 1000
        : method === "terminal.typed"
          ? Number(params.seconds) * 1000
          : 0
    const got = await this.ask(seen.page, method, { ...params, terminal }, answerMs + wait)
    if (method === "terminal.get") {
      const one = got as Raw
      if (one?.address !== terminal) throw new ShellError("no such terminal", "not_found", 404)
      return this.raw(browser, one)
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
  /**
   * The page that a new terminal goes to. A person's is where they press for it: their page says which
   * browser that is, also before it has offered its shell, and is waited for. An agent's is where its
   * person last wrote to it, so that they see it come; else where a Linux runs already, else any other.
   * One that is asleep, as in a phone that lies in a pocket, says nothing, and is passed over.
   */
  private async where(): Promise<Offer> {
    const { pages } = this.deps
    const agent = starter.getStore()
    const theirs = agent === undefined ? asking.getStore() : this.wroteFrom.get(agent)
    let open = await pages()
    // Loaded anew, a page is gone for a moment.
    const missing = () =>
      open.length === 0 || (theirs && !open.some((one) => one.browser === theirs))
    for (const until = Date.now() + soonMs; missing() && Date.now() < until;) {
      await new Promise((done) => setTimeout(done, 200))
      open = await pages()
    }
    if (open.length === 0) throw new ShellError(closed, "unavailable")
    const first = open.find((one) => one.browser === theirs) ?? open[0]!
    const runs = (one: Offer) => this.seen.get(one.browser)?.page === one.page
    const order = [...new Set([first, ...open.filter(runs), ...open])]
    const answers = new Map(
      order.map((one) => [
        one.page,
        this.ask(one.page, "shell.ready", {}, aliveMs).then(
          (got) => (got as { can?: unknown } | null)?.can !== false,
          // One that has nothing to say to that is awake all the same.
          (error: unknown) =>
            error instanceof PageQuiet || error instanceof PageLeft ? error : true,
        ),
      ]),
    )
    let left: PageLeft | undefined
    let unable: Offer | undefined
    for (const one of order) {
      const can = await answers.get(one.page)
      if (can instanceof PageLeft) left = can
      if (can instanceof ShellError) continue
      // Theirs is asked even if it can't: it says so, and why.
      if (can || (can === false && agent === undefined && one === first)) return one
      if (can === false) unable ??= one
    }
    // A reload can take the page during the probe, before terminal.run. Let starts ask the
    // replacement, just as it does when the page leaves during terminal.run.
    if (left) throw left
    // The old socket may still look open even though a new page joined during the probe.
    if ((await pages()).some((one) => !answers.has(one.page))) throw new PageLeft()
    if (unable) return unable
    throw new ShellError(
      `Throne is open in ${[...new Set(order.map((one) => one.label))].join(" and in ")}, but doesn't answer there: the device may be asleep. Ask them to open Throne there, or anywhere else.`,
      "unavailable",
    )
  }
  /** Said once, in the first terminal of a browser, where they have had one in another. */
  private greeting({ browser }: Offer): string | undefined {
    if (this.browsers[browser]) return undefined
    const others = [...new Set(Object.values(this.browsers).map((one) => one.label))]
    return others.length === 0
      ? undefined
      : `Files you made in ${others.slice(-2).join(" or ")} are not here: each browser has its own.`
  }
  private async starts(
    params: (at: Offer) => Raw,
  ): Promise<{ readonly at: Offer; readonly got: Raw }> {
    const ask = async () => {
      const at = await this.where()
      const ms = this.seen.has(at.browser) ? answerMs : startMs
      return { at, got: (await this.ask(at.page, "terminal.run", params(at), ms)) as Raw }
    }
    try {
      return await ask()
    } catch (error) {
      // It was loaded anew meanwhile, and what it was asked is asked of it again.
      if (!(error instanceof PageLeft)) throw error
      return ask()
    }
  }
  private async begin(
    params: Raw,
    labels: Readonly<Record<string, string>>,
  ): Promise<{ address: string }> {
    const { argv, cwd, env, stay } = params
    const { at, got } = await this.starts((at) => {
      const greeting = this.greeting(at)
      return {
        // A command's shell stays when it has ended, as throne has it on a machine (launch.ts); without
        // one it is a login shell alone.
        ...(stay === true || greeting !== undefined
          ? {
              argv: [
                "sh",
                "-lc",
                '[ -z "$2" ] || printf "%s\\n\\n" "$2"; eval "$1"; exec "${SHELL:-sh}" -l',
                "sh",
                stay === true ? (argv as string[])[2] : "",
                greeting ?? "",
              ],
            }
          : {}),
        ...(cwd === undefined ? {} : { cwd }),
        ...(env === undefined ? {} : { env }),
        // It is there again when the page is loaded again, and gone when its shell is left.
        keep: true,
        rm: true,
      }
    })
    if (!own.test(String(got?.address)))
      throw new ShellError("no terminal was opened", "spawn_failed")
    const created = (await this.ask(
      at.page,
      "terminal.get",
      { terminal: got.address },
      answerMs,
    )) as Raw
    const { core = "" } = this.seen.get(at.browser) ?? {}
    this.labels = Object.fromEntries(
      [
        ...Object.entries(this.labels),
        [this.labelled(core, { ...created, address: got.address }), labels] as const,
      ].slice(-mostKept),
    )
    await this.keep("cloud:shell-labels", this.labels)
    return { address: `${await this.nameOf(at)}/${String(got.address)}` }
  }

  /** The terminals that were opened under an agent end with it, as on any machine. */
  async ended(agent: string): Promise<void> {
    for (const one of this.terminals())
      if (one.labels["throne.parent"] === agent)
        await this.call("terminal.kill", { terminal: one.address }).catch(() => undefined)
  }
}
