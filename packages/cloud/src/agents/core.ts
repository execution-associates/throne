// The cloud's small herdr-core. Throne's actions ask their machine two things: which terminals there
// are, and to do something with one. Here each agent is a terminal, live until it is archived, whose
// labels are those of throne's own SDK agents (server/src/sdk), and its conversation is a file of the
// name that they give it. The terminals of the shell in the person's browser are another machine's
// beside them (shell/shell.ts). All else that herdr-core does needs a machine, and is refused in one
// sentence.
import type { Db } from "@throne/chat-server/pg"
import {
  type Fleet,
  maskedLabel,
  type Terminal,
  trustedLabel,
  unmaskedLabel,
} from "@throne/protocol"
import { permissionDialog } from "../../../server/src/dialogs.ts"
import { toTerminal } from "../../../server/src/fleet.ts"
import type { SdkSpec, SdkState } from "../../../server/src/sdk/runner.ts"
import type { Session } from "../../../server/src/transcript.ts"
import { Transcripts } from "../../../server/src/transcript.ts"
import { home } from "../files/store.ts"
import { inBrowser, type Shell } from "../shell/shell.ts"
import type { SdkAgents } from "./sdk.ts"
import { mostDeep, speaker, type Voice } from "./who.ts"
import type { Dialog, Status, Turns } from "./turns.ts"

export const refuses =
  "This throne is in the cloud, where there is no machine: no terminals, folders, repositories, bots or programs such as Claude Code. Run Throne on a machine of your own for that."

/** An error as herdr-core gives one: throne looks at its kind. */
class CoreError extends Error {
  constructor(
    message: string,
    readonly kind: "not_found" | "blocked" | "unsupported",
    readonly status: number,
  ) {
    super(message)
  }
}
const gone = () => new CoreError("no such terminal", "not_found", 404)

interface Agent {
  readonly address: string
  readonly sdk: string
  readonly session: string
  readonly title: string
  labels: Record<string, string>
  status: Status
  statusMs: number
  turn: number
  readonly createdMs: number
}
type Row = {
  address: string
  sdk: string
  session: string
  title: string
  labels: string
  status: string
  status_ms: number
  turn: number
  created_ms: number
}

/** A dialog as Claude Code draws one, which throne reads off the screen and answers with its keys. */
const drawn = ({ title, body, question, once }: Dialog, tool: string): string =>
  [
    "─".repeat(40),
    ` ${title}`,
    "",
    // Marked as quoted: no line of what a tool is given can pass for the dialog's own.
    ...body.split("\n").map((line) => ` │ ${line}`),
    "",
    ` ${question}`,
    " ❯ 1. Yes",
    ...(once ? [] : [`   2. Yes, and don't ask again for ${tool} in this conversation`]),
    "   3. No",
  ].join("\n")

const titleFrom = (prompt: string): string => {
  const line = prompt.trim().split("\n")[0]!.replace(/\s+/g, " ")
  return line.length > 60 ? `${line.slice(0, 59)}…` : line
}

/** Reads a session where the terminal it is in is one of this core's. */
class CloudTranscripts extends Transcripts {
  constructor(private readonly core: Core) {
    super(
      (method, params) => core.call(method, params),
      () => "/",
    )
  }
  override async session(address: string): Promise<Session | undefined> {
    const id = this.core.sessionAt(address)
    return id === undefined ? undefined : { id, path: `/${id}.jsonl`, machine: null }
  }
  override async askSession(address: string) {
    return this.session(address)
  }
}

export interface CoreDeps {
  /** Counts an agent that an agent or a job starts, or answers why it may not (limits.ts). */
  readonly mayAgent: () => Promise<{ readonly why: string } | null>
  readonly db: Db
  /** Says something to a bot by its one door, as whoever speaks now (bots/bots.ts). */
  readonly toBot: (bot: string, text: string) => Promise<void>
  /** Counts what reaches a bot otherwise: its pages' events (limits.ts, `bot_turns`). */
  readonly mayTurn: () => Promise<{ readonly why: string } | null>
  /** The shell in the person's browser, where the deployment has one. */
  readonly shell?: Shell
  /** The model a new agent has when none is named. */
  readonly model: () => string
  readonly changed: () => void
  /** Its turn is over, or it was archived. */
  readonly idle: (agent: Terminal, session: string) => void
}

export class Core implements SdkAgents {
  private readonly agents = new Map<string, Agent>()
  private readonly waiting = new Set<() => void>()
  private readonly specs = new Map<string, SdkSpec>()
  readonly transcripts = new CloudTranscripts(this)
  turns!: Turns

  constructor(private readonly deps: CoreDeps) {}

  async load(): Promise<void> {
    const rows = await this.deps.db.all<Row>("SELECT * FROM cloud_agents ORDER BY created_ms")
    for (const row of rows)
      this.agents.set(row.address, {
        address: row.address,
        sdk: row.sdk,
        session: row.session,
        title: row.title,
        labels: JSON.parse(row.labels) as Record<string, string>,
        status: JSON.parse(row.status) as Status,
        statusMs: row.status_ms,
        turn: row.turn,
        createdMs: row.created_ms,
      })
  }

  // ---- the fleet ------------------------------------------------------------------------------

  fleet(): Fleet {
    return {
      core: "cloud",
      connected: true,
      terminals: [
        ...[...this.agents.values()].map((one) => this.terminal(one)),
        ...(this.deps.shell?.terminals() ?? []),
      ],
    }
  }
  /** By throne's own rule, from what herdr-core would say of it. */
  private terminal(agent: Agent): Terminal {
    const { status } = agent
    const kind = status.dialog ? "permission" : null
    const dialog = status.dialog && permissionDialog(this.screen(agent))
    return toTerminal(
      this.raw(agent),
      undefined,
      undefined,
      kind && dialog ? { msg: status.msg, since: agent.statusMs, dialog } : undefined,
    )
  }
  private raw({ address, sdk, session, title, labels, status, statusMs, turn, createdMs }: Agent) {
    const cwd = labels["throne.bot"] ? (labels[trustedLabel] ?? home) : home
    return {
      address,
      // What its pane and its pages are kept under, whichever terminal it is in.
      name: sdk,
      title,
      cwd,
      labels,
      state: "live",
      status: {
        state: status.state,
        kind: status.dialog ? "permission" : null,
        msg:
          status.state === "working" ? (this.turns.modelNotice(session) ?? status.msg) : status.msg,
      },
      status_ms: statusMs,
      turn,
      created_ms: createdMs,
      cols: 100,
      rows: 40,
      foreground: { name: "throne", cwd },
    }
  }
  agentOf(session: string): string | undefined {
    return [...this.agents.values()].find((one) => one.session === session)?.address
  }
  sessionAt(address: string): string | undefined {
    return this.agents.get(address)?.session
  }

  /** How a conversation's agent stands, said by its turns. */
  async status(session: string, status: Status, ended = false): Promise<void> {
    const agent = [...this.agents.values()].find((one) => one.session === session)
    if (!agent) return
    if (!ended && JSON.stringify(agent.status) === JSON.stringify(status)) return
    // When the word changed, as herdr-core counts it; another question is another time.
    if (agent.status.state !== status.state || status.dialog) agent.statusMs = Date.now()
    agent.status = status
    if (ended) agent.turn++
    await this.keep(agent)
    this.moved()
    if (ended) this.deps.idle(this.terminal(agent), session)
  }
  /** What a conversation is stopped at a question about; kept, so a restart knows it too. */
  openAt(session: string): string | undefined {
    const agent = [...this.agents.values()].find((one) => one.session === session)
    return agent?.status.dialog ? (agent.status.msg ?? undefined) : undefined
  }
  private moved(): void {
    for (const one of this.waiting) one()
    this.deps.changed()
  }
  private keep(agent: Agent): Promise<unknown> {
    const { address, sdk, session, title, labels, status, statusMs, turn, createdMs } = agent
    return this.deps.db.run(
      `INSERT INTO cloud_agents(address,sdk,session,title,labels,status,status_ms,turn,created_ms) VALUES(?,?,?,?,?,?,?,?,?)
       ON CONFLICT(address) DO UPDATE SET labels=excluded.labels, status=excluded.status, status_ms=excluded.status_ms, turn=excluded.turn`,
      address,
      sdk,
      session,
      title,
      JSON.stringify(labels),
      JSON.stringify(status),
      statusMs,
      turn,
      createdMs,
    )
  }

  // ---- what herdr-core is asked ---------------------------------------------------------------

  readonly call = async <T>(method: string, params: Record<string, unknown>): Promise<T> =>
    (await this.answer(method, params)) as T

  private async answer(method: string, params: Record<string, unknown>): Promise<unknown> {
    const { shell } = this.deps
    if (method === "machine.list")
      return { machines: (shell?.open ?? []).map((name) => ({ name, state: "connected" })) }
    if (method === "file.read")
      return this.turns.lines(
        /([\w-]+)\.jsonl$/.exec(String(params.path))?.[1] ?? "",
        Number(params.offset ?? 1),
        Number(params.limit ?? 200),
      )
    if (!method.startsWith("terminal.")) throw new CoreError(refuses, "unsupported", 409)
    if (shell && inBrowser(String(params.terminal))) return shell.call(method, params)
    const agent = this.agents.get(String(params.terminal))
    if (!agent) throw gone()
    switch (method) {
      case "terminal.get":
        return this.raw(agent)
      case "terminal.read":
        return { text: await this.shown(agent, Number(params.lines ?? 0)), complete: true }
      case "terminal.send":
        if (agent.status.dialog && params.force !== true)
          throw new CoreError("it is waiting on a dialog; answer that first", "blocked", 409)
        if (params.if !== undefined && params.if !== agent.status.state)
          throw new CoreError("it is at something else now", "blocked", 409)
        await this.say(agent.sdk, String(params.text))
        return { status: "working", started: true }
      case "terminal.keys":
        for (const key of params.keys as string[]) await this.press(agent, key)
        return {}
      case "terminal.interrupt":
        await this.turns.interrupt(agent.session)
        return { outcome: "stopped" }
      case "terminal.label": {
        const labels = { ...agent.labels, ...(params.labels as Record<string, string>) }
        // An empty one is none.
        agent.labels = Object.fromEntries(
          Object.entries(labels).filter(([, value]) => value !== ""),
        )
        await this.keep(agent)
        this.moved()
        return {}
      }
      case "terminal.wait":
        return this.wait(agent, Number(params.timeout ?? 45))
      case "terminal.kill":
        // It ends whatever becomes of its turn.
        if (agent.status.state === "working" || agent.status.state === "blocked")
          await this.turns
            .interrupt(agent.session)
            .catch((error: unknown) => console.error("a turn was left as it is:", String(error)))
        this.agents.delete(agent.address)
        await this.deps.db.run("DELETE FROM cloud_agents WHERE address=?", agent.address)
        this.moved()
        await this.deps.shell?.ended(agent.address)
        return {}
      default:
        throw new CoreError(refuses, "unsupported", 409)
    }
  }

  /** Yes to the dialog on screen (1), yes from now on (2), or no. Any other key does nothing. */
  private async press({ status, session }: Agent, key: string): Promise<void> {
    if (!status.dialog) return
    if (key === "1" || (key === "2" && !status.dialog.once))
      await this.turns.decide(session, true, key === "2")
    else if (key === "3" || key === "esc") await this.turns.decide(session, false)
  }

  private async wait({ address }: Agent, seconds: number) {
    const state = () => this.agents.get(address)?.status.state
    const until = Date.now() + seconds * 1000
    while (state() === "working" && Date.now() < until)
      await new Promise<void>((done) => {
        const over = () => {
          clearTimeout(timer)
          this.waiting.delete(over)
          done()
        }
        const timer = setTimeout(over, until - Date.now())
        this.waiting.add(over)
      })
    const now = state()
    return {
      status: now ?? null,
      reason: now === undefined ? "exited" : now === "working" ? "timeout" : now,
    }
  }

  private screen({ status, labels }: Agent): string {
    const tool = /^approve ([\w.-]+)/.exec(status.msg)?.[1] ?? "it"
    return status.dialog ? drawn(status.dialog, tool) : (labels["throne.title"] ?? "")
  }
  /** What its terminal would show: the end of its conversation in plain words, and what it asks. */
  private async shown(agent: Agent, history: number): Promise<string> {
    if (agent.status.dialog) return this.screen(agent)
    const { lines } = await this.turns.lines(agent.session, 1, 1)
    const { text } = await this.turns.lines(agent.session, Math.max(1, lines - 40), 41)
    const said = text
      .split("\n")
      .filter(Boolean)
      .flatMap((line) => {
        try {
          return plain(JSON.parse(line))
        } catch {
          // Not one that says anything.
          return []
        }
      })
    return said
      .join("\n")
      .split("\n")
      .slice(-(40 + history))
      .join("\n")
  }

  // ---- a program in a new terminal --------------------------------------------------------------

  /** Throne starts a shell in the browser, and two kinds of its own here: an SDK agent's runner, and one that goes on with a conversation. */
  readonly run = async (params: Record<string, unknown>): Promise<{ address: string }> => {
    const argv = params.argv as string[]
    const labels = { ...(params.labels as Record<string, string>) }
    if (labels["throne.kind"] === "terminal" && this.deps.shell)
      return this.deps.shell.run(params, labels)
    const resumed = argv.indexOf("--resume")
    const fresh = argv[0] === "sdk-run"
    if (labels["throne.kind"] === "bot" && labels["throne.bot"])
      return this.runBot(labels["throne.bot"], argv, labels)
    if (labels["throne.harness"] !== "claude-sdk" || (!fresh && resumed < 0))
      throw new CoreError(refuses, "unsupported", 409)
    if (speaker().depth > mostDeep)
      throw new CoreError(
        `agents and jobs have started each other ${mostDeep} deep, and no further: the person starts the next one`,
        "unsupported",
        409,
      )
    // The person's own are no number: what starts itself is counted.
    if (fresh && speaker().depth > 0) {
      const no = await this.deps.mayAgent()
      if (no) throw new CoreError(no.why, "unsupported", 429)
    }
    // What it sends its model is masked here (turns.ts), as at throne's own gateway.
    delete labels[unmaskedLabel]
    labels[maskedLabel] = "1"
    const sdk = labels["throne.sdk"]!
    let session: string
    let first: string
    if (fresh) {
      const spec = this.specs.get(argv[1]!)
      if (!spec) throw new CoreError("it was not prepared", "unsupported", 409)
      this.specs.delete(argv[1]!)
      session = crypto.randomUUID()
      first = spec.prompt
      labels["throne.model"] = spec.model ?? this.deps.model()
      if (spec.effort) labels["throne.effort"] = spec.effort
      await this.turns.make(session, labels["throne.model"], spec.effort ?? "")
    } else {
      session = argv[resumed + 1]!
      first = argv[resumed + 2] ?? ""
      const row = await this.turns.session(session)
      if (!row) throw new CoreError("that conversation is not kept any more", "not_found", 409)
      labels["throne.model"] = row.model
      if (row.effort) labels["throne.effort"] = row.effort
      else delete labels["throne.effort"]
      if (this.agentOf(session)) throw new CoreError("it is running already", "unsupported", 409)
    }
    const agent: Agent = {
      address: `t${await this.number()}`,
      sdk,
      session,
      title: titleFrom(first) || "New agent",
      labels,
      status: { state: first.trim() === "" ? "idle" : "working", msg: "" },
      statusMs: Date.now(),
      turn: 0,
      createdMs: Date.now(),
    }
    this.agents.set(agent.address, agent)
    await this.keep(agent)
    await this.turns.told(session)
    this.moved()
    if (first.trim() !== "") await this.turns.say(session, first)
    return { address: agent.address }
  }
  /** A bot starts (server/src/bots.ts): it goes on with its own conversation, however long ago that was. */
  private async runBot(bot: string, argv: string[], labels: Record<string, string>) {
    const { db } = this.deps
    const at = argv.indexOf("--model")
    const model = at < 0 ? this.deps.model() : argv[at + 1]!
    const thinking = argv.indexOf("--effort")
    const effort = thinking < 0 ? "" : argv[thinking + 1]!
    const had = await db.get<{ session: string }>("SELECT session FROM cloud_bots WHERE bot=?", bot)
    let session = had?.session
    if (session === undefined || !(await this.turns.session(session))) {
      session = crypto.randomUUID()
      await this.turns.make(session, model, effort)
      await db.run(
        "INSERT INTO cloud_bots(bot,session) VALUES(?,?) ON CONFLICT(bot) DO UPDATE SET session=excluded.session",
        bot,
        session,
      )
    } else
      await db.run("UPDATE cloud_sessions SET model=?,effort=? WHERE id=?", model, effort, session)
    return this.up(session, bot, {
      ...labels,
      "throne.harness": "claude-sdk",
      "throne.model": model,
      ...(effort ? { "throne.effort": effort } : {}),
    })
  }
  /** Puts a conversation at an address, with nothing said yet. */
  private async up(session: string, title: string, labels: Record<string, string>) {
    const agent: Agent = {
      address: `t${await this.number()}`,
      sdk: crypto.randomUUID().replaceAll("-", "").slice(0, 16),
      session,
      title,
      labels: { ...labels, [maskedLabel]: "1" },
      status: { state: "idle", msg: "" },
      statusMs: Date.now(),
      turn: 0,
      createdMs: Date.now(),
    }
    agent.labels["throne.sdk"] = agent.sdk
    delete agent.labels[unmaskedLabel]
    this.agents.set(agent.address, agent)
    await this.keep(agent)
    await this.turns.told(session)
    this.moved()
    return { address: agent.address }
  }
  /** Which bot a conversation is of. */
  async botOf(session: string): Promise<string | undefined> {
    const mine = await this.deps.db.get<{ bot: string }>(
      "SELECT bot FROM cloud_bots WHERE session=?",
      session,
    )
    return mine?.bot
  }
  /** Never given twice: an old link never means another agent. */
  private async number(): Promise<number> {
    const row = await this.deps.db.get<{ n: number }>(
      "INSERT INTO sequences(name,n) VALUES('cloud_agent',1) ON CONFLICT(name) DO UPDATE SET n=n+1 RETURNING n",
    )
    return row!.n
  }

  // ---- what throne asks of an SDK agent (sdk.ts) --------------------------------------------------

  private bySdk(id: string): Agent {
    const found = [...this.agents.values()].find((one) => one.sdk === id)
    if (!found) throw gone()
    return found
  }
  prepare(id: string, spec: SdkSpec): void {
    this.specs.set(id, spec)
  }
  spec(id: string): SdkSpec {
    this.bySdk(id)
    return { cwd: home, prompt: "" }
  }
  state(id: string): SdkState {
    const { session, status } = this.bySdk(id)
    return {
      sessionId: session,
      busy: status.state === "working",
      apiKeySource: null,
      error: status.state === "error" ? status.msg : null,
      pid: 0,
    }
  }
  async say(id: string, text: string, voice?: Voice): Promise<void> {
    const agent = this.bySdk(id)
    const bot = agent.labels["throne.bot"]
    if (bot !== undefined && voice === undefined) {
      const { by, own } = speaker()
      // Only what the person types on its page is said to a bot as it is.
      if (own === undefined && by !== "person") return this.deps.toBot(bot, text)
      if (own && by === "other") {
        const no = await this.deps.mayTurn()
        if (no) throw new CoreError(no.why, "blocked", 409)
        voice = "service"
      } else if (own) voice = "answer"
    }
    // Said while it asks something: it reads it once that is answered.
    if (!agent.status.dialog) await this.status(agent.session, { state: "working", msg: "" })
    await this.turns.say(agent.session, text, voice)
  }
  interrupt(id: string): Promise<void> {
    return this.turns.interrupt(this.bySdk(id).session)
  }
  events(id: string, after: number) {
    return this.turns.events(this.bySdk(id).session, after)
  }
}

/** A line of a conversation as a terminal shows it. */
function plain(record: {
  type: string
  content?: string
  message?: { content: unknown }
}): string[] {
  if (record.type === "system") return [String(record.content).replace(/<[^>]+>/g, "")]
  const content = record.message?.content
  if (typeof content === "string") return [`› ${content}`]
  return (content as Array<Record<string, unknown>>).flatMap((one) =>
    one.type === "text"
      ? [String(one.text)]
      : one.type === "tool_use"
        ? [`⏺ ${one.name}`]
        : one.type === "tool_result"
          ? [`  ⎿ ${String(one.content).split("\n")[0]!.slice(0, 200)}`]
          : [],
  )
}
