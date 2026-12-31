import { keyOff } from "./domain/machineId.ts"
import { Route } from "effect/ui"
import { Schema } from "effect"

export const AgentTab = Schema.Literals(["terminal", "changes"])
export type AgentTab = typeof AgentTab.Type

export const BotTab = Schema.Literals(["chat", "jobs", "terminal", "setup"])

/** A job's tabs, as a URL names them. */
export const JobTab = Schema.Literals(["ui", "overview", "code", "runs", "triggers", "settings"])
/** Where a job is open: at a tab, or at none ("home"), which is its first: its UI, else Overview. */
export const JobPlace = Schema.Literals(["home", ...JobTab.literals])
export type JobPlace = typeof JobPlace.Type

/** What a new job starts from. */
export const JobStarter = Schema.Literals(["blank", "command", "bot", "agent"])
export type JobStarter = typeof JobStarter.Type
export type BotTab = typeof BotTab.Type

/** A bot tab as a URL names it: `threads` is the chat's other name, kept so its links still parse. */
const BotTabParam = Schema.Literals(["chat", "threads", "jobs", "terminal", "setup"])

/** Settings' sections, in order. */
export const SettingsSection = Schema.Literals([
  "appearance",
  "agents",
  "models",
  "notifications",
  "server",
])
export type SettingsSection = typeof SettingsSection.Type

/** What a thing to set is under: a section of Settings, or Connections, a place of its own. */
export const SetUnder = Schema.Literals([...SettingsSection.literals, "connections"])
export type SetUnder = typeof SetUnder.Type

/** Connections' tabs, in order. */
export const ConnectionsTab = Schema.Literals(["apps", "secrets", "access", "skills"])
export type ConnectionsTab = typeof ConnectionsTab.Type
/** What throne itself connects to, each with a page of its own under Apps. */
export const BuiltIn = Schema.Literals([
  "browser",
  "shared-pages",
  "own-chrome",
  "calendar",
  "cloudflare",
])
export type BuiltIn = typeof BuiltIn.Type

/** Settings' older addresses that lead somewhere else now. */
const OldSettingsSection = Schema.Literals([
  "alerts",
  "machines",
  "connections",
  "gateway",
  "calendar",
  "cloudflare",
  "secrets",
])

/**
 * The app's URLs, in the path. An agent's id is its herdr name, else its
 * address with the machine's slash made a tilde (`laptop~t7`), so it is one
 * segment.
 */
export const AppRoute = Route.union({
  Home: Route.make("/"),
  Now: Route.make("/now"),
  Docs: Route.make("/library"),
  Doc: Route.make("/library/:id", { params: { id: Schema.String } }),
  /** A page an agent or bot opened, on its own: where a link to it leads from outside throne. */
  LibraryPage: Route.make("/library/page/:owner/:id", {
    params: { owner: Schema.String, id: Schema.String },
  }),
  /** One file, named in the query: where a link to it leads from throne inside Claude. */
  File: Route.make("/file"),
  /** The Library's old addresses, kept so their links still parse; App.ts redirects them. */
  OldDocs: Route.make("/docs"),
  OldDoc: Route.make("/docs/:id", { params: { id: Schema.String } }),
  Jobs: Route.make("/jobs"),
  JobsScripts: Route.make("/scripts"),
  JobsRuns: Route.make("/runs"),
  /** Pipelines' other address, kept so its links still parse: it opens Jobs. */
  JobsPipelines: Route.make("/pipelines"),
  JobsServices: Route.make("/services"),
  /** The old Triggers tab, kept so its links still parse: it opens Scripts. */
  JobsTriggers: Route.make("/triggers"),
  /** Everything that comes in, where it goes, and its log. */
  Webhooks: Route.make("/jobs/webhooks"),
  Webhook: Route.make("/jobs/webhooks/:id", { params: { id: Schema.String } }),
  JobNew: Route.make("/jobs/new"),
  JobNewFrom: Route.make("/jobs/new/:starter", { params: { starter: JobStarter } }),
  Job: Route.make("/jobs/:name", { params: { name: Schema.String } }),
  /** The old editor, kept so its links still parse: it opens the Code tab. */
  JobEdit: Route.make("/jobs/:name/edit", { params: { name: Schema.String } }),
  JobAt: Route.make("/jobs/:name/:tab", { params: { name: Schema.String, tab: JobTab } }),
  /** What passed through throne. */
  Log: Route.make("/log"),
  /** Duet channels and Claude projects, as chats. */
  Claude: Route.make("/claude"),
  ClaudeChat: Route.make("/claude/:chat", { params: { chat: Schema.String } }),
  ClaudeThread: Route.make("/claude/:chat/:thread", {
    params: { chat: Schema.String, thread: Schema.String },
  }),
  /** The old Pushes tab, kept so its links still parse: it opens Webhooks. */
  Pushes: Route.make("/log/pushes"),
  Run: Route.make("/runs/:id", { params: { id: Schema.String } }),
  Agents: Route.make("/agents"),
  Agent: Route.make("/agent/:id", { params: { id: Schema.String } }),
  AgentTab: Route.make("/agent/:id/:tab", { params: { id: Schema.String, tab: AgentTab } }),
  Parked: Route.make("/parked/:id", { params: { id: Schema.String } }),
  /** Setting the machine up: what its agents run on, and the first of them. */
  Setup: Route.make("/setup"),
  Bots: Route.make("/bots"),
  Bot: Route.make("/bot/:name", { params: { name: Schema.String } }),
  /** A link into a bot's chat by conversation: it opens the bot's chat. */
  BotChatLink: Route.make("/bot/:name/threads/:thread", {
    params: { name: Schema.String, thread: Schema.String },
  }),
  BotTab: Route.make("/bot/:name/:tab", { params: { name: Schema.String, tab: BotTabParam } }),
  Settings: Route.make("/settings"),
  SettingsAt: Route.make("/settings/:section", { params: { section: SettingsSection } }),
  /** One setting: its row open in its section, or its own page. */
  SettingsRow: Route.make("/settings/:section/:row", {
    params: { section: SettingsSection, row: Schema.String },
  }),
  /** The apps throne connects to (its MCP servers), the secrets, who gets what, and the skills. */
  Connections: Route.make("/connections"),
  /** How MCP clients reach throne, and how its gateway behaves. */
  ConnectionsGateway: Route.make("/connections/gateway"),
  ConnectionsAt: Route.make("/connections/:tab", { params: { tab: ConnectionsTab } }),
  ConnectionsApp: Route.make("/connections/apps/:id", { params: { id: Schema.String } }),
  /** Secrets with one of them searched for. */
  ConnectionsSecret: Route.make("/connections/secrets/:name", { params: { name: Schema.String } }),
  ConnectionsBuiltIn: Route.make("/connections/throne/:row", { params: { row: BuiltIn } }),
  /** Rows of the Connections section Settings had, kept so their links still parse. */
  OldConnections: Route.make("/settings/connections/:row", { params: { row: Schema.String } }),
  /** The sections that are rows of another now, kept so their links still parse; App.ts redirects them. */
  OldSettings: Route.make("/settings/:old", { params: { old: OldSettingsSection } }),
  NotFound: Route.make("/*"),
})
export type AppRoute = typeof AppRoute.Type

export const nowRoute: AppRoute = AppRoute.Now()
export const docsRoute: AppRoute = AppRoute.Docs()
export const logRoute: AppRoute = AppRoute.Log()
/** Claude's chats; one of them; a thread of it. */
export const claudeRoute = (chat?: string, thread?: string): AppRoute =>
  chat === undefined
    ? AppRoute.Claude()
    : thread === undefined
      ? AppRoute.ClaudeChat({ params: { chat } })
      : AppRoute.ClaudeThread({ params: { chat, thread } })

export const docRoute = (id: string): AppRoute => AppRoute.Doc({ params: { id } })
export const libraryPageRoute = (owner: string, id: string): AppRoute =>
  AppRoute.LibraryPage({ params: { owner, id } })
export const agentsRoute: AppRoute = AppRoute.Agents()

/** Jobs' tabs: pipelines, scripts ("jobs") and services as cards, every run, and what comes in from outside or from jobs. */
export type JobsTab = "pipelines" | "jobs" | "services" | "runs" | "webhooks"
export const jobsRoute = (tab: JobsTab = "pipelines"): AppRoute =>
  ({
    pipelines: AppRoute.Jobs,
    jobs: AppRoute.JobsScripts,
    services: AppRoute.JobsServices,
    runs: AppRoute.JobsRuns,
    webhooks: AppRoute.Webhooks,
  })[tab]()
/** One webhook, with its log. */
export const webhookRoute = (id: string): AppRoute => AppRoute.Webhook({ params: { id } })
/** A job's page, at one of its tabs (its first by default). */
export const jobRoute = (name: string, tab: JobPlace = "home"): AppRoute =>
  tab === "home" ? AppRoute.Job({ params: { name } }) : AppRoute.JobAt({ params: { name, tab } })
/** A new job's page, from a starter. */
export const jobNewRoute = (starter: JobStarter = "blank"): AppRoute =>
  starter === "blank" ? AppRoute.JobNew() : AppRoute.JobNewFrom({ params: { starter } })
export const runRoute = (id: string): AppRoute => AppRoute.Run({ params: { id } })

/** Whether the person is somewhere in Jobs. */
export const inJobs = (place: Place): boolean =>
  place.kind === "jobs" ||
  place.kind === "webhooks" ||
  place.kind === "job" ||
  place.kind === "jobNew" ||
  place.kind === "run" ||
  place.kind === "log"
export const setupRoute: AppRoute = AppRoute.Setup()
export const botsRoute: AppRoute = AppRoute.Bots()

export const agentRoute = (id: string, tab: AgentTab = "terminal"): AppRoute =>
  tab === "terminal"
    ? AppRoute.Agent({ params: { id } })
    : AppRoute.AgentTab({ params: { id, tab } })

/** An archived agent of another machine's, by its number there and the machine. */
export const parkedAt = (id: string): AppRoute => AppRoute.Parked({ params: { id } })
/** A parked agent's page: its conversation, read while it is parked. */
export const parkedRoute = (id: number): AppRoute => AppRoute.Parked({ params: { id: String(id) } })

/** A bot's page on that tab; with no tab, the bot in the view last picked (Chat or Terminal). */
export const botRoute = (name: string, tab?: BotTab): AppRoute =>
  tab === undefined
    ? AppRoute.Bot({ params: { name } })
    : AppRoute.BotTab({ params: { name, tab } })

/**
 * The bot's chat a link under its `threads` name means (`/bot/:name/threads`
 * and `/bot/:name/threads/:id`), which the app puts in its place; undefined
 * for any other route.
 */
export const chatLinkOf = (route: AppRoute): AppRoute | undefined =>
  route._tag === "BotChatLink" || (route._tag === "BotTab" && route.params.tab === "threads")
    ? botRoute(route.params.name, "chat")
    : undefined

/**
 * Where an ask is answered: its bot, in the view picked for it (Chat or
 * Terminal), which the link leaves as picked; an agent's ask goes to that agent.
 */
export const askRoute = (ask: {
  readonly bot: string
  readonly agent?: { readonly page?: string | undefined } | undefined
}): AppRoute => {
  const page = ask.agent?.page
  if (ask.agent) {
    if (page?.startsWith("/bot/")) return botRoute(decodeURIComponent(page.slice("/bot/".length)))
    const id = page?.startsWith("/agent/") ? decodeURIComponent(page.slice("/agent/".length)) : ""
    return id === "" ? AppRoute.Agents() : agentRoute(id)
  }
  return botRoute(ask.bot)
}

/**
 * Where an old link now is: `/docs` in the Library, a settings section
 * folded into another; undefined for any other route.
 */
export const oldLinkOf = (route: AppRoute): AppRoute | undefined =>
  route._tag === "OldDocs"
    ? docsRoute
    : route._tag === "OldDoc"
      ? docRoute(route.params.id)
      : route._tag === "OldConnections"
        ? connectionsRow(route.params.row)
        : route._tag === "OldSettings"
          ? route.params.old === "alerts"
            ? settingsRoute("notifications")
            : route.params.old === "machines"
              ? settingsRoute("server", "machines")
              : connectionsRow(route.params.old)
          : undefined

/** Connections, at one of its tabs; at an app or a secret there. */
export const connectionsRoute = (tab: ConnectionsTab = "apps", at?: string): AppRoute =>
  at !== undefined && tab === "apps"
    ? AppRoute.ConnectionsApp({ params: { id: at } })
    : at !== undefined && tab === "secrets"
      ? AppRoute.ConnectionsSecret({ params: { name: at } })
      : tab === "apps"
        ? AppRoute.Connections()
        : AppRoute.ConnectionsAt({ params: { tab } })
export const gatewayRoute: AppRoute = AppRoute.ConnectionsGateway()
export const builtInRoute = (row: BuiltIn): AppRoute =>
  AppRoute.ConnectionsBuiltIn({ params: { row } })
/** Where a row of Connections is (settings/rows.ts), by its id; Apps for one there is none of. */
export const connectionsRow = (row: string): AppRoute =>
  row === "secrets" || row === "vaults"
    ? connectionsRoute("secrets")
    : row === "access" || row === "skills"
      ? connectionsRoute(row)
      : row === "clients"
        ? gatewayRoute
        : row === "shares"
          ? builtInRoute("cloudflare")
          : Schema.is(BuiltIn)(row)
            ? builtInRoute(row)
            : connectionsRoute()
/** Where a thing to set is. */
export const rowRoute = (under: SetUnder, row: string): AppRoute =>
  under === "connections" ? connectionsRow(row) : settingsRoute(under, row)

/** Settings; at a section; at one of its rows. */
export const settingsRoute = (section?: SettingsSection, row?: string): AppRoute =>
  section === undefined
    ? AppRoute.Settings()
    : row === undefined
      ? AppRoute.SettingsAt({ params: { section } })
      : AppRoute.SettingsRow({ params: { section, row } })

/** The printed href of a route, for links. */
export const href = (route: AppRoute): string => AppRoute.print(route)

/** Where the person is, as the rail and the tab bar mark it. */
export type Place =
  | { readonly kind: "now" }
  | { readonly kind: "docs" }
  | { readonly kind: "doc"; readonly id: string }
  /** A Library page: who opened it (an agent's id or `bot:<name>`), and its id there. */
  | { readonly kind: "page"; readonly owner: string; readonly id: string }
  | { readonly kind: "file" }
  | { readonly kind: "jobs"; readonly tab: Exclude<JobsTab, "webhooks"> }
  /** `at`: the webhook open, or none. */
  | { readonly kind: "webhooks"; readonly at: string | null }
  | { readonly kind: "job"; readonly name: string; readonly tab: JobPlace }
  | { readonly kind: "jobNew"; readonly starter: JobStarter }
  | { readonly kind: "run"; readonly id: string }
  | { readonly kind: "log" }
  | { readonly kind: "claude"; readonly chat: string; readonly thread: string }
  | { readonly kind: "agents" }
  | { readonly kind: "agent"; readonly id: string; readonly tab: AgentTab }
  | { readonly kind: "parked"; readonly id: number }
  | { readonly kind: "setup" }
  | { readonly kind: "bots" }
  | { readonly kind: "bot"; readonly name: string; readonly tab: BotTab }
  /** No section: a phone lists them, a desktop opens the first. */
  | {
      readonly kind: "settings"
      readonly section: SettingsSection | null
      readonly row: string | null
    }
  /** `at`: the app open, the secret searched for, or null. */
  | { readonly kind: "connections"; readonly tab: ConnectionsTab; readonly at: string | null }
  | { readonly kind: "connections"; readonly tab: "gateway"; readonly at: null }
  | { readonly kind: "connections"; readonly tab: "throne"; readonly at: BuiltIn }

export const placeOf = (route: AppRoute): Place => {
  switch (route._tag) {
    case "Docs":
    case "OldDocs":
      return { kind: "docs" }
    case "Doc":
    case "OldDoc":
      return { kind: "doc", id: route.params.id }
    case "LibraryPage":
      return { kind: "page", owner: route.params.owner, id: route.params.id }
    case "File":
      return { kind: "file" }
    case "Jobs":
    case "JobsPipelines":
      return { kind: "jobs", tab: "pipelines" }
    case "JobsScripts":
      return { kind: "jobs", tab: "jobs" }
    case "JobsRuns":
      return { kind: "jobs", tab: "runs" }
    case "JobsServices":
      return { kind: "jobs", tab: "services" }
    case "JobsTriggers":
      return { kind: "jobs", tab: "jobs" }
    case "JobNew":
      return { kind: "jobNew", starter: "blank" }
    case "JobNewFrom":
      return { kind: "jobNew", starter: route.params.starter }
    case "Job":
      return { kind: "job", name: route.params.name, tab: "home" }
    case "JobEdit":
      return { kind: "job", name: route.params.name, tab: "code" }
    case "JobAt":
      return { kind: "job", name: route.params.name, tab: route.params.tab }
    case "Run":
      return { kind: "run", id: route.params.id }
    case "Claude":
      return { kind: "claude", chat: "", thread: "" }
    case "ClaudeChat":
      return { kind: "claude", chat: route.params.chat, thread: "" }
    case "ClaudeThread":
      return { kind: "claude", chat: route.params.chat, thread: route.params.thread }
    case "Log":
      return { kind: "log" }
    case "Pushes":
    case "Webhooks":
      return { kind: "webhooks", at: null }
    case "Webhook":
      return { kind: "webhooks", at: route.params.id }
    case "Agents":
      return { kind: "agents" }
    case "Agent":
      return { kind: "agent", id: route.params.id, tab: "terminal" }
    case "AgentTab":
      return { kind: "agent", id: route.params.id, tab: route.params.tab }
    case "Parked":
      return { kind: "parked", id: Number(route.params.id) }
    case "Setup":
      return { kind: "setup" }
    case "Bots":
      return { kind: "bots" }
    case "Bot":
    case "BotChatLink":
      return { kind: "bot", name: route.params.name, tab: "chat" }
    case "BotTab": {
      const tab = route.params.tab
      return { kind: "bot", name: route.params.name, tab: tab === "threads" ? "chat" : tab }
    }
    case "Settings":
      return { kind: "settings", section: null, row: null }
    case "SettingsAt":
      return { kind: "settings", section: route.params.section, row: null }
    case "SettingsRow":
      return { kind: "settings", section: route.params.section, row: route.params.row }
    case "Connections":
      return { kind: "connections", tab: "apps", at: null }
    case "ConnectionsAt":
      return { kind: "connections", tab: route.params.tab, at: null }
    case "ConnectionsApp":
      return { kind: "connections", tab: "apps", at: route.params.id }
    case "ConnectionsSecret":
      return { kind: "connections", tab: "secrets", at: route.params.name }
    case "ConnectionsGateway":
      return { kind: "connections", tab: "gateway", at: null }
    case "ConnectionsBuiltIn":
      return { kind: "connections", tab: "throne", at: route.params.row }
    case "OldConnections":
    case "OldSettings":
      return placeOf(oldLinkOf(route) ?? nowRoute)
    default:
      return { kind: "now" }
  }
}

/** A route to something of another machine's: that machine, and where it is there. */
export const onOther = (
  route: AppRoute,
): { readonly machine: string; readonly to: string; readonly route: AppRoute } | undefined => {
  const params = (route as { readonly params?: Readonly<Record<string, string>> }).params
  for (const [name, value] of Object.entries(params ?? {})) {
    if (typeof value !== "string") continue
    const { machine, key: local } = keyOff(value)
    if (machine === undefined) continue
    const there = { ...route, params: { ...params, [name]: local } } as unknown as AppRoute
    return { machine, to: href(there), route: there }
  }
  return undefined
}
