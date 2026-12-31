// Setting a machine up from the app: what its agents run on, and the first of them
// (docs/development.md, "Setting a machine up"). What is shown comes from the machine each
// time: the programs are asked, the steps are terminals herdr-core holds, and the database keeps
// only which providers were connected here, a key checked and not yet used, and how far the
// person went. So closing the app halfway loses nothing.
import type { Db } from "@throne/chat-server/pg"
import type { Fleet, Provider, ProviderModel } from "@throne/protocol"
import type { AgentDefaults, AgentDefaultsStore } from "../agent-defaults.ts"
import type { AgentSecrets } from "../agent-secrets.ts"
import { ActionError } from "../actions.ts"
import { forgetKeys, listProviders, saveProviders } from "../llm/providers.ts"
import { ompModelOf, type OmpProvider, withProviders } from "./omp-config.ts"
import {
  checkModel,
  checkProvider,
  CheckError,
  endpointOf,
  LocalAddress,
  type CheckOptions,
} from "./provider-check.ts"
import {
  absentTool,
  askLine,
  type Found,
  foundOf,
  installLine,
  lastWords,
  newestFirst,
  signInScreen,
  type ToolId,
  toolIds,
  tools,
} from "./tools.ts"

export type StepKind = "install" | "sign_in"
export type StepId = `${StepKind}:${ToolId}`

export interface SetupStep {
  readonly id: StepId
  readonly kind: StepKind
  readonly tool: ToolId
  readonly state: "running" | "failed"
  /** Its terminal, to look at or type in; null once that is gone. */
  readonly address: string | null
  readonly url: string | null
  readonly code: string | null
  /** Why it failed: the end of what it printed, or what throne found after it. */
  readonly words: string | null
}

export interface SetupOption {
  readonly id: string
  readonly group: string
  readonly label: string
  readonly harness: "claude" | "omp"
  readonly model: string
}

export interface MachineSetupView {
  readonly at: "models" | "agent" | "done"
  readonly user: string
  readonly home: string
  readonly tools: ReadonlyArray<{
    readonly id: ToolId
    readonly label: string
    readonly by: string
    readonly installer: string
    readonly installed: boolean
    readonly version: string | null
    readonly signedIn: boolean
    readonly email: string | null
  }>
  readonly steps: ReadonlyArray<SetupStep>
  readonly providers: ReadonlyArray<{
    readonly name: string
    readonly host: string
    readonly model: string
  }>
  readonly pending: {
    readonly host: string
    readonly models: ReadonlyArray<string>
    readonly changes: string | null
  } | null
  readonly options: ReadonlyArray<SetupOption>
  readonly default: string | null
  /** What Claude Code goes out through: up; down, so nothing is masked; or switched off here. */
  readonly tap: "up" | "down" | "off"
}

interface Kept {
  /** Claude Code's sign-in was made from here: throne leaves its file unread (claude-login.ts). */
  readonly claude?: true
  readonly at?: "agent" | "done"
  readonly providers: ReadonlyArray<{
    readonly name: string
    readonly model: string
    readonly secret: string
  }>
  readonly pending?: {
    readonly baseUrl: string
    readonly local: boolean
    readonly models: ReadonlyArray<ProviderModel>
    /** The provider this replaces, when one is being changed. */
    readonly changes?: string
  }
}

interface CoreTerminal {
  readonly address: string
  readonly state: string
  readonly exit_code?: number | null
  readonly reason?: string | null
  readonly labels: Record<string, string>
}

export interface MachineSetupDeps {
  readonly db: Db
  readonly secrets: AgentSecrets
  readonly defaults: AgentDefaultsStore
  readonly call: <T>(method: string, params: Record<string, unknown>) => Promise<T>
  readonly runProgram: (params: Record<string, unknown>) => Promise<{ address?: string }>
  /** Whether this throne has been used, or may have been: then nobody is sent to these screens. */
  readonly used: () => Promise<boolean>
  /** Throne's model gateway as a program here reaches it now, for omp: `http://127.0.0.1:<port>/llm`. */
  readonly gateway: () => string
  /** A dev server with data of its own: production's entries in Oh My Pi's models.yml are unknown to it. */
  readonly leavesOmp?: boolean
  readonly ownPorts: () => ReadonlyArray<number>
  /** Runs create_agent, as the UI does. */
  readonly createAgent: (args: Record<string, unknown>) => Promise<unknown>
  readonly tap: () => Promise<MachineSetupView["tap"]>
  /** After omp or its models changed. */
  readonly forgetOmpModels: () => void
  readonly check?: Pick<CheckOptions, "resolve" | "timeoutMs">
}

/**
 * Whether this throne has been used, for anything at all: then nobody is sent to these screens. So
 * too while herdr-core has not said what runs here, since that is not known to be nothing.
 */
export const usedBefore = async (db: Db, { connected, terminals }: Fleet): Promise<boolean> => {
  if (!connected || terminals.some((one) => one.labels[stepLabel] === undefined)) return true
  // Each is empty on a new machine.
  const kept = ["parked", "jobs", "docs", "plan_projects", "plan_tasks", "library_pages"]
  const some = kept.map((one) => `EXISTS (SELECT 1 FROM ${one})`).join(" OR ")
  return (await db.get(`SELECT 1 WHERE ${some}`)) !== undefined
}

const kvKey = "machine_setup"
const stepLabel = "throne.setup"
const allLabel = "throne.setup-step"
const pendingSecret = "PROVIDER_PENDING_KEY"
/** What a local server that wants no key is sent. */
const noKey = "no-key"
const foundLifeMs = 60_000

const nameFor = (host: string, taken: ReadonlySet<string>): string => {
  const plain = host.replace(/:\d+$/, "").toLowerCase()
  const parts = plain
    .split(".")
    .filter((one) => !["api", "www", "gateway", "inference"].includes(one))
  const local = /^[\d.]+$|^\[|^localhost$/.test(plain)
  const base =
    (local ? "local" : parts.length > 1 ? parts.at(-2)! : (parts[0] ?? ""))
      .replace(/[^a-z0-9-]/g, "")
      .slice(0, 24) || "provider"
  for (let n = 1; ; n++) {
    const name = n === 1 ? base : `${base}-${n}`
    if (!taken.has(name) && !["codex", "claude"].includes(name)) return name
  }
}

export class MachineSetup {
  private found: { at: number; byTool: Record<ToolId, Found> } | undefined
  private finding: Promise<Record<ToolId, Found>> | undefined
  private place: { user: string; home: string } | undefined
  /** Steps that ended and did not do what they were for, until they are tried again. */
  private readonly failed = new Map<StepId, SetupStep>()
  private settling: Promise<ReadonlyArray<SetupStep>> | undefined

  claudeSignedInHere = false

  constructor(private readonly deps: MachineSetupDeps) {}

  /** What the rest of throne asks of it at once, read at the start. */
  async load(): Promise<void> {
    this.claudeSignedInHere = (await this.kept()).claude === true
  }

  // ---- what is kept ----

  private async kept(): Promise<Kept> {
    const row = await this.deps.db.get<{ value: string }>(
      "SELECT value FROM kv WHERE key = ?",
      kvKey,
    )
    try {
      const kept = row ? (JSON.parse(row.value) as Partial<Kept>) : {}
      return { ...kept, providers: Array.isArray(kept.providers) ? kept.providers : [] }
    } catch {
      return { providers: [] }
    }
  }

  private change(next: (kept: Kept) => Kept): Promise<Kept> {
    return this.deps.db.tx(async () => {
      const kept = next(await this.kept())
      await this.deps.db.run(
        "INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        kvKey,
        JSON.stringify(kept),
      )
      return kept
    })
  }

  // ---- the machine, asked ----

  /** Runs a line as an agent's program is run: from the user's own interactive login shell. */
  private async shell(line: string, input?: string, timeout = 30) {
    const ran = await this.deps.call<{ code: number | null; stdout?: string }>("machine.exec", {
      argv: ["bash", "-lic", line],
      timeout,
      ...(input === undefined ? {} : { input: Buffer.from(input).toString("base64") }),
    })
    return { code: ran.code ?? 1, out: Buffer.from(ran.stdout ?? "", "base64").toString("utf8") }
  }

  private async sh(line: string, input?: string) {
    const ran = await this.deps.call<{ code: number | null; stdout?: string }>("machine.exec", {
      argv: ["sh", "-c", line],
      timeout: 20,
      ...(input === undefined ? {} : { input: Buffer.from(input).toString("base64") }),
    })
    return { code: ran.code ?? 1, out: Buffer.from(ran.stdout ?? "", "base64").toString("utf8") }
  }

  private look(fresh = false): Promise<Record<ToolId, Found>> {
    if (!fresh && this.found && Date.now() - this.found.at < foundLifeMs)
      return Promise.resolve(this.found.byTool)
    this.finding ??= (async () => {
      const each = await Promise.all(
        toolIds.map(async (tool) => {
          const ran = await this.shell(askLine(tool)).catch(() => ({ code: 1, out: "" }))
          return [tool, foundOf(tool, ran.code, ran.out)] as const
        }),
      )
      const byTool = Object.fromEntries(each) as Record<ToolId, Found>
      this.found = { at: Date.now(), byTool }
      return byTool
    })().finally(() => {
      this.finding = undefined
    })
    return this.finding
  }

  private async lookAgain() {
    // One already on its way began before the change.
    await this.finding?.catch(() => undefined)
    return this.look(true)
  }

  private async where(): Promise<{ user: string; home: string }> {
    if (this.place) return this.place
    const [user = "", home = ""] = (await this.sh('id -un; printf %s "$HOME"')).out.split("\n")
    return (this.place = { user, home })
  }

  private async terminals(): Promise<ReadonlyArray<CoreTerminal>> {
    const { terminals } = await this.deps.call<{ terminals: ReadonlyArray<CoreTerminal> }>(
      "terminal.list",
      { all: true, labels: { [allLabel]: "1" } },
    )
    return terminals
  }

  private text = async (terminal: string) =>
    (
      await this.deps
        .call<{ text?: string }>("terminal.read", { terminal })
        .catch(() => ({ text: "" }))
    ).text ?? ""

  /** The steps now: the running ones, and those that ended without doing what they were for. */
  private steps(): Promise<ReadonlyArray<SetupStep>> {
    this.settling ??= (async () => {
      const running: SetupStep[] = []
      for (const one of await this.terminals()) {
        const id = one.labels[stepLabel] as StepId
        const [kind, tool] = id.split(":") as [StepKind, ToolId]
        if (!tools[tool]) continue
        const text = await this.text(one.address)
        const base = { id, kind, tool, url: null, code: null, words: null }
        if (one.state === "live") {
          const shown =
            kind === "sign_in" ? signInScreen(tools[tool], text) : { url: null, code: null }
          running.push({ ...base, ...shown, state: "running", address: one.address })
          continue
        }
        // Over: what it says of itself is checked against what the program now says.
        await this.deps.call("terminal.rm", { terminal: one.address }).catch(() => undefined)
        const now = (await this.lookAgain())[tool]
        const done = kind === "install" ? now.installed : now.signedIn
        if (done) await this.after(kind, tool)
        // Stopped by the person: nothing failed.
        else if (one.reason !== "killed") {
          this.failed.set(id, {
            ...base,
            state: "failed",
            address: null,
            words:
              lastWords(text) ||
              (kind === "install"
                ? `${tools[tool].label} is not there after its installer ran.`
                : `${tools[tool].label} says it is not signed in.`),
          })
        }
      }
      for (const { id } of running) this.failed.delete(id)
      return [...running, ...this.failed.values()]
    })().finally(() => {
      this.settling = undefined
    })
    return this.settling
  }

  private async after(kind: StepKind, tool: ToolId) {
    if (tool === "omp") {
      this.deps.forgetOmpModels()
      if (kind === "install") await this.tellOmp()
    }
    if (tool === "claude") {
      await this.pastFirstRun()
      if (kind === "install") await this.listens()
    }
    await this.settleDefault()
  }

  /**
   * Claude Code's first start asks for a colour theme before it does anything, and an agent
   * would wait there for nobody. Its own mark that this was answered is set, and only that.
   */
  private pastFirstRun() {
    return this.edit('"${CLAUDE_CONFIG_DIR:-$HOME}/.claude.json"', (held) =>
      held.hasCompletedOnboarding === true ? undefined : { ...held, hasCompletedOnboarding: true },
    )
  }

  /** One that throne installs listens too (`/voice`), unless its settings say otherwise already. */
  private listens() {
    return this.edit('"${CLAUDE_CONFIG_DIR:-$HOME/.claude}/settings.json"', (held) =>
      held.voice !== undefined || held.voiceEnabled !== undefined
        ? undefined
        : { ...held, voice: { enabled: true, mode: "hold" } },
    )
  }

  /** Changes a file of Claude Code's own; `next` answers undefined for one to be left as it is. */
  private async edit(
    path: string,
    next: (held: Record<string, unknown>) => Record<string, unknown> | undefined,
  ) {
    // A link (dotfiles) stays one: what it leads to is written.
    const at = `f=${path}; [ -L "$f" ] && f=$(readlink -f "$f")`
    // One that runs already writes it too: only what says the same as when it was read is replaced.
    const sum = `{ cat "$f" 2>/dev/null || true; } | cksum`
    for (let tries = 0; tries < 10; tries++) {
      // One that is there and cannot be read is not an empty one.
      const { code, out } = await this.sh(
        `${at}; { [ ! -e "$f" ] || [ -r "$f" ]; } && ${sum} && { cat "$f" 2>/dev/null || true; }`,
      )
      if (code !== 0) return
      const [was = "", ...lines] = out.split("\n")
      const text = lines.join("\n")
      let held: Record<string, unknown> = {}
      try {
        if (text.trim() !== "") held = JSON.parse(text) as Record<string, unknown>
      } catch {
        return
      }
      const changed = next(held)
      if (changed === undefined) return
      const { out: said } = await this.sh(
        `${at}; umask 077 && mkdir -p "$(dirname "$f")" && t=$f.throne.$$ && { [ ! -e "$f" ] || cp -p "$f" "$t"; } && cat > "$t" && if [ "$(${sum})" = '${was}' ]; then mv -f "$t" "$f" && echo done; else rm -f "$t"; fi`,
        `${JSON.stringify(changed, null, 2)}\n`,
      )
      if (said.includes("done")) return
    }
  }

  // ---- what new agents use ----

  private async options(
    found: Record<ToolId, Found>,
    kept: Kept,
  ): Promise<ReadonlyArray<SetupOption>> {
    const made: SetupOption[] = []
    const add = (group: string, harness: "claude" | "omp", model: string, label: string) =>
      made.push({
        id: `${harness}:${model}`,
        group,
        harness,
        model,
        // The group is out of sight once the picker is closed.
        label: `${harness === "omp" ? "Oh My Pi" : "Claude Code"}: ${label}`,
      })
    if (found.claude.signedIn) {
      const group = "Claude Code, on your Claude account"
      add(group, "claude", "", "its own choice of model")
      for (const alias of ["fable", "opus", "sonnet", "haiku"])
        add(group, "claude", alias, alias[0]!.toUpperCase() + alias.slice(1))
    }
    if (found.omp.signedIn) {
      for (const model of newestFirst(found.omp.models))
        add("Oh My Pi, on your ChatGPT plan", "omp", model, model.slice(model.indexOf("/") + 1))
    }
    const saved = await listProviders(this.deps.db)
    for (const one of kept.providers) {
      const provider = saved.find(({ name }) => name === one.name)
      if (!provider) continue
      const host = new URL(provider.baseUrl).host
      if (found.omp.installed) add(`Oh My Pi, on ${host}`, "omp", ompModelOf(one), one.model)
      if (found.claude.installed)
        add(`Claude Code, on ${host}`, "claude", `${one.name}/${one.model}`, one.model)
    }
    return made
  }

  private chosen(options: ReadonlyArray<SetupOption>, now: AgentDefaults): string | null {
    const harness = now.harness ?? "claude"
    if (harness === "claude-sdk") return null
    const model = (harness === "omp" ? now.ompModel : now.claudeModel) ?? ""
    return options.find((one) => one.id === `${harness}:${model}`)?.id ?? null
  }

  /** New agents start on something that works: the first one connected, until another is picked. */
  private async settleDefault() {
    const found = await this.look()
    const options = await this.options(found, await this.kept())
    const now = await this.deps.defaults.read()
    if (options.length === 0 || this.chosen(options, now) !== null) return
    // Something of the person's own that these screens do not list, and that can run.
    if (now.harness === "claude-sdk") return
    if (now.harness === "omp" && now.ompModel && !now.ompModel.startsWith("throne-")) {
      if (found.omp.installed && !now.ompModel.startsWith("openai-codex/")) return
    } else if (now.harness !== "omp" && now.claudeModel && found.claude.signedIn) {
      if (!now.claudeModel.includes("/")) return
    }
    await this.setDefault(options[0]!)
  }

  private async setDefault(option: SetupOption) {
    const { harness = "claude" } = await this.deps.defaults.read()
    await this.deps.defaults.set({
      ...(option.harness === "omp"
        ? { harness: "omp", ompModel: option.model, ompPreset: null }
        : { harness: "claude", claudeModel: option.model || null }),
      // The flags kept were typed for the other program.
      ...(harness === option.harness ? {} : { extraArgs: null }),
    })
  }

  // ---- what the screens ask for ----

  /** Whether the app opens on these screens. Nothing is asked of the programs, so it is quick. */
  async brief(): Promise<{ needed: boolean }> {
    const { at } = await this.kept()
    return { needed: at !== "done" && (at !== undefined || !(await this.deps.used())) }
  }

  async view(fresh = false): Promise<MachineSetupView> {
    const [steps, place] = await Promise.all([this.steps(), this.where()])
    const found = await this.look(fresh)
    const kept = await this.kept()
    const saved = await listProviders(this.deps.db)
    const options = await this.options(found, kept)
    return {
      // Going on needs something to run on: when that went, they are back at the first step.
      at:
        kept.at === "done"
          ? "done"
          : kept.at === "agent" && options.length > 0
            ? "agent"
            : "models",
      ...place,
      tools: toolIds.map((id) => {
        const { label, by, installer } = tools[id]
        const { models: _models, ...state } = found[id] ?? absentTool
        return { id, label, by, installer, ...state }
      }),
      steps,
      providers: kept.providers.flatMap(({ name, model }) => {
        const provider = saved.find((one) => one.name === name)
        return provider ? [{ name, model, host: new URL(provider.baseUrl).host }] : []
      }),
      pending: kept.pending
        ? {
            host: new URL(kept.pending.baseUrl).host,
            models: kept.pending.models.map((one) => one.id),
            changes: kept.pending.changes ?? null,
          }
        : null,
      options,
      default: this.chosen(options, await this.deps.defaults.read()),
      tap: await this.deps.tap(),
    }
  }

  async run(kind: StepKind | "sign_out", names: ReadonlyArray<ToolId>): Promise<void> {
    const found = await this.look()
    if (kind === "sign_out") {
      for (const name of names) {
        const ran = await this.shell(tools[name].signOut.join(" "))
        const now = (await this.lookAgain())[name]
        if (now.signedIn)
          throw new ActionError(
            `${tools[name].label} still says it is signed in${ran.code === 0 ? "" : `: its sign-out ended with ${ran.code}`}.`,
            502,
          )
      }
      this.deps.forgetOmpModels()
      return this.settleDefault()
    }
    const live = await this.terminals()
    for (const name of names) {
      const id: StepId = `${kind}:${name}`
      const tool = tools[name]
      if (live.some((one) => one.state === "live" && one.labels[stepLabel] === id)) continue
      if (kind === "install" && found[name].installed) continue
      if (kind === "sign_in" && !found[name].installed)
        throw new ActionError(`${tool.label} is not installed on this machine yet`, 409)
      this.failed.delete(id)
      if (id === "sign_in:claude") {
        // Before there is a login to leave unread.
        await this.change((kept) => ({ ...kept, claude: true }))
        this.claudeSignedInHere = true
      }
      await this.deps.runProgram({
        argv: kind === "install" ? ["bash", "-c", installLine(tool)] : tool.signIn,
        labels: {
          "throne.kind": "terminal",
          "throne.by": "you",
          "throne.title": `${kind === "install" ? "Install" : "Sign in to"} ${tool.label}`,
          [allLabel]: "1",
          [stepLabel]: id,
        },
      })
    }
    // A look that began before these is not the answer to them.
    await this.settling?.catch(() => undefined)
  }

  async end(id: StepId): Promise<void> {
    this.failed.delete(id)
    for (const one of await this.terminals()) {
      if (one.labels[stepLabel] !== id) continue
      if (one.state === "live") await this.deps.call("terminal.kill", { terminal: one.address })
      await this.deps.call("terminal.rm", { terminal: one.address }).catch(() => undefined)
    }
    await this.settling?.catch(() => undefined)
    this.failed.delete(id)
  }

  private async keyOf(secret: string): Promise<string> {
    const got = await this.deps.secrets.values([secret], true, "setting this machine up")
    const value = got.values[secret]
    if (value === undefined) throw new ActionError("The key is gone. Type it again.", 409)
    return value
  }

  private checking<A>(run: () => Promise<A>): Promise<A> {
    return run().catch((error: unknown) => {
      if (error instanceof CheckError)
        throw new ActionError(
          error.message,
          error.trouble === "unreachable" ? 502 : 400,
          error.trouble,
        )
      throw error
    })
  }

  private checkOptions(local: boolean): CheckOptions {
    return { local, ownPorts: this.deps.ownPorts(), ...this.deps.check }
  }

  /** Asks the provider itself. The key is kept sealed from here on, so it is typed once. */
  check(args: {
    baseUrl: string
    key: string
    local: boolean
    changes?: string | undefined
  }): Promise<{ local: string | null }> {
    return this.checking(async () => {
      const kept = await this.kept()
      const before = kept.providers.find((one) => one.name === args.changes)
      if (args.changes !== undefined && !before) throw new ActionError("no such provider", 404)
      const saved = before
        ? (await listProviders(this.deps.db)).find((one) => one.name === before.name)
        : undefined
      // Its address is never answered, only its host: a path may hold a token. Empty keeps it.
      const to = endpointOf(args.baseUrl.trim() === "" && saved ? saved.baseUrl : args.baseUrl)
      let key = args.key.trim()
      if (/\s/.test(key)) throw new CheckError("key", "A key has no spaces in it. Copy it again.")
      if (key === "" && before) {
        // The saved key goes only where it went before.
        if (saved && new URL(saved.baseUrl).origin === to.url.origin)
          key = await this.keyOf(before.secret)
      }
      if (key === "" && !args.local && !/^(localhost|127\.|\[::1\])/.test(to.url.hostname))
        throw new CheckError("key", "Type the API key.")
      try {
        const { models } = await checkProvider(to, key || noKey, this.checkOptions(args.local))
        await this.deps.secrets.set({
          name: pendingSecret,
          value: key || noKey,
          note: `Checked with ${to.host}, not used yet`,
        })
        await this.change((now) => ({
          ...now,
          pending: {
            baseUrl: to.baseUrl,
            local: args.local,
            models,
            ...(before ? { changes: before.name } : {}),
          },
        }))
        return { local: null }
      } catch (error) {
        if (error instanceof LocalAddress) return { local: error.address }
        throw error
      }
    })
  }

  private async dropKey(name: string) {
    await this.deps.secrets.remove(name).catch(() => undefined)
  }

  async drop(): Promise<void> {
    await this.change(({ pending: _pending, ...rest }) => rest)
    await this.dropKey(pendingSecret)
  }

  /** The provider checked before, with this model: tried once, then kept for both programs. */
  use(model: string): Promise<void> {
    return this.checking(async () => {
      const id = model.trim()
      if (id === "" || id.length > 200 || /\s/.test(id))
        throw new CheckError("model", "A model's name has no spaces in it.")
      const { pending, providers: mine } = await this.kept()
      if (!pending) throw new ActionError("Connect to the provider again first.", 409)
      const to = endpointOf(pending.baseUrl)
      const key = await this.keyOf(pendingSecret)
      await checkModel(to, key, id, this.checkOptions(pending.local))

      const saved = await listProviders(this.deps.db)
      const before = mine.find((one) => one.name === pending.changes)
      const name = before?.name ?? nameFor(to.url.host, new Set(saved.map((one) => one.name)))
      const secret = before?.secret ?? (await this.freeSecret(name))
      const listed = pending.models.find((one) => one.id === id)
      // One it says nothing of is taken as Oh My Pi takes it: Claude Code would assume a
      // million tokens, and run into the model's limit instead of making room.
      const chosen: ProviderModel = {
        ...(listed ?? { id, typed: true }),
        contextWindow: listed?.contextWindow ?? 128_000,
      }
      const provider: Provider = {
        name,
        baseUrl: to.baseUrl,
        api: "openai-chat",
        key: `secret:${secret}`,
        models: [chosen, ...pending.models.filter((one) => one.id !== id)],
      }
      // omp's file first: it is the one that can refuse.
      const kept = { name, model: id, secret }
      const next = [...mine.filter((one) => one.name !== name), kept]
      const withIt = (list: ReadonlyArray<Provider>) => [
        ...list.filter((one) => one.name !== name),
        provider,
      ]
      await this.writeOmp(next, withIt(saved))
      await this.deps.secrets.set({ name: secret, value: key, note: `The key for ${to.host}` })
      const { db } = this.deps
      await db.tx(async () => saveProviders(db, withIt(await listProviders(db))))
      forgetKeys(name)
      await this.change(({ pending: _pending, ...rest }) => ({
        ...rest,
        providers: [...rest.providers.filter((one) => one.name !== name), kept],
      }))
      await this.dropKey(pendingSecret)
      this.deps.forgetOmpModels()
      if ((await this.look()).claude.installed) await this.pastFirstRun()
      // The model new agents were on is the one that was just changed.
      if (before) {
        const now = await this.deps.defaults.read()
        if (now.ompModel === ompModelOf(before))
          await this.deps.defaults.set({ ompModel: ompModelOf(kept) })
        if (now.claudeModel === `${before.name}/${before.model}`)
          await this.deps.defaults.set({ claudeModel: `${name}/${id}` })
      }
      await this.settleDefault()
    })
  }

  private async freeSecret(provider: string): Promise<string> {
    const held = new Set((await this.deps.secrets.entries()).map((one) => one.name))
    const base = `PROVIDER_${provider.toUpperCase().replace(/-/g, "_")}_KEY`
    for (let n = 1; ; n++) {
      const name = n === 1 ? base : `${base}_${n}`
      if (!held.has(name)) return name
    }
  }

  async remove(name: string): Promise<void> {
    const kept = await this.kept()
    const one = kept.providers.find((each) => each.name === name)
    if (!one) throw new ActionError("no such provider", 404)
    const { db } = this.deps
    const without = <A extends { name: string }>(list: ReadonlyArray<A>) =>
      list.filter((each) => each.name !== name)
    await this.writeOmp(without(kept.providers), without(await listProviders(db)))
    await db.tx(async () => saveProviders(db, without(await listProviders(db))))
    await this.change((now) => ({ ...now, providers: without(now.providers) }))
    await this.dropKey(one.secret)
    this.deps.forgetOmpModels()
    // Nothing starts on what is gone, even when nothing else is connected.
    const now = await this.deps.defaults.read()
    if (now.ompModel === ompModelOf(one))
      await this.deps.defaults.set({ harness: null, ompModel: null })
    if (now.claudeModel === `${name}/${one.model}`)
      await this.deps.defaults.set({ claudeModel: null })
    await this.settleDefault()
  }

  /** Oh My Pi's models.yml, with the providers connected here. Written before omp is installed too. */
  private async writeOmp(mine: Kept["providers"], saved: ReadonlyArray<Provider>) {
    if (this.deps.leavesOmp) return
    const want = mine.flatMap(({ name, model }): ReadonlyArray<OmpProvider> => {
      const provider = saved.find((one) => one.name === name)
      if (!provider) return []
      return [
        {
          name,
          model,
          baseUrl: `${this.deps.gateway()}/openai/${name}`,
          contextWindow: provider.models.find((one) => one.id === model)?.contextWindow,
        },
      ]
    })
    const dir = '"${PI_CODING_AGENT_DIR:-$HOME/.omp/agent}"'
    const { out } = await this.sh(`cat ${dir}/models.yml 2>/dev/null || true`)
    let text: string | undefined
    try {
      text = withProviders(out, want)
    } catch (error) {
      throw new ActionError(error instanceof Error ? error.message : String(error), 409)
    }
    if (text === undefined) return
    const wrote = await this.sh(
      `umask 077 && mkdir -p ${dir} && cat > ${dir}/models.yml.throne && mv -f ${dir}/models.yml.throne ${dir}/models.yml`,
      text,
    )
    if (wrote.code !== 0)
      throw new ActionError("Oh My Pi's models.yml on this machine could not be written.", 502)
  }

  /** At throne's start, once omp is here and before an agent of it: where the gateway is can change. */
  async tellOmp(): Promise<void> {
    const { providers } = await this.kept()
    if (providers.length > 0) await this.writeOmp(providers, await listProviders(this.deps.db))
  }

  async choose(id: string): Promise<void> {
    const option = (await this.options(await this.look(), await this.kept())).find(
      (one) => one.id === id,
    )
    if (!option) throw new ActionError("that is not connected on this machine", 409)
    await this.setDefault(option)
  }

  async finish(at: "models" | "agent" | "done"): Promise<void> {
    await this.change(({ at: _at, ...rest }) => (at === "models" ? rest : { ...rest, at }))
  }

  /** The first agent, on what new agents use, in a folder of theirs or an empty one. */
  async firstAgent(args: { folder: string; prompt: string }): Promise<{ address: string }> {
    const options = await this.options(await this.look(), await this.kept())
    const chosen = this.chosen(options, await this.deps.defaults.read())
    const option = options.find((one) => one.id === chosen)
    if (!option) throw new ActionError("Choose what new agents use first.", 409)
    const prompt = args.prompt.trim()
    if (prompt === "") throw new ActionError("Say what the agent should do.")
    const { home } = await this.where()
    const typed = args.folder.trim()
    const folder = typed.replace(/^~(?=\/|$)/, home)
    if (typed !== "") {
      if (!folder.startsWith("/") || /[\r\n\0]/.test(folder))
        throw new ActionError("Type the folder's whole path, such as ~/projects/shop.")
      const there = await this.deps.call<{ code: number | null }>("machine.exec", {
        argv: ["test", "-d", folder],
        timeout: 20,
      })
      if (there.code !== 0)
        throw new ActionError(`There is no folder ${typed} on this machine.`, 404)
    }
    if (option.harness === "claude") await this.pastFirstRun()
    const made = (await this.deps.createAgent({
      ...(typed === "" ? { scratch: true } : { cwd: folder, checkout: "none" }),
      prompt,
      harness: option.harness,
      ...(option.model === "" ? {} : { model: option.model }),
    })) as { address?: string | null }
    if (!made.address) throw new ActionError("The agent did not start.", 502)
    await this.finish("done")
    return { address: made.address }
  }
}
