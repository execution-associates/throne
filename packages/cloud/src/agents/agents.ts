// The agents of a cloud machine: throne's own actions for them (server/src/api.ts) over a core
// (core.ts) whose terminals are these agents, their turns (turns.ts), and the asks and dialogs with
// which they reach the person. Everything the page and /mcp show of them comes through here.
import type { Db } from "@throne/chat-server/pg"
import { attention } from "@throne/protocol"
import { Schema } from "effect"
import {
  action,
  ActionError,
  actionTools,
  runAction,
  type ThroneAction,
} from "../../../server/src/actions.ts"
import { type AgentAskDeps, agentAskTools } from "../../../server/src/agent-asks-http.ts"
import { AgentAsks } from "../../../server/src/agent-asks.ts"
import type { AgentSecrets, Seal } from "../../../server/src/agent-secrets.ts"
import { toolsFor } from "../../../server/src/api-server-settings.ts"
import { type ApiDeps, throneActions } from "../../../server/src/api.ts"
import { AskDelivery } from "../../../server/src/ask-delivery.ts"
import { AskViews } from "../../../server/src/ask-views.ts"
import { Bots } from "../../../server/src/bots.ts"
import type { Gateway } from "../../../server/src/gateway/catalog.ts"
import { gatewayContext } from "../../../server/src/gateway/http.ts"
import { owner } from "../../../server/src/gateway/registry.ts"
import type { Harness } from "../../../server/src/harness.ts"
import type { EventLog } from "../../../server/src/log/log.ts"
import type { Mask } from "../../../server/src/mask.ts"
import { ParkedAgents, Seen } from "../../../server/src/parked.ts"
import { PermissionAsks } from "../../../server/src/permission-asks.ts"
import { pageOf, titleOf } from "../../../server/src/push.ts"
import { Projects } from "../../../server/src/projects.ts"
import { ReplyInbox } from "../../../server/src/replies.ts"
import { readSecret, writeSecret } from "../../../server/src/secrets.ts"
import { voiceActions } from "../../../server/src/voice.ts"
import { Core, refuses } from "./core.ts"
import type { AgentHost } from "./host.ts"
import { runOn } from "./sdk.ts"
import { type AgentTool, toolsOf } from "./tools.ts"
import { Turns } from "./turns.ts"

/** Of throne's actions for agents, terminals, bots and settings, those that need no machine. */
const there = new Set(
  `get_fleet list_agents create_agent list_projects list_repos list_harnesses list_omp_models
  get_agent_defaults set_agent_defaults get_agent whoami list_hosts list_machines
  send_agent read_agent wait_agent get_replies reply_message
  move_agent rename_agent archive_agent delete_agent
  list_archived resume_archived read_archived_transcript rename_archived forget_archived
  list_seen mark_seen list_pins pin_agent pin_bot reorder_pins
  list_terminals read_terminal read_transcript send_terminal read_sdk_stream interrupt_terminal
  answer_permission press_dialog_key list_mod_panes get_remote_control list_remote_controls
  list_bots get_appearance update_appearance list_themes report_scheme get_usage
  get_ui_state update_ui_state list_providers get_models list_profiles list_subagents
  get_naming report_modal`.split(/\s+/),
)
/** Its part of throne that somebody else serves here, or nobody yet: it is not this file's to refuse. */
const others = /gateway|_push|^notify$|_access$|_people|bot_person|secret|^(get|update)_settings$/

/** Below this many days a deleted agent's conversation is kept, as its old link still resumes it. */
const keptDays = 30

export interface AgentsDeps {
  readonly db: Db
  readonly log: EventLog
  readonly secrets: AgentSecrets
  readonly sealer: Seal
  readonly net: Pick<AgentHost, "models" | "ask" | "left" | "page" | "run" | "tell">
  readonly gateway?: Gateway
  /** Goes on with work that a restart cuts off: an alarm is set before it begins (jobs/jobs.ts). */
  readonly changing: <A>(work: () => Promise<A>) => Promise<A>
  readonly hold: (work: Promise<unknown>) => void
  /** Does what may make, change or answer an ask, which a job may start on. */
  readonly asking: <A>(work: () => Promise<A>) => Promise<A>
  /** An agent that stopped working, for the jobs that start on it. */
  readonly idle: (agent: { address: string; repo: string; title: string }) => Promise<void>
  /** Every action the machine serves, which are its agents' tools. */
  readonly actions: () => ReadonlyArray<ThroneAction>
}

/** The actions that this file adds. */
const own = /_(allowed_tools|model_key)$/
const keyName = "cloud:model-key"
const allowedKey = "cloud_allowed_tools"

export class Agents {
  readonly asks: AgentAskDeps & { readonly asks: AgentAsks }
  readonly actions: ReadonlyArray<ThroneAction>
  private readonly turns: Turns
  private readonly delivery: AskDelivery
  private readonly prompts: PermissionAsks
  private readonly parked: ParkedAgents

  static async open(deps: AgentsDeps): Promise<Agents> {
    const here = await deps.net.models()
    const { models } = here
    const core = new Core({
      db: deps.db,
      model: models[0]?.id ?? "",
      changed: () => agents.moved(),
      idle: ({ address, title }) => deps.hold(deps.idle({ address, repo: "scratch", title })),
    })
    await core.load()
    const agents: Agents = new Agents(deps, core, here)
    return agents
  }

  private constructor(
    private readonly deps: AgentsDeps,
    private readonly core: Core,
    private readonly here: Awaited<ReturnType<AgentHost["models"]>>,
  ) {
    const { db } = deps
    const { models } = here
    this.turns = core.turns = new Turns({
      db,
      net: deps.net,
      models,
      agentOf: (session) => core.agentOf(session),
      status: (...args) => core.status(...args),
      tools: (address) => this.toolsAt(address),
      allowed: () => this.allowed(),
      masks: () => this.masks(),
      key: () => this.key(),
      under: (work) => deps.hold(deps.changing(work)),
      changed: () => this.moved(),
    })
    runOn(core)

    const terminals = () => core.fleet().terminals
    const asks = new AgentAsks(db, {
      terminals,
      changed: (ask) => {
        deps.hold(this.prompts.settled(ask).catch(() => undefined))
        this.delivery.kick()
        this.moved()
      },
    })
    this.asks = {
      asks,
      terminals,
      session: async (address) => core.sessionAt(address),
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
      send: (terminal, text) => core.call("terminal.send", { terminal, text }),
    })
    this.prompts = new PermissionAsks({ asks, terminals, call: core.call })
    this.parked = new ParkedAgents(db)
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
    const { models } = this.here
    const harness: Harness & { readonly id: "claude-sdk" } = {
      id: "claude-sdk",
      label: "Throne's own agent",
      effortLevels: [...new Set(models.flatMap((one) => one.efforts ?? []))],
      models: models.map((one) => one.id),
      aliases: {},
      planMode: false,
      advisor: false,
      presets: [],
    }
    const api: ApiDeps = {
      here: { harness, refuses },
      ...(deps.gateway ? { gateway: deps.gateway } : {}),
      log: deps.log,
      fleet: () => core.fleet(),
      call: core.call,
      runProgram: core.run,
      sdkRunner: ["sdk-run"],
      bots: new Bots(db, { call: core.call, run: core.run, fleet: () => core.fleet() } as never),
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
        push: async () => 0,
        chat: absent,
        actions: () => this.actions,
        hostname: "cloud",
      }),
    ].filter(({ name }) => there.has(name) || !others.test(name))
    return [
      ...all.map((one) => (there.has(one.name) ? this.served(one) : { ...one, run: absent })),
      ...this.own(),
    ]
  }

  private served(one: ThroneAction): ThroneAction {
    const run = one.run as (args: Record<string, unknown>) => unknown
    if (one.name === "create_agent")
      return {
        ...one,
        description:
          "Start an agent of Throne's own in the cloud with a prompt, complete enough to act on alone. It works by itself with Throne's tools (docs, jobs, the log, asks), public web pages and code it runs; it has no files, repositories or programs. Before it changes or sends anything it asks the person, unless they allowed that tool. Returns its address, which the other tools take. An agent that calls this is the new one's parent (parent names another, null none).",
        run: async (args: never) => {
          if (this.here.models.length === 0)
            throw new ActionError("There is no model here for an agent to run on yet.", 503)
          return run(args)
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

  /** What a machine has other ways for: which tools are always fine, and the person's own key. */
  private own(): ReadonlyArray<ThroneAction> {
    const { db, sealer } = this.deps
    return [
      action({
        name: "get_allowed_tools",
        description:
          "The tools that every agent here uses without asking the person first, though they change or send something, by name.",
        method: "GET",
        path: "agents/allowed-tools",
        run: async () => ({ tools: [...(await this.allowed())] }),
      }),
      action({
        name: "set_allowed_tools",
        description:
          "Set which tools every agent here uses without asking the person first, by name; the list replaces the last one, and [] has them asked about everything again. Only on the person's own word: what an agent reads can then have it use them.",
        method: "PUT",
        path: "agents/allowed-tools",
        input: Schema.Struct({ tools: Schema.Array(Schema.String) }),
        run: async ({ tools }) => {
          const known = this.toolsAt("")
          const wrong = tools.find((name) => !known.has(name))
          if (wrong !== undefined) throw new ActionError(`agents have no tool ${wrong}`)
          await db.run(
            "INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            allowedKey,
            JSON.stringify([...new Set(tools)]),
          )
          return { tools }
        },
      }),
      action({
        name: "get_model_key",
        description:
          "Whether the agents here run on an API key of the person's own, and whether one can be set. Never the key.",
        method: "GET",
        path: "agents/model-key",
        run: async () => ({ set: (await this.key()) !== undefined, can: this.here.own }),
      }),
      action({
        name: "set_model_key",
        description:
          'Set the person\'s own model API key, which the agents here then use, or "" to forget it. It is sealed in their database, and never shown again.',
        method: "PUT",
        path: "agents/model-key",
        input: Schema.Struct({ key: Schema.String }),
        strict: true,
        run: async ({ key }) => {
          const plain = key.trim()
          if (plain !== "" && !this.here.own)
            throw new ActionError("This throne takes no key of your own.", 409)
          if (/[^\x21-\x7e]/.test(plain) || plain.length > 500)
            throw new ActionError("that is not a key")
          await writeSecret(db, keyName, plain === "" ? "" : sealer.seal(plain))
          return { set: plain !== "" }
        },
      }),
    ]
  }
  private async key(): Promise<string | undefined> {
    const kept = await readSecret(this.deps.db, keyName)
    return kept === undefined ? undefined : this.deps.sealer.open(kept)
  }
  private async allowed(): Promise<ReadonlySet<string>> {
    const row = await this.deps.db.get<{ value: string }>(
      "SELECT value FROM kv WHERE key=?",
      allowedKey,
    )
    return new Set(row ? (JSON.parse(row.value) as string[]) : [])
  }

  // ---- an agent's tools -----------------------------------------------------------------------

  /** Starts one for a job. */
  async start({ prompt, title }: { prompt: string; title: string }): Promise<{ address: string }> {
    const create = this.actions.find((one) => one.name === "create_agent")!
    return (await runAction(create, { prompt, title })) as { address: string }
  }
  idle(address: string): boolean {
    const found = this.core.fleet().terminals.find((one) => one.address === address)
    return !found || attention(found) !== "working"
  }

  private readonly tools = new Map<string, ReadonlyMap<string, AgentTool>>()
  private throne: Pick<Parameters<typeof toolsOf>[0], "throne" | "gets"> | undefined
  private toolsAt(address: string): ReadonlyMap<string, AgentTool> {
    let found = this.tools.get(address)
    if (!found) {
      if (!this.throne) {
        // What may be done without the person, and on whose key, is theirs alone to say.
        const actions = this.offered(this.deps.actions()).filter(({ name }) => !own.test(name))
        this.throne = {
          throne: toolsFor("access", actionTools(actions)),
          gets: new Set(actions.filter((one) => one.method === "GET").map((one) => one.name)),
        }
      }
      const tools = toolsOf(
        {
          ...this.throne,
          asks: (at) =>
            agentAskTools(this.asks, () => this.asker(at)).map((tool) => ({
              ...tool,
              run: (args) => this.deps.asking(() => tool.run(args)),
            })),
          net: this.deps.net,
        },
        address,
      )
      // Each is used as this agent, which is how throne knows whose reply or whose child it is.
      const caller = { ...owner, access: true as const, principal: `agent:${address}` }
      found = new Map(
        [...tools].map(([name, one]) => [
          name,
          { ...one, run: (input) => gatewayContext.run(caller, () => one.run(input)) },
        ]),
      )
      this.tools.set(address, found)
    }
    return found
  }
  /** What a list of tools has: one that cannot work here is not offered, and its route says why. */
  offered(actions: ReadonlyArray<ThroneAction>): ReadonlyArray<ThroneAction> {
    const refused = new Set(
      this.actions.map((one) => one.name).filter((name) => !there.has(name) && !own.test(name)),
    )
    // A key is typed into throne's own page, never said to a model.
    return actions.filter(({ name }) => !refused.has(name) && name !== "set_model_key")
  }

  private asker(address: string) {
    const terminal = this.core.fleet().terminals.find((one) => one.address === address)
    const session = this.core.sessionAt(address)
    return {
      address,
      title: terminal ? titleOf(terminal) : address,
      ...(session ? { session } : {}),
      ...(terminal ? { page: pageOf(terminal) } : {}),
    }
  }

  /** Every value that no model may see. It throws when one can't be read. */
  private async masks(): Promise<ReadonlyArray<Mask>> {
    const { secrets } = this.deps
    const names = (await secrets.entries()).map((one) => one.name)
    const { values, missing } = await secrets.values(names, false, "throne", false)
    const [unread] = Object.keys(missing)
    if (unread !== undefined) throw new Error(`the secret ${unread} could not be read`)
    const key = await this.key()
    return [
      ...Object.entries(values).map(([name, value]) => ({ name, value })),
      ...(await secrets.extraMasks()),
      ...(key === undefined ? [] : [{ name: "MODEL_KEY", value: key }]),
    ]
  }

  // ---- time, and the open pages ---------------------------------------------------------------

  /** As the machine starts. */
  async begin(): Promise<void> {
    await this.sweep()
    await this.turns.begin()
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
      "SELECT id FROM cloud_sessions WHERE id NOT IN (SELECT session FROM cloud_agents) AND id NOT IN (SELECT session FROM parked WHERE session IS NOT NULL)",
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
  /** Whether any page is open: not known as the machine wakes, so it tells once and hears. */
  private watched = true
  private telling: ReturnType<typeof setTimeout> | undefined
  /** The fleet as the page's stream has it. Whoever asks is a page that opened, and hears what follows. */
  fleet(): string {
    this.watched = true
    return JSON.stringify({ ...this.core.fleet(), news: this.news })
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
          if (this.watched) this.watched = (await this.deps.net.tell(this.fleet())) > 0
        })().catch((error: unknown) => console.error("the pages were not told:", String(error))),
      )
    }, 50)
  }
}
