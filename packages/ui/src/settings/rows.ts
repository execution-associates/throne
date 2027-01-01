// Every row of Settings, section by section: the one list the sections, the
// search in the header and the command palette are drawn from. `words` are the
// fields inside a row, by their labels, so searching for a field finds its row.
import { machines, offers, says } from "../machines/machines.ts"
import type { SettingsSection, SetUnder } from "../routes.ts"

export interface SettingsRow {
  readonly section: SetUnder
  readonly id: string
  readonly title: string
  readonly words: ReadonlyArray<string>
  /** Too big to open in place: it has a page of its own under its section. */
  readonly page?: true
  /** What only a throne on no machine has, which says so (`says`). */
  readonly needs?: string
}

export const settingsSections: ReadonlyArray<{
  readonly id: SettingsSection
  readonly label: string
}> = [
  { id: "appearance", label: "Appearance" },
  { id: "agents", label: "Agents" },
  { id: "models", label: "Models" },
  { id: "notifications", label: "Notifications" },
  { id: "server", label: "Server" },
]

const row = (
  section: SetUnder,
  id: string,
  title: string,
  words: ReadonlyArray<string>,
): SettingsRow => ({ section, id, title, words })
const page = (
  section: SetUnder,
  id: string,
  title: string,
  words: ReadonlyArray<string>,
): SettingsRow => ({ section, id, title, words, page: true })

const text = ["Font", "Size", "Weight", "Line height", "Letter spacing"]

export const settingsRows: ReadonlyArray<SettingsRow> = [
  row("appearance", "mode", "Mode", ["System, Light, Dark"]),
  page("appearance", "themes", "Themes", [
    "Light theme",
    "Dark theme",
    "New theme",
    "Import a theme",
    "Theme schema",
  ]),
  row("appearance", "background", "Background", [
    "Texture",
    "Backdrop",
    "Moving backdrop",
    "React to the cursor",
    "Surface opacity",
    "Text background",
    "Header and sidebar pattern",
    "Transparency",
    "Dimming",
  ]),
  row("appearance", "chat-text", "Chat text", [...text, "Line length"]),
  row("appearance", "terminal-text", "Terminal text", [...text, "Bold weight"]),
  row("appearance", "send", "Send with", ["Enter or ⌘/Ctrl+Enter"]),
  row("appearance", "shortcuts", "Keyboard shortcuts", ["Change, Remove, Reset"]),
  row("appearance", "claude-theme", "Claude Code theme", ["Follow throne, Set at launch"]),
  row("appearance", "codex-usage", "Show Codex usage", ["Footer"]),
  row("appearance", "exa-mark", "Show EXA wordmark", ["Footer", "Execution Associates"]),

  row("agents", "new", "New agents", [
    "Default agent",
    "Default machine",
    "Default view",
    "Throne's tools",
  ]),
  row("agents", "setup", "What agents run on", [
    "Claude, Codex, another provider",
    "Install",
    "Sign in",
  ]),
  {
    ...row("agents", "allowed-tools", "Ask before acting", [
      "Allowed tools",
      "Permissions",
      "Use without asking",
    ]),
    needs: "GET agents/allowed-tools",
  },
  row("agents", "repos", "Repo folders", ["Git repos directories"]),
  row("agents", "naming", "Naming", [
    "Auto-title new agents and terminals",
    "Endpoint",
    "API key",
    "Naming model",
    "Read prompts",
  ]),
  row("agents", "claude-chats", "Claude chats", ["Duet channels and projects in the sidebar"]),
  row("agents", "profiles", "Profiles", ["Auth token", "Main model", "More variables"]),
  row("agents", "subagents", "Subagents", ["Effort"]),
  row("agents", "updates", "Claude Code updates", ["Time of day", "Timezone"]),
  row("agents", "advanced", "Advanced", [
    "Start in a login shell",
    "Mod folder",
    "Administrator in chat",
  ]),

  row("models", "providers", "Providers", ["Add a provider"]),
  row("models", "claude-api", "Claude API", [
    "API key",
    "Admin API key",
    "Monthly grant",
    "Renews on day",
  ]),
  row("models", "decisions", "Decision models", [
    "Jev, Clef, Gemini Decision",
    "Add a decision model",
  ]),
  row("models", "fallbacks", "Fallbacks", ["Retries first", "Rest", "Afterwards"]),

  row("notifications", "devices", "Devices", ["Turn on for this browser", "Push key"]),
  row("notifications", "bots", "Bot alerts", [
    "Alert when a bot goes down or stops listening",
    "Push to your devices",
    "Push when a bot recovers too",
    "Default channels",
    "Down after (minutes)",
    "Up after (minutes)",
    "Remind every (minutes)",
    "Reminders at most",
    "Handle within (minutes)",
    "Link base",
    "Recent alerts",
  ]),
  row("notifications", "channels", "Alert channels", ["Webhook, Slack, Discord, heartbeat"]),
  row("notifications", "typing", "Typing into terminals", [
    "Type answers into terminals",
    "Type page events into terminals",
    "Page event quiet time (seconds)",
  ]),
  row("notifications", "advanced", "Advanced", [
    "Push contact",
    "APNs key",
    "APNs key id",
    "APNs team",
    "iPhone app bundle id",
    "Ask event log",
  ]),

  // Connections' own (connections/Connections.ts), which a search here finds too.
  page("connections", "gateway", "Apps", ["MCP servers", "MCP gateway", "Add app"]),
  page("connections", "secrets", "Secrets", ["Keys for agents, bots and jobs"]),
  page("connections", "vaults", "Linked vaults", ["1Password"]),
  page("connections", "access", "Access", ["Who gets which apps and skills"]),
  page("connections", "skills", "Skills", ["Skill folders"]),
  page("connections", "clients", "Gateway settings", [
    "Connect a client",
    "Code mode",
    "OAuth redirect base",
    "Client metadata URL",
  ]),
  {
    ...page("connections", "browser", "Your agents' browser", ["Forget sign-ins"]),
    needs: "GET browser",
  },
  {
    ...page("connections", "shared-pages", "Shared pages", ["Link", "End it"]),
    needs: "GET shared",
  },
  {
    ...page("connections", "own-chrome", "Your own Chrome", ["Extension"]),
    needs: "GET own-chrome",
  },
  page("connections", "calendar", "Calendar", ["CalDAV address", "Login"]),
  page("connections", "cloudflare", "Cloudflare", [
    "Sharing token",
    "Cloudflare API token",
    "Cloudflare account",
  ]),
  page("connections", "shares", "Shared Pages and Docs", ["Unshare"]),

  // Only on a page that can take in more machines (`shown` leaves it out elsewhere).
  row("server", "updates", "Throne updates", [
    "Version",
    "Automatic updates",
    "Check now",
    "Update now",
  ]),
  row("server", "beside", "Your machines", ["Add a machine", "Another Throne", "Main machine"]),
  row("server", "machines", "Machines", ["Add a machine", "ssh target"]),
  row("server", "owner", "Your name", ["First name"]),
  row("server", "remote", "Remote access", ["Public host name", "Set up with Cloudflare"]),
  row("server", "admins", "Admins", ["Who reaches everything"]),
  row("server", "process", "This process", ["Port", "Listeners"]),
  row("server", "logging", "Logging", ["Log level", "Debug"]),
  row("server", "advanced", "Advanced", [
    "Access team",
    "Application audiences",
    "Access listener port",
    "Service tokens",
    "Host names",
  ]),
  page("server", "log", "Log", [
    "Pushes, Messages, Tool calls",
    "MCP servers kept",
    "Kept out",
    "Tools kept by name only",
    "Bots that search all of it",
  ]),
  row("server", "export", "Export docs", ["Send to Duet"]),
]

/** A row by its section and id. */
export const settingsRowOf = (section: SetUnder, id: string): SettingsRow | undefined =>
  settingsRows.find((one) => one.section === section && one.id === id)

export const sectionLabel = (section: SetUnder): string =>
  section === "connections"
    ? "Connections"
    : (settingsSections.find((one) => one.id === section)?.label ?? section)

export interface FoundSetting {
  readonly row: SettingsRow
  /** The field inside the row that matched, by its label; null for the row itself. */
  readonly field: string | null
}

/** What a row sets, by the API that sets it, where a machine may lack it; the others are the page's. */
const sets: Readonly<Record<string, string>> = {
  "appearance/terminal-text": "POST terminals",
  "appearance/claude-theme": "PUT profiles/:name",
  "appearance/codex-usage": "PUT profiles/:name",
  "agents/new": "POST agents/defaults",
  "agents/setup": "GET setup",
  "agents/repos": "PUT projects/roots",
  "agents/naming": "PUT naming",
  "agents/profiles": "PUT profiles/:name",
  "agents/subagents": "PUT subagents/:name",
  "agents/updates": "PATCH claude-updates",
  "agents/advanced": "GET server-settings",
  "models/providers": "PUT providers",
  "models/claude-api": "PUT claude-api",
  "models/decisions": "PUT decision-models",
  "models/fallbacks": "PUT fallbacks",
  "notifications/devices": "POST push/devices",
  "notifications/bots": "POST bots",
  "notifications/channels": "POST alerts/channels",
  "notifications/typing": "GET server-settings",
  "notifications/advanced": "GET server-settings",
  "connections/gateway": "PUT gateway/servers/:id",
  "connections/access": "PUT gateway/servers/:id",
  "connections/skills": "PUT gateway/servers/:id",
  "connections/clients": "PUT gateway/servers/:id",
  "connections/secrets": "PUT secrets",
  "connections/vaults": "POST secrets/links",
  "connections/calendar": "PUT calendar",
  "connections/cloudflare": "GET server-settings",
  "connections/shares": "POST unshare",
  "server/machines": "POST machines",
  "server/remote": "GET server-settings",
  "server/admins": "GET server-settings",
  "server/process": "GET server-settings",
  "server/logging": "GET server-settings",
  "server/advanced": "GET server-settings",
  "server/log": "PUT log/settings",
}
/** Whether this page has the row: what the machine in front can't do has none. */
const has = ({ section, id, needs }: SettingsRow): boolean => {
  if (id === "beside" && machines() === undefined) return false
  if (needs !== undefined && !says(needs)) return false
  const what = sets[`${section}/${id}`]
  return what === undefined || offers(what)
}
/** The rows this page has. */
export const shown = (): ReadonlyArray<SettingsRow> => settingsRows.filter(has)
export const hasRow = (section: SetUnder, id: string): boolean =>
  shown().some((one) => one.section === section && one.id === id)
/** Whether this page has Connections: what the machine in front can do has something there. */
export const hasConnections = () => shown().some((one) => one.section === "connections")
/** The sections this page has: one without a row isn't there. */
export const shownSections = () =>
  settingsSections.filter(({ id }) => shown().some((one) => one.section === id))

/**
 * What a search finds: rows whose section and title hold every word, then the
 * fields that do. A row called Advanced is found by its fields alone.
 */
export const findSettings = (query: string): ReadonlyArray<FoundSetting> => {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  if (words.length === 0) return []
  const holds = (value: string) => words.every((word) => value.toLowerCase().includes(word))
  const all = shown()
  const rows = all
    .filter((one) =>
      one.id === "advanced" ? holds(one.title) : holds(`${sectionLabel(one.section)} ${one.title}`),
    )
    .map((one) => ({ row: one, field: null }))
  const fields = all.flatMap((one) => one.words.filter(holds).map((field) => ({ row: one, field })))
  return [...rows, ...fields]
}
