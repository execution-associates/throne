// The agents of a cloud machine: throne's own actions for them (server/src/api.ts) over a core
// (core.ts) whose terminals are these agents, their turns (turns.ts), and the asks and dialogs with
// which they reach the person. Everything the page and /mcp show of them comes through here.
import type { CloudBots } from "../bots/bots.ts"
import type { StartAsked } from "../jobs/jobs.ts"
import type { Most, Refusal } from "../limits.ts"
import type { Db } from "@throne/chat-server/pg"
import { askOptionLabel, attention, browserLabel } from "@throne/protocol"
import { Schema } from "effect"
import {
  action,
  ActionError,
  actionTools,
  runAction,
  type ThroneAction,
} from "../../../server/src/actions.ts"
import { type AgentAskDeps, agentAskTools } from "../../../server/src/agent-asks-http.ts"
import {
  badQuestions,
  type Decided,
  DecisionError,
  type Questions,
} from "../../../server/src/decisions/model.ts"
import { asksModel, type Decision, NotNow } from "../../../server/src/decisions/rules.ts"
import { judge } from "./decisions.ts"
import { FleetWatch } from "./pages.ts"
import { isBusy } from "./line.ts"
import { Accounts, wayOn } from "./own.ts"
import { inOurWords } from "./named.ts"
import { closedStatus, effortFor } from "./model.ts"
import { askOnce, NoAnswer } from "./once.ts"
import { AgentDefaultsStore } from "../../../server/src/agent-defaults.ts"
import { AgentAsks } from "../../../server/src/agent-asks.ts"
import type { Seal } from "../../../server/src/agent-secrets.ts"
import { toolsFor } from "../../../server/src/api-server-settings.ts"
import { type ApiDeps, throneActions } from "../../../server/src/api.ts"
import { AskDelivery } from "../../../server/src/ask-delivery.ts"
import { AskViews } from "../../../server/src/ask-views.ts"
import { Bots } from "../../../server/src/bots.ts"
import type { Target } from "../../../server/src/gateway/events/model.ts"
import type { EventLog } from "../../../server/src/log/log.ts"
import { type Mask, maskText } from "../../../server/src/mask.ts"
import type { Tool } from "../../../server/src/mcp.ts"
import { ownerIdentity, pageOwnerAt } from "../../../server/src/page-owner.ts"
import type { PageOwner } from "../../../server/src/pages.ts"
import { ParkedAgents, Seen } from "../../../server/src/parked.ts"
import { PermissionAsks } from "../../../server/src/permission-asks.ts"
import { pageOf, titleOf } from "../../../server/src/push.ts"
import { Projects } from "../../../server/src/projects.ts"
import { ReplyInbox } from "../../../server/src/replies.ts"
import { QuestionsInput } from "../../../server/src/decisions/actions.ts"
import { type VoiceDeps, voiceActions } from "../../../server/src/voice.ts"
import { Core, refuses } from "./core.ts"
import { asAgent, isClient, type SecretsPart } from "../apps/secrets.ts"
import { appPrefix } from "../apps/tools.ts"
import { home } from "../files/store.ts"
import type { AgentHost } from "./host.ts"
import { runOn } from "./sdk.ts"
import { everyTime, type AgentTool, free, toolsOf } from "./tools.ts"
import { answeredAsk, Turns } from "./turns.ts"
import { mostDeep, speakAs, speaker, type Voice } from "./who.ts"
import type { Own, OwnAsked } from "../browser/own.ts"
import { askIn, declined, OwnAsks, withDeclines } from "../browser/own-asks.ts"
import type { Shell } from "../shell/shell.ts"

/** Of throne's actions for agents, terminals, bots and settings, those that need no machine. */
const there = new Set(
  `get_fleet list_agents create_agent list_projects list_repos list_harnesses list_omp_models
  get_agent_defaults set_agent_defaults get_agent whoami list_hosts list_machines
  get_settings update_settings answer_question answer_questions queue_message unqueue_message
  get_theme_schema notify
  send_agent read_agent wait_agent get_replies reply_message
  move_agent rename_agent archive_agent delete_agent
  list_archived resume_archived read_archived_transcript rename_archived forget_archived
  list_seen mark_seen list_pins pin_agent pin_bot reorder_pins
  list_terminals read_terminal read_transcript send_terminal read_sdk_stream interrupt_terminal
  answer_permission press_dialog_key list_mod_panes get_remote_control list_remote_controls
  get_appearance update_appearance list_themes report_scheme get_usage
  list_bots get_bot create_bot update_bot delete_bot start_bot stop_bot restart_bot connect_bot
  send_bot read_bot_chat answer_bot
  get_ui_state update_ui_state list_providers update_providers probe_provider_models
  refresh_provider_models set_model_available get_fallbacks set_fallbacks get_models list_profiles list_subagents
  get_naming report_modal`.split(/\s+/),
)
/** And of a shell, where the deployment has one for its person's browser. */
const shells = new Set(["start_terminal", "close_terminal", "send_terminal_keys"])
/** Its part of throne that others serve here (parts.ts): it is not this file's to refuse. */
const others =
  /gateway|_quiet_hours$|_push|^notify$|_access$|_people|bot_person|secret|^(get|update)_settings$/

/** On an agent whose browser is the person's own Chrome, since it opened a page there last. */
const ownLabel = "throne.browser.own"
/**
 * On an agent to which somebody else has said something since the person last let it act in their own
 * Chrome: the page then says so with what the person sends or answers (ui/src/now/OwnChromeLine.ts).
 */
const othersLabel = "throne.browser.others"

/** Below this many days a deleted agent's conversation is kept, as its old link still resumes it. */
const keptDays = 30

export interface AgentsDeps {
  readonly db: Db
  readonly log: EventLog
  readonly push: VoiceDeps["push"]
  readonly secrets: Pick<SecretsPart, "secrets" | "hidden">
  readonly sealer: Seal
  /** The shell in the person's browser, where the deployment has one. */
  readonly shell?: Shell
  readonly net: Pick<
    AgentHost,
    | "models"
    | "ask"
    | "left"
    | "page"
    | "run"
    | "tell"
    | "browserOpen"
    | "browserRead"
    | "browserPress"
    | "browserType"
    | "browserPicture"
  >
  /** Whether agents have a browser, and where a picture of a page is kept. */
  readonly browser: boolean
  /** The person's own Chrome, where the deployment has the extension for it (browser/own.ts). */
  readonly own?: Own
  /** Whether a page can be shared by a link, and what an answer to an ask does before its asker hears it. */
  readonly shares: boolean
  readonly answered: (ask: string) => Promise<void>
  readonly keepPicture: (bytes: Uint8Array) => Promise<string>
  /** What the connected apps give the agent at an address (apps/tools.ts); "" for any agent. */
  readonly apps: (address: string, bot?: string) => Promise<ReadonlyArray<Tool>>
  /** What agents may (limits.ts). */
  readonly most: Most
  /** Counts one that an agent or a job starts, or answers why it may not. */
  /** The origins that are this deployment's own. */
  readonly ours: ReadonlyArray<string>
  readonly mayTurn: () => Promise<Refusal | null>
  readonly mayDecide: () => Promise<Refusal | null>
  readonly mayAgent: () => Promise<Refusal | null>
  readonly crowded: () => void
  /** The bots (bots/bots.ts). */
  readonly bots: () => CloudBots
  /** Why nothing more can be kept now. */
  readonly full: () => string | undefined
  /** Included credit ran out, or an included call went through again. */
  readonly credit: (reason: string | null) => Promise<void>
  /** An ask was filed: the person's devices are told. */
  readonly filed: (ask: string, permission?: boolean) => void
  /** What a page that is closed, or an agent that is deleted, leaves of its pages goes. */
  readonly forgetPage: (page: string, id?: string, ownerRef?: string) => Promise<void>
  /** An agent is free: what waited for it can go. */
  readonly free: () => void
  /** Goes on with work that a restart cuts off: an alarm is set before it begins (jobs/jobs.ts). */
  readonly changing: <A>(work: () => Promise<A>) => Promise<A>
  readonly hold: (work: Promise<unknown>) => void
  /** Does what may make, change or answer an ask, which a job may start on. */
  readonly asking: <A>(work: () => Promise<A>) => Promise<A>
  /** An agent that stopped working, for the jobs that start on it. */
  readonly idle: (agent: {
    address: string
    repo: string
    title: string
    /** How many agents and jobs lead to it (who.ts). */
    depth: number
  }) => Promise<void>
  /** Every action the machine serves, which are its agents' tools. */
  readonly actions: () => ReadonlyArray<ThroneAction>
}

/** Its name here is a number for what is kept of it (core.ts): the person knows it by its title. */
class Archive extends ParkedAgents {
  override async park(...given: Parameters<ParkedAgents["park"]>) {
    const made = await super.park(...given)
    return made && ((await this.rename(made.id, given[0].title || "Agent")) ?? made)
  }
}

/** The person and their connected assistant alone may answer or choose whose key to use. */
const personal = new Set(
  `answer_permission press_dialog_key answer_question answer_questions
  answer_bot set_allowed_tools set_agent_effort update_settings get_settings queue_message unqueue_message
  get_theme_schema notify decide
  update_providers probe_provider_models refresh_provider_models set_model_available set_fallbacks`.split(
    /\s+/,
  ),
)
const mayAnswer = () => speaker().by === "person" || isClient()
const onlyThem = "Only the person or their connected assistant can do this."
/** An ask that ran out wakes its agent: soon after soon, and it would never sleep. */
const leastMinutes = 5
/** The actions that this file adds. */
const own = /_allowed_tools$|^decide$|^set_agent_effort$/
const allowedKey = "cloud_allowed_tools"
const askKey = "cloud_asks_first"

/** Parts of throne's own mod: with them an agent would ask as somebody else, or in a dialog's name. */
const notTheirs = new Set(["session", "dialog", "group", "session_url"])
/** The answers an agent offers: words alone. */
const options = {
  type: "array",
  maxItems: 9,
  description:
    "The likely answers, the one you would pick first. Each {id, label}: id is what get_ask returns as choice.",
  items: {
    type: "object",
    properties: { id: { type: "string" }, label: { type: "string" } },
    required: ["label"],
  },
}
/** An ask tool as an agent has it: it asks as itself, of nothing that passes for a permission. */
const asOwn = (tool: Tool, asking: AgentsDeps["asking"]): Tool => {
  const { properties } = tool.inputSchema as { properties: Record<string, unknown> }
  const own = (of: Record<string, unknown>) =>
    Object.fromEntries(Object.entries(of).filter(([name]) => !notTheirs.has(name)))
  return {
    ...tool,
    inputSchema: {
      ...tool.inputSchema,
      properties: { ...own(properties), ...("options" in properties ? { options } : {}) },
    },
    run: async (given) => {
      const args = own(given)
      // Pressed for an answer, one would open an address that carries out what the agent wrote in it.
      if (Array.isArray(args.options))
        args.options = args.options.map((one: unknown) => {
          if (typeof one !== "object" || one === null) return one
          const { url: _url, ...option } = one as Record<string, unknown>
          return option
        })
      if (/^\s*permission:/i.test(String(args.dedupe_key ?? "")))
        throw new Error("a dedupe_key that begins with permission: is throne's own")
      if (typeof args.expires_in_minutes === "number")
        args.expires_in_minutes = Math.max(leastMinutes, args.expires_in_minutes)
      return asking(() => tool.run(args))
    },
  }
}

/** How long one judgement may take, and when a busy model is asked again. */
const judgingMs = 45_000
/** And one that nothing may be spent on now. */
const spentAgainMs = 3_600_000
const busyAgainMs = 120_000

export class Agents {
  readonly asks: AgentAskDeps & { readonly asks: AgentAsks }
  readonly actions: ReadonlyArray<ThroneAction>
  private readonly defaults: AgentDefaultsStore
  private readonly turns: Turns
  private readonly ownAsks: OwnAsks
  private readonly delivery: AskDelivery
  private readonly prompts: PermissionAsks
  private readonly parked: ParkedAgents
  readonly bots: Bots

  static async open(deps: AgentsDeps): Promise<Agents> {
    const here = await deps.net.models()
    const accounts = new Accounts({
      db: deps.db,
      sealer: deps.sealer,
      ours: deps.ours,
      included: here.models,
      fetch: (request) => fetch(request),
      hold: deps.hold,
      changed: () => agents.moved(),
    })
    // Give old answers their original public model name before sessions take their new one.
    await inOurWords(deps.db)
    await accounts.begin()
    const core = new Core({
      db: deps.db,
      ...(deps.shell ? { shell: deps.shell } : {}),
      model: () => accounts.models[0]?.id ?? "",
      mayAgent: deps.mayAgent,
      toBot: (bot, text) => deps.bots().hear(bot, text),
      mayTurn: deps.mayTurn,
      changed: () => agents.moved(),
      idle: ({ address, title }, session) => {
        deps.hold(
          agents
            .depthOf(session)
            .then((depth) => deps.idle({ address, repo: "scratch", title, depth })),
        )
        deps.free()
      },
    })
    await core.load()
    const agents: Agents = new Agents(deps, core, here, accounts)
    return agents
  }

  private constructor(
    private readonly deps: AgentsDeps,
    private readonly core: Core,
    private readonly here: Awaited<ReturnType<AgentHost["models"]>>,
    private readonly accounts: Accounts,
  ) {
    const { db } = deps
    this.defaults = new AgentDefaultsStore(db)
    this.ownAsks = new OwnAsks(db)
    this.turns = core.turns = new Turns({
      db,
      answers: (line, clean) => this.ownAsks.lets(answeredAsk(line), clean),
      heard: (session) => this.othersSpoke(session),
      // All included calls pass here, even those that go on to a fallback or judge a rule.
      net: {
        left: (id) => deps.net.left(id),
        ask: async (call) => {
          const answer = await deps.net.ask(call)
          if (answer.ok) await deps.credit(null).catch(() => undefined)
          if (answer.status !== 402) return answer
          const refusal = (await answer.json()) as { error: string; exhausted?: boolean }
          if (refusal.exhausted) await deps.credit(refusal.error).catch(() => undefined)
          return Response.json(refusal, { status: 402 })
        },
      },
      accounts,
      agentOf: (session) => core.agentOf(session),
      status: (...args) => core.status(...args),
      shell: deps.shell !== undefined,
      browser: deps.browser ? "cloud" : undefined,
      own: deps.own !== undefined,
      shares: deps.shares,
      wrote: (session) => {
        const agent = core.agentOf(session)
        if (agent) void deps.shell?.wrote(agent).catch(() => undefined)
      },
      tools: (address) => this.toolsAt(address),
      asksFirst: () => this.asksFirst(),
      openAt: (session) => core.openAt(session),
      allowed: () => this.allowed(),
      masks: () => this.masks(),
      full: deps.full,
      about: async (session) => {
        const bot = await core.botOf(session)
        return bot === undefined ? undefined : deps.bots().about(bot)
      },
      atOnce: deps.most.agents_at_once,
      crowded: deps.crowded,
      under: (work) => deps.hold(deps.changing(work)),
      changed: () => this.moved(),
    })
    runOn(core)

    this.bots = new Bots(db, {
      connected: () => true,
      fleet: () => core.fleet(),
      run: core.run,
      kill: async (terminal) => void (await core.call("terminal.kill", { terminal })),
      read: async () => "",
      keys: async () => {},
      mod: async () => null,
      environment: () => undefined,
      resolveOnce: async () => {
        throw new Error("a bot in the cloud has the machine's secrets")
      },
    })
    const terminals = () => core.fleet().terminals
    const asks = new AgentAsks(db, {
      terminals,
      refused: async () => (mayAnswer() ? undefined : onlyThem),
      changed: (ask) => {
        deps.hold(this.prompts.settled(ask).catch(() => undefined))
        deps.hold(
          deps
            .answered(ask.id)
            .catch((error: unknown) => console.error("an answer is not done:", String(error)))
            .then(() => this.delivery.kick()),
        )
        this.moved()
        // An open page shows it at once.
        const frame = `event: ask\ndata: ${JSON.stringify({ ask })}\n\n`
        deps.hold(deps.net.tell("chat", frame).catch(() => undefined))
      },
    })
    this.asks = {
      asks,
      terminals,
      session: async (address) => core.sessionAt(address),
      filed: (id) => deps.filed(id),
      pushes: () => true,
      views: new AskViews(),
    }
    this.delivery = new AskDelivery({
      asks,
      terminals,
      session: async (address) => {
        const id = core.sessionAt(address)
        return id === undefined ? undefined : { id }
      },
      send: (terminal, text) =>
        speakAs(
          { by: /^\[throne inbox\] \S+ answered\b/.test(text) ? "answer" : "other", own: true },
          () => core.call("terminal.send", { terminal, text }),
        ),
    })
    this.prompts = new PermissionAsks({
      asks,
      terminals,
      call: core.call,
      filed: ({ id }) => deps.filed(id, true),
    })
    this.parked = new Archive(db)
    this.actions = this.actionsOver(asks)
  }

  // ---- throne's actions -----------------------------------------------------------------------

  private actionsOver(asks: AgentAsks): ReadonlyArray<ThroneAction> {
    const { core, deps } = this
    const { db } = deps
    const absent = async (): Promise<never> => {
      throw new ActionError(refuses, 409)
    }
    const replies = new ReplyInbox(db, async () => ({ code: 0, stdout: "" }), Date.now, deps.log)
    const own = this.accounts
    const harness = {
      id: "claude-sdk" as const,
      label: "Throne's own agent",
      // The person's own come and go while the machine is up.
      get effortLevels() {
        return [...new Set(own.models.flatMap((one) => one.efforts ?? []))]
      },
      get models() {
        return own.models.map((one) => one.id)
      },
      get modelEfforts() {
        return Object.fromEntries(own.models.map((one) => [one.id, one.efforts ?? []]))
      },
      get modelNames() {
        return Object.fromEntries(own.models.map((one) => [one.id, one.name ?? one.id]))
      },
      aliases: {},
      planMode: false,
      advisor: false,
      presets: [],
    }
    const api: ApiDeps = {
      here: { harness, refuses },
      log: deps.log,
      forgetPage: deps.forgetPage,
      fleet: () => core.fleet(),
      call: core.call,
      runProgram: core.run,
      sdkRunner: ["sdk-run"],
      bots: this.bots,
      parked: this.parked,
      seen: new Seen(db),
      store: db,
      asks,
      replies,
      provision: absent,
      projects: async () => [],
      terminals: { transcripts: core.transcripts },
      settings: {
        usage: { read: async () => [], readCodex: async () => undefined } as never,
        hostTop: { read: () => ({}) },
        projectList: new Projects(db, async () => []),
        access: undefined as never,
      },
    }
    const all = [
      ...throneActions(api),
      ...voiceActions({
        fleet: () => core.fleet(),
        call: core.call,
        replies,
        push: deps.push,
        chat: (request, rest) => deps.bots().serve(request, rest),
        actions: () => this.able(deps.actions()),
        hostname: "cloud",
      }),
    ].filter(({ name }) => there.has(name) || !others.test(name))
    const accounts = new Map(this.accounts.actions(all).map((one) => [one.name, one]))
    return [
      ...all.map((one) => (this.works(one.name) ? this.served(one) : { ...one, run: absent })),
      ...this.own(),
    ]
      .map((one) => accounts.get(one.name) ?? one)
      .map((one) =>
        personal.has(one.name)
          ? {
              ...one,
              run: async (args: never) => {
                if (!mayAnswer()) throw new ActionError(onlyThem, 403)
                return one.run(args)
              },
            }
          : one,
      )
  }

  /** Resolve an old selection before launch, including one from a job or another agent. */
  choice(model: string, asked: string, fallback = "") {
    const id = this.accounts.aliases.resolve(model.trim())
    const selected = id ? this.accounts.find(id) : this.accounts.models[0]
    if (id && !selected) throw new ActionError(`there is no model ${id} here`)
    const effort = effortFor(selected, asked.trim())
    if (effort === undefined) throw new ActionError("This model does not offer that effort.")
    return { model: id, effort, inherited: effortFor(selected, fallback) ?? "" }
  }

  /** A saved preference can outlive its account. Explicit requests still have to name a usable model. */
  private defaultModel(saved?: string) {
    const id = saved && this.accounts.aliases.resolve(saved)
    return id && this.accounts.find(id) ? id : this.accounts.models[0]?.id
  }

  private served(one: ThroneAction): ThroneAction {
    const run = one.run as (args: Record<string, unknown>) => unknown
    // Cloud agents ask through the Inbox, one question at a time. Permissions have a real
    // terminal dialog and use the shared answer_permission action.
    if (one.name === "answer_question" || one.name === "answer_questions")
      return {
        ...one,
        description:
          one.description +
          " On cloud machines use the exact Inbox question as expect. Each ask takes one answer.",
        run: async (args: never) => {
          const { agent, expect, choice, text, answers } = args as {
            agent: string
            expect: string
            choice?: number
            text?: string
            answers?: string[][]
          }
          const matches = (await this.asks.asks.openForInbox()).filter(
            (ask) =>
              ask.agent.address === agent && ask.agent.source === "tool" && ask.question === expect,
          )
          const ask = matches[0]
          if (!ask || matches.length !== 1)
            throw new ActionError("Use inbox to find the current ask and answer by ask_id.", 409)
          if (answers && (answers.length !== 1 || answers[0]?.length !== 1))
            throw new ActionError("Each cloud ask takes one answer.")
          if (!answers && (choice === undefined) === (text === undefined))
            throw new ActionError("Give a choice or text.")
          const word = answers?.[0]?.[0]
          const option =
            choice !== undefined
              ? ask.options[choice - 1]
              : ask.options.find((o) => o.label === word || askOptionLabel(o) === word)
          if (choice !== undefined && !option) throw new ActionError("No such option.")
          await this.deps.asking(() =>
            this.asks.asks.answer(ask.id, option ? { choice: option.id } : { other: word ?? text }),
          )
          return { ok: true }
        },
      }
    if (one.name === "queue_message" || one.name === "unqueue_message")
      return {
        ...one,
        description:
          one.name === "queue_message"
            ? "Queue text for a cloud agent's next step. Use queued.id with unqueue_message before the agent takes it."
            : one.description,
        run: async (args: never) => {
          const { address, text, id } = args as { address: string; text: string; id: string }
          const session = this.core.sessionAt(address)
          if (!session || this.terminals().find((t) => t.address === address)?.labels["throne.bot"])
            throw new ActionError("No such agent.", 404)
          if (one.name === "unqueue_message") {
            const gone = await this.deps.db.get<{ text: string }>(
              `DELETE FROM cloud_inputs WHERE session=? AND id=? AND "by"='program' RETURNING text`,
              session,
              id,
            )
            if (!gone) throw new ActionError("That message is not waiting.", 409)
            return { ok: true, text: gone.text }
          }
          if (!text.trim()) throw new ActionError("text is required")
          let queued: string | undefined
          await this.turns.say(session, text, undefined, (id) => {
            queued = String(id)
          })
          if (!queued) throw new ActionError("The agent did not take the message.", 409)
          return { ok: true, queued: { id: queued, text } }
        },
      }
    if (one.name === "set_agent_defaults")
      return {
        ...one,
        run: async (given: never) => {
          const args: { claudeModel?: string | null; claudeEffort?: string | null } = given
          if (args.claudeModel === undefined && args.claudeEffort === undefined) return run(args)
          const saved = await this.defaults.read()
          const model =
            args.claudeModel === undefined ? this.defaultModel(saved.claudeModel) : args.claudeModel
          const choice = this.choice(model ?? "", args.claudeEffort ?? "", saved.claudeEffort)
          return run({
            ...args,
            ...(args.claudeModel === undefined ? {} : { claudeModel: choice.model || null }),
            claudeEffort:
              (args.claudeEffort === undefined ? choice.inherited : choice.effort) || null,
          })
        },
      }
    if (one.name === "create_agent")
      return {
        ...one,
        description:
          "Start an agent of Throne's own in the cloud with a prompt, complete enough to act on alone. It works by itself with Throne's tools (docs, jobs, the log, asks), public web pages and code it runs; it has files and pages of its own in the cloud, the connected apps' tools, and no repositories or programs. It works without stopping for permission, unless the person wants to be asked first. Returns its address, which the other tools take. An agent that calls this is the new one's parent (parent names another, null none).",
        run: async (args: never) => {
          if (this.accounts.models.length === 0)
            throw new ActionError(
              `There is no model here for an agent to run on yet. ${wayOn}`,
              503,
            )
          const input: { model?: string; effort?: string } = args
          const saved = await this.defaults.read()
          const first = this.accounts.models[0]!.id
          const usual = this.defaultModel(saved.claudeModel) ?? first
          const choice = this.choice(input.model ?? usual, input.effort ?? "", saved.claudeEffort)
          const model = choice.model || first
          const effort =
            input.effort === undefined && model === usual ? choice.inherited : choice.effort
          return run({ ...input, model, effort })
        },
      }
    if (one.name === "forget_archived")
      return {
        ...one,
        run: async (args: never) => {
          const session = await this.parked.sessionOf(Number((args as { id: string }).id))
          const answer = await run(args)
          // There is no folder it stays in: forgotten is gone.
          if (session) await this.turns.forget(session.id)
          return answer
        },
      }
    if (one.name === "get_usage")
      // Of a computer there is none.
      return {
        ...one,
        run: async (args: never) => ({ ...((await run(args)) as object), host: undefined }),
      }
    return one
  }

  /** What a machine has other ways for: which tools are always fine. */
  private own(): ReadonlyArray<ThroneAction> {
    const { db } = this.deps
    return [
      action({
        name: "decide",
        description:
          "Ask this machine's decision model typed questions and get probabilities for the answers. Leave model unset.",
        method: "POST",
        path: "decide",
        strict: true,
        input: Schema.Struct({
          state: Schema.Unknown,
          questions: QuestionsInput,
          model: Schema.optionalKey(Schema.String),
        }),
        run: async ({ state, questions, model }) => {
          if (model !== undefined)
            throw new ActionError("The cloud machine chooses its own decision model.")
          const bad = badQuestions(questions as Questions, "systemone")
          if (bad) throw new ActionError(bad)
          return this.judge(state, questions as Questions)
        },
      }),
      action({
        name: "set_agent_effort",
        description:
          "Set how much this agent thinks from its next model call. Empty uses the model default.",
        method: "POST",
        path: "agents/effort",
        input: Schema.Struct({ agent: Schema.String, effort: Schema.String }),
        run: async ({ agent: address, effort: asked }) =>
          db.tx(async () => {
            const session = this.core.sessionAt(address)
            const row = session && (await this.turns.session(session))
            if (!row) throw new ActionError("no such agent", 404)
            const { effort } = this.choice(row.model, asked)
            await db.run("UPDATE cloud_sessions SET effort=? WHERE id=?", effort, row.id)
            await this.core.call("terminal.label", {
              terminal: address,
              labels: { "throne.effort": effort },
            })
            return { address, effort }
          }),
      }),
      action({
        name: "get_allowed_tools",
        description:
          "Whether the agents here ask the person before a tool changes or sends something (ask; off unless they turned it on), and the tools, by name, that are used without asking all the same.",
        method: "GET",
        path: "agents/allowed-tools",
        run: async () => ({
          ask: await this.asksFirst(),
          tools: [...(await this.allowed())],
          // What there is to choose from, for the page that shows it.
          asked: [...(await this.toolsAt("")).values()]
            .filter(
              (one) =>
                !one.reads && !free.has(one.name) && !one.everyTime && one.name !== "run_code",
            )
            .map(({ name, description }) => ({
              name,
              about: description.split(/(?<=\.)\s/)[0]!.slice(0, 200),
            })),
        }),
      }),
      action({
        name: "set_allowed_tools",
        description:
          "Set whether the agents here ask the person before a tool changes or sends something (ask), and which tools, by name, they then use without asking all the same (tools; the list replaces the last one; with was, the list as it was read, only what differs from it is changed). What is left out stays as it is.",
        method: "PUT",
        path: "agents/allowed-tools",
        input: Schema.Struct({
          tools: Schema.optionalKey(Schema.Array(Schema.String)),
          ask: Schema.optionalKey(Schema.Boolean),
          was: Schema.optionalKey(Schema.Array(Schema.String)),
        }),
        run: async (to) => {
          const { ask } = to
          const known = await this.toolsAt("")
          // An app may be replaced meanwhile, which takes its tools off the list.
          return db.tx(async () => {
            const before = await this.allowed()
            const { tools: given, was } = to
            const read = new Set(was)
            const tools =
              given === undefined
                ? [...before]
                : was === undefined
                  ? given
                  : // What the page turned on or off since it read them; the rest is as it is now.
                    [
                      ...[...before].filter((name) => given.includes(name) || !read.has(name)),
                      ...given.filter((name) => !before.has(name) && !read.has(name)),
                    ]
            // One that is kept may be an app's that is not there just now.
            const wrong = tools.find((name) => !known.has(name) && !before.has(name))
            if (wrong !== undefined) throw new ActionError(`agents have no tool ${wrong}`)
            const each = tools.find((name) => everyTime.has(name))
            if (each !== undefined)
              throw new ActionError(
                `${each} is asked about every time: an open page can send out what is in it`,
              )
            const keep = (key: string, value: unknown) =>
              db.run(
                "INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                key,
                JSON.stringify(value),
              )
            if (ask !== undefined) await keep(askKey, ask)
            await keep(allowedKey, [...new Set(tools)])
            return { tools, ask: await this.asksFirst() }
          })
        },
      }),
    ]
  }
  /** Off until the person turns it on: an agent that stops for each step is one they wait for. */
  private async asksFirst(): Promise<boolean> {
    const row = await this.deps.db.get<{ value: string }>(
      "SELECT value FROM kv WHERE key=?",
      askKey,
    )
    return row?.value === "true"
  }
  private async allowed(): Promise<ReadonlySet<string>> {
    const row = await this.deps.db.get<{ value: string }>(
      "SELECT value FROM kv WHERE key=?",
      allowedKey,
    )
    // One that was kept from before is no yes to these.
    return new Set(
      (row ? (JSON.parse(row.value) as string[]) : []).filter((one) => !everyTime.has(one)),
    )
  }

  // ---- an agent's tools -----------------------------------------------------------------------

  /**
   * Runs what a request asks for, as whoever it is of (who.ts). `person`: it is theirs, from
   * throne's own page. Whoever serves the machine has to know that; where it can tell a token's
   * request from a page's, it says so here, and everything that is only theirs follows from it.
   */
  said<A>(person: boolean, work: () => A, lets?: boolean): A {
    const said = person && lets !== undefined ? { lets } : {}
    return speakAs({ by: person ? "person" : "other", ...said }, work)
  }

  /** Starts one for a job's run. */
  async start(asked: StartAsked, run: string): Promise<{ address: string }> {
    const create = this.actions.find((one) => one.name === "create_agent")!
    const depth = (await this.runDepth(run)) + 1
    return speakAs({ depth }, () => runAction(create, asked)) as Promise<{
      address: string
    }>
  }
  /** A run begins: what an agent started is one deeper than it. */
  async began(run: string): Promise<void> {
    const { depth } = speaker()
    if (depth > 0)
      await this.deps.db.run(
        "INSERT INTO cloud_runs(run,depth) VALUES(?,?) ON CONFLICT(run) DO NOTHING",
        run,
        depth,
      )
  }
  /** How many agents and jobs lead to a run: by who started it, who made its job, and what it was started on. */
  async runDepth(run: string, seen = 0): Promise<number> {
    const { db } = this.deps
    const row = await db.get<{
      depth: number | null
      input: unknown
      parent_id: string | null
      forked_from: string | null
    }>(
      "SELECT max(coalesce(cloud_runs.depth,0),coalesce(cloud_jobs.depth,0)) AS depth, input, parent_id, forked_from FROM job_runs LEFT JOIN cloud_runs ON cloud_runs.run=job_runs.id LEFT JOIN cloud_jobs ON cloud_jobs.job=job_runs.job_id WHERE job_runs.id=?",
      run,
    )
    if (!row || seen > mostDeep) return seen
    const input = (typeof row.input === "object" ? row.input : null) as Record<
      string,
      unknown
    > | null
    const asked =
      typeof input?.ask_id === "string"
        ? await db.get<{ depth: number }>(
            "SELECT cloud_sessions.depth AS depth FROM agent_asks JOIN cloud_sessions ON cloud_sessions.id=agent_asks.session WHERE agent_asks.id=?",
            input.ask_id,
          )
        : undefined
    // One that a run started, and waits for or not, has that run's id before its own.
    const starter = run.includes(".") ? run.slice(0, run.lastIndexOf(".")) : null
    const from = [input?.run, row.parent_id, row.forked_from, starter].filter(
      (one): one is string => typeof one === "string",
    )
    const before = await Promise.all(from.map((one) => this.runDepth(one, seen + 1)))
    return Math.max(row.depth ?? 0, Number(input?.depth) || 0, asked?.depth ?? 0, ...before, 0)
  }
  async depthOf(session: string): Promise<number> {
    return (await this.turns.session(session))?.depth ?? 0
  }
  idle(address: string): boolean {
    const found = this.core.fleet().terminals.find((one) => one.address === address)
    return !found || attention(found) !== "working"
  }

  /** The browser as the agent at `address` has it: a tab beside it from its first page on. */
  private browserFor(address: string): NonNullable<Parameters<typeof toolsOf>[0]["browser"]> {
    const { net, keepPicture, own } = this.deps
    const agent = () => this.core.fleet().terminals.find((one) => one.address === address)
    const label = (labels: Record<string, string>) =>
      this.core.call("terminal.label", { terminal: address, labels })
    return {
      cloud: this.deps.browser,
      ...(own
        ? {
            own: {
              ask: async (asked: OwnAsked) => {
                const its = agent()
                const session = this.core.sessionAt(address)
                // Whoever writes to a bot or an agent would else have it act there as the person.
                const alone = !session || !(await this.turns.byPerson(session))
                return own.ask(address, its ? titleOf(its) : "An agent", { ...asked, alone })
              },
              is: () => agent()?.labels[ownLabel] !== undefined,
              set: async (on: boolean) => {
                if ((agent()?.labels[ownLabel] !== undefined) !== on)
                  await label({ [ownLabel]: on ? "1" : "" })
              },
            },
          }
        : {}),
      browserOpen: (...args) => net.browserOpen(...args),
      browserRead: (...args) => net.browserRead(...args),
      browserPress: (...args) => net.browserPress(...args),
      browserType: (...args) => net.browserType(...args),
      browserPicture: (...args) => net.browserPicture(...args),
      keeps: (picture) => keepPicture(Buffer.from(picture, "base64")),
      opened: async () => {
        const labels = agent()?.labels
        if (labels && labels[browserLabel] === undefined) await label({ [browserLabel]: "1" })
      },
    }
  }
  /** The person answers on throne's page: whether with the tick that lets the agent act in their Chrome. */
  async answering(request: Request, url: URL): Promise<void> {
    if (!this.deps.own || request.method !== "POST" || speaker().by !== "person") return
    const one = /\/(?:agent-asks|chat\/asks)\/([^/]+)\/answer$/.exec(url.pathname)?.[1]
    if (one === undefined && !url.pathname.endsWith("/api/agent-asks/answers")) return
    const given = (await request
      .clone()
      .json()
      .catch(() => ({}))) as Record<string, unknown>
    const all = one === undefined ? given.answers : [{ ...given, ask: decodeURIComponent(one) }]
    if (!Array.isArray(all)) return
    for (const { ask, choice } of all as Array<Record<string, unknown>>)
      if (typeof ask === "string")
        await this.ownAsks.answers(
          ask,
          typeof choice === "string" ? choice : undefined,
          speaker().lets,
        )
  }
  /** The page is told whether anybody else's words are among what an agent was told. */
  private async othersSpoke(session: string): Promise<void> {
    const address = this.core.agentOf(session)
    const at = address && this.core.fleet().terminals.find((one) => one.address === address)
    if (!at) return
    const others = (await this.turns.session(session))?.clean !== 1
    if ((at.labels[othersLabel] !== undefined) !== others)
      await this.core.call("terminal.label", {
        terminal: address,
        labels: { [othersLabel]: others ? "1" : "" },
      })
  }
  modelWaiting(id: string, queued: boolean, revision: number): void {
    this.turns.modelWaiting(id, queued, revision)
  }
  /** The person gave the browser back to an agent that waits for it. */
  async browserBack(address: string): Promise<void> {
    if (!this.core.fleet().terminals.some((one) => one.address === address)) return
    await speakAs({ by: "other", own: true, same: true }, () =>
      this.core.call("terminal.send", {
        terminal: address,
        text: "[throne browser] The person gave the browser back to you. Read the page with browser_read, and go on with what you were at. If there was nothing more to do there, end your turn with a word about what you see.",
      }),
    )
  }

  private readonly tools = new Map<string, ReadonlyMap<string, AgentTool>>()
  private throne: Pick<Parameters<typeof toolsOf>[0], "throne" | "gets"> | undefined
  /** Its tools: throne's, which stay, and the apps' as they are now. */
  private async toolsAt(address: string): Promise<ReadonlyMap<string, AgentTool>> {
    const { labels } = this.core.fleet().terminals.find((one) => one.address === address) ?? {}
    const bot = labels?.["throne.bot"]
    if (bot === undefined) return this.toolsFor(address)
    const chat = (await this.deps.bots().tools(bot)).map(
      (one) => [one.name, one.name === "ask" ? this.asksOwn(one) : one] as const,
    )
    // It asks in its chat, and there alone.
    const rest = [...(await this.toolsFor(address, bot))].filter(
      ([name]) => !/^(ask_user|get_ask|list_my_asks|withdraw_ask)$/.test(name),
    )
    return new Map([...rest, ...chat])
  }
  /** What a question's options mean is noted as it is asked (browser/own-asks.ts). */
  private asksOwn(tool: AgentTool): AgentTool {
    if (!this.deps.own) return tool
    return {
      ...tool,
      inputSchema: withDeclines(tool.inputSchema) as AgentTool["inputSchema"],
      run: async (given) => {
        const { input, no } = declined(given as Record<string, unknown>)
        const result = await tool.run(input)
        const id = askIn(result)
        if (id !== undefined) await this.ownAsks.asked(id, no)
        return result
      },
    }
  }
  private async toolsFor(address: string, bot?: string): Promise<ReadonlyMap<string, AgentTool>> {
    const apps = await this.deps.apps(address, bot).catch((error: unknown) => {
      console.log(`agents: the apps' tools were not read: ${String(error)}`)
      return []
    })
    const noted = (tools: ReadonlyMap<string, AgentTool>) => {
      const ask = tools.get("ask_user")
      return ask ? new Map([...tools, ["ask_user", this.asksOwn(ask)] as const]) : tools
    }
    let mine = this.tools.get(address)
    if (!mine) this.tools.set(address, (mine = noted(this.toolsWith(address, []))))
    return apps.length === 0 ? mine : new Map([...mine, ...this.toolsWith(address, apps)])
  }
  /** With `apps`, those alone; else all that throne has of its own. */
  private toolsWith(address: string, apps: ReadonlyArray<Tool>): ReadonlyMap<string, AgentTool> {
    if (!this.throne) {
      // What may be done without the person, and on whose key, is theirs alone to say.
      const actions = this.offered(this.deps.actions()).filter(({ name }) => !own.test(name))
      this.throne = {
        throne: this.deps.secrets.hidden(toolsFor("access", actionTools(actions))),
        gets: new Set(actions.filter((one) => one.method === "GET").map((one) => one.name)),
      }
    }
    const { hidden } = this.deps.secrets
    const alone = apps.length > 0
    const { shell } = this.deps
    // What it answers is looked through as every tool's is.
    const [typed] = shell
      ? hidden([
          {
            name: "send_terminal",
            description: "",
            inputSchema: {},
            run: ({ at, seconds, line }) =>
              shell.typed(String(at), Number(seconds), line as string | undefined),
          },
        ])
      : []
    const tools = toolsOf(
      {
        ...this.throne,
        ...(alone ? { throne: [] } : {}),
        asks: (at) =>
          hidden(agentAskTools(this.asks, () => this.asker(at))).map((tool) =>
            asOwn(tool, this.deps.asking),
          ),
        apps: hidden(apps),
        shell: this.deps.shell !== undefined,
        ...(shell ? { browserOf: (at: string) => shell.labelOf(at) } : {}),
        ...(typed ? { typed: (at, seconds, line) => typed.run({ at, seconds, line }) } : {}),
        net: this.deps.net,
        ...(this.deps.browser || this.deps.own ? { browser: this.browserFor(address) } : {}),
      },
      address,
    )
    return new Map(
      [...tools].flatMap(([name, one]) =>
        alone && !name.startsWith("app_")
          ? []
          : [
              [
                name,
                {
                  ...one,
                  run: async (input) => {
                    const session = this.core.sessionAt(address)
                    const depth = (session ? await this.depthOf(session) : 0) + 1
                    const bot = this.terminals().find((it) => it.address === address)?.labels[
                      "throne.bot"
                    ]
                    return speakAs({ depth }, () => asAgent(address, () => one.run(input), bot))
                  },
                } satisfies AgentTool,
              ] as const,
            ],
      ),
    )
  }
  /** What was allowed of an app's tools goes with the app. */
  async replaced(server: string): Promise<void> {
    const { db } = this.deps
    const prefix = appPrefix(server)
    await db.tx(async () => {
      const left = [...(await this.allowed())].filter((name) => !name.startsWith(prefix))
      await db.run("UPDATE kv SET value=? WHERE key=?", JSON.stringify(left), allowedKey)
      for (const { id, allowed } of await db.all<{ id: string; allowed: string }>(
        "SELECT id, allowed FROM cloud_sessions WHERE allowed<>'[]'",
      ))
        await db.run(
          "UPDATE cloud_sessions SET allowed=? WHERE id=?",
          JSON.stringify(
            (JSON.parse(allowed) as string[]).filter((name) => !name.startsWith(prefix)),
          ),
          id,
        )
    })
  }
  /** Whose a page is that the agent at an address opens, and from where its paths are. */
  ownerAt(address: string): PageOwner | undefined {
    const found = pageOwnerAt(this.core.fleet().terminals, address)
    return found && { ...found, machine: null, cwd: home }
  }
  /** The agent that takes an event, as it is now: another at the same address is not it. */
  async target(principal: string): Promise<Target | undefined> {
    if (principal.startsWith("bot:")) {
      const name = principal.slice(4)
      if (!(await this.bots.load()).includes(name)) return undefined
      return { kind: "bot", name, id: await this.deps.bots().idOf(name) }
    }
    const one = this.core
      .fleet()
      .terminals.find((at) => principal === `agent:${at.address}` && at.live)
    return (
      one && {
        kind: "agent",
        address: one.address,
        createdMs: one.createdMs,
        program: "throne",
        owner: ownerIdentity(one),
      }
    )
  }
  terminals() {
    return this.core.fleet().terminals
  }
  /** A line of throne's to a bot, and whose word it brings. */
  async say(address: string, line: string, voice: Voice): Promise<void> {
    const sdk = this.terminals().find((one) => one.address === address)?.labels["throne.sdk"]
    if (!sdk) throw new Error("the bot is not there")
    await this.core.say(sdk, line, voice)
  }
  /** All that a deleted bot said, and was told. */
  async forgetBot(bot: string): Promise<void> {
    const { db } = this.deps
    for (const one of this.terminals())
      if (one.labels["throne.bot"] === bot)
        await this.core.call("terminal.kill", { terminal: one.address })
    const all = await db.all<{ session: string }>("SELECT session FROM cloud_bots WHERE bot=?", bot)
    await db.run("DELETE FROM cloud_bots WHERE bot=?", bot)
    for (const { session } of all) await this.turns.forget(session)
  }
  /** Says a line to it as delivery does (heard.ts). */
  send(terminal: string, text: string, ifState?: string): Promise<unknown> {
    // What a page, an app or a webhook brings is nobody's word, also where the person's own press
    // on throne's page is what brought it.
    return speakAs({ by: "other", own: true }, () =>
      this.core.call("terminal.send", {
        terminal,
        text,
        ...(ifState === undefined ? {} : { if: ifState }),
      }),
    )
  }
  /** Whether one of throne's own for agents and terminals works here. */
  private works(name: string): boolean {
    return there.has(name) || (this.deps.shell !== undefined && shells.has(name))
  }
  /** The actions that can work here: another's route is there, and says why it doesn't. */
  able(actions: ReadonlyArray<ThroneAction>): ReadonlyArray<ThroneAction> {
    const refused = new Set(
      this.actions.map((one) => one.name).filter((name) => !this.works(name) && !own.test(name)),
    )
    return actions.filter(({ name }) => !refused.has(name))
  }
  /** What a list of tools has. */
  offered(actions: ReadonlyArray<ThroneAction>): ReadonlyArray<ThroneAction> {
    return this.able(actions).filter(({ name }) => !personal.has(name))
  }

  /** What an agent or a bot is called to others. */
  called(address: string): string {
    const one = this.terminals().find((at) => at.address === address)
    const bot = one?.labels["throne.bot"]
    return bot === undefined ? (one ? `${titleOf(one)} (${address})` : address) : `the bot ${bot}`
  }
  asker(address: string) {
    const terminal = this.core.fleet().terminals.find((one) => one.address === address)
    const session = this.core.sessionAt(address)
    return {
      address,
      title: terminal ? titleOf(terminal) : address,
      ...(session ? { session } : {}),
      ...(terminal ? { page: pageOf(terminal) } : {}),
    }
  }

  /** Why a rule can't ask these questions here; undefined when it can. */
  badDecision(decision: Decision): string | undefined {
    if (!asksModel(decision)) return undefined
    if (this.judges.length === 0)
      return "there is no model here that answers questions in words: add one in Settings › Models, or use rules on the item's fields"
    if (decision.model !== null)
      return `there is no decision model ${decision.model}: in the cloud Throne's own model judges, so name none`
    return badQuestions(decision.questions, "systemone")
  }
  /**
   * The models that judge: those that the deployment chose for it, and where it chose none the first of
   * the person's own. What stands in for each does so here too (own.ts, `plan`).
   */
  private get judges(): ReadonlyArray<string> {
    const { decides } = this.here
    if (decides.length > 0) return decides
    const own = this.accounts.models.find((one) => one.account !== undefined)
    return own ? [own.id] : []
  }
  /** What a rule asks of an item in words. */
  async judge(state: unknown, questions: Questions): Promise<Decided> {
    const { accounts } = this
    const choices = await Promise.all(
      this.judges.map(async (asked) => ({ asked, plan: await accounts.plan(asked) })),
    )
    if (choices.every(({ plan }) => plan.length === 0))
      throw new DecisionError("questions in words are not answered here")
    const no = await this.deps.mayDecide()
    if (no) throw new NotNow(no.why, no.until ?? Date.now() + 3_600_000)
    // Less than an item is held for one question (push/deliver.ts): then it is asked about again.
    const stop = AbortSignal.timeout(judgingMs)
    const masks = await this.masks()
    return judge(
      (body) =>
        askOnce(
          this.turns.ways,
          "aside",
          choices,
          { agent: "decisions", effort: "low" },
          maskText(JSON.stringify(body), masks),
          stop,
        ),
      state,
      questions,
    ).catch((error: unknown) => {
      if (stop.aborted || (error instanceof NoAnswer && isBusy(error.status)))
        throw new NotNow("the models are busy", Date.now() + busyAgainMs)
      if (error instanceof NoAnswer && error.status === 402)
        throw new NotNow(`${error.message} ${wayOn}`, Date.now() + spentAgainMs)
      if (error instanceof NoAnswer && error.status === closedStatus)
        throw new NotNow(error.message, Date.now() + spentAgainMs)
      throw error
    })
  }

  /** The keys of the person's own model accounts, for whatever must not show them. */
  keys(): ReadonlyArray<Mask> {
    return this.accounts.keys.map((value) => ({ name: "MODEL_KEY", value }))
  }
  /** Every value that no model may see. It throws when one can't be read. */
  private async masks(): Promise<ReadonlyArray<Mask>> {
    const { secrets } = this.deps.secrets
    const names = (await secrets.entries()).map((one) => one.name)
    const { values, missing } = await secrets.values(names, false, "throne", false)
    const [unread] = Object.keys(missing)
    if (unread !== undefined) throw new Error(`the secret ${unread} could not be read`)
    return [
      ...Object.entries(values).map(([name, value]) => ({ name, value })),
      ...(await secrets.extraMasks()),
      ...this.keys(),
    ]
  }

  // ---- time, and the open pages ---------------------------------------------------------------

  /** As the machine starts. */
  async begin(): Promise<void> {
    await this.sweep()
    await this.turns.begin()
    // One that was to run, and was cut off before it did.
    await this.bots.tick()
    await this.prompts.pass()
    this.delivery.kick()
  }
  /** The alarm. */
  async tick(): Promise<void> {
    await this.asks.asks.sweep()
    await this.prompts.pass()
    await this.delivery.pass()
    await this.turns.goOn()
  }
  /** When the next ask is settled by time alone: it runs out, or its dismissal can't be undone any more. */
  async at(): Promise<number | null> {
    const row = await this.deps.db.get<{ at: number | null }>(
      "SELECT min(at) AS at FROM (SELECT min(deadline_ms) AS at FROM agent_asks WHERE state='open' UNION ALL SELECT min(tell_ms) AS at FROM agent_asks WHERE state='dropped')",
    )
    return row?.at ?? null
  }

  /** Conversations of agents that nothing leads to any more. */
  private async sweep(): Promise<void> {
    const { db } = this.deps
    await db.run(
      "DELETE FROM parked WHERE deleted_ms IS NOT NULL AND deleted_ms < ?",
      Date.now() - keptDays * 86_400_000,
    )
    const left = await db.all<{ id: string }>(
      "SELECT id FROM cloud_sessions WHERE id NOT IN (SELECT session FROM cloud_agents) AND id NOT IN (SELECT session FROM parked WHERE session IS NOT NULL) AND id NOT IN (SELECT session FROM cloud_bots)",
    )
    for (const { id } of left) await this.turns.forget(id)
  }

  /** Whether a dialog was up when the asks were last held against the fleet. */
  private prompted = true
  private async prompt(): Promise<void> {
    const up = this.core.fleet().terminals.some((one) => one.status?.state === "blocked")
    if (up || this.prompted) await this.deps.asking(() => this.prompts.pass())
    this.prompted = up
  }

  private news = Date.now()
  private readonly watch = new FleetWatch()
  private telling: ReturnType<typeof setTimeout> | undefined
  /** The fleet as the page's stream has it. Whoever asks is a page that opened, and hears what follows. */
  fleet(): string {
    this.watch.opened()
    return this.frame()
  }
  private frame(): string {
    return `data: ${JSON.stringify({ ...this.core.fleet(), news: this.news })}\n\n`
  }
  /** Something a page may show has changed. */
  moved(): void {
    this.news = Math.max(Date.now(), this.news + 1)
    this.delivery?.fleetChanged(this.core.fleet().terminals)
    this.telling ??= setTimeout(() => {
      this.telling = undefined
      this.deps.hold(
        (async () => {
          await this.prompt()
          await this.watch.tell(() => this.deps.net.tell("fleet", this.frame()))
        })().catch((error: unknown) => console.error("the pages were not told:", String(error))),
      )
    }, 50)
  }
}
