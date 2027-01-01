// What the app may ask of this throne over the link: a list, and everything else refused.
//
// Each action of throne's is `open` or refused with a reason, and so is each route that is no
// action. One that is in neither list is refused, and a test fails on it, so a new one is never
// reachable from another machine by accident. The reasons are for the reader: no secret's value,
// nothing about who reaches throne, no new machine or device, and no software changes through an HTTP
// request. A browser proves an update separately with the owner's passkey (session.ts).
import { apiSegments, matchAction, type Method, type ThroneAction } from "../actions.ts"

/**
 * A refusal's reason, `open`, or `guests`: open to somebody else than the owner alone, and refused
 * to the owner as deciding where throne's data goes. It is for their own devices, which the action
 * holds them to.
 */
export type LinkAccess = "open" | "guests" | Refusal
export type Refusal =
  /** It answers with a secret's value, or sets one. */
  | "secret"
  /** It decides who or what reaches throne, or where its data goes. */
  | "trust"
  /** It sets throne up, which is done at the machine's own page for now. */
  | "setup"
  /** It changes what software runs here. */
  | "updates"
  /** It is an agent's, a mod's or a job's own side of throne, never a page's. */
  | "agents"
  /** The link carries the same in a way of its own. */
  | "carried"
  /** Nobody has decided that it belongs on the link. */
  | "undecided"

const open = "open" as const

export const linkAccess: Readonly<Record<string, LinkAccess>> = {
  // Now.
  get_calendar: open,
  get_next_meeting: open,
  // Docs and the Library.
  list_docs: open,
  create_doc: open,
  read_doc: open,
  update_doc: open,
  delete_doc: open,
  archive_doc: open,
  unarchive_doc: open,
  pin_doc: open,
  list_doc_history: open,
  restore_doc: open,
  list_pages: open,
  reopen_page: open,
  pin_page: open,
  remove_page: open,
  // Agents and terminals.
  get_fleet: open,
  list_agents: open,
  create_agent: open,
  send_agent: open,
  read_agent: open,
  read_prompt: open,
  wait_agent: open,
  delete_agent: open,
  get_agent: open,
  list_projects: open,
  list_branches: open,
  branch_status: open,
  list_harnesses: open,
  list_omp_models: open,
  list_hosts: open,
  list_repos: open,
  get_agent_defaults: open,
  set_agent_defaults: open,
  archive_agent: open,
  resume_agent: open,
  restart_agent: open,
  rename_agent: open,
  move_agent: open,
  name_agent: open,
  list_archived: open,
  resume_archived: open,
  rename_archived: open,
  name_archived: open,
  forget_archived: open,
  read_archived_transcript: open,
  read_transcript: open,
  read_sdk_stream: open,
  get_remote_control: open,
  list_remote_controls: open,
  list_mod_panes: open,
  start_terminal: open,
  list_terminals: open,
  read_terminal: open,
  send_terminal: open,
  send_terminal_keys: open,
  close_terminal: open,
  interrupt_terminal: open,
  queue_message: open,
  unqueue_message: open,
  answer_permission: open,
  press_dialog_key: open,
  answer_question: open,
  answer_questions: open,
  trust_folder: open,
  get_changes: open,
  list_seen: open,
  mark_seen: open,
  list_pins: open,
  pin_agent: open,
  pin_bot: open,
  reorder_pins: open,
  list_files: open,
  find_path: open,
  read_file: open,
  write_file: open,
  open_file: open,
  // Setting the machine up: its agents' programs and what they run on. A key goes in and is
  // never answered, and what is installed comes from its vendor's own address, never the page's.
  get_machine_setup: open,
  run_setup_step: open,
  end_setup_step: open,
  check_setup_provider: open,
  use_setup_provider: open,
  drop_setup_provider: open,
  remove_setup_provider: open,
  set_setup_default: open,
  start_first_agent: open,
  finish_machine_setup: open,
  // Bots, apart from what they hold.
  list_bots: open,
  get_bot: open,
  start_bot: open,
  stop_bot: open,
  restart_bot: open,
  hold_bot: open,
  release_bot: open,
  check_bot_channels: open,
  list_bot_alerts: open,
  dismiss_bot_alert: open,
  list_bot_skills: open,
  send_bot: open,
  read_bot_chat: open,
  answer_bot: open,
  // Jobs, to see and to run; what they are made of is changed at the machine.
  list_jobs: open,
  get_job: open,
  run_job: open,
  list_runs: open,
  get_run: open,
  read_run_log: open,
  cancel_run: open,
  retry_run: open,
  get_pipeline: open,
  hold_pipeline: open,
  release_pipeline: open,
  watch_pipeline: open,
  list_job_alerts: open,
  list_bot_jobs: open,
  preview_bot_job_schedule: open,
  list_job_revisions: open,
  // What the page wears and remembers.
  get_appearance: open,
  update_appearance: open,
  report_scheme: open,
  report_modal: open,
  get_theme_schema: open,
  list_themes: open,
  get_theme: open,
  get_theme_brief: open,
  save_theme: open,
  delete_theme: open,
  get_ui_state: open,
  update_ui_state: open,
  get_usage: open,
  get_credits: open,
  get_models: open,
  list_providers: open,
  list_profiles: open,
  get_fallbacks: open,
  list_subagents: open,
  get_naming: open,
  get_project_roots: open,
  get_decision_models: open,
  get_alert_settings: open,
  list_alert_channels: open,
  get_push: open,
  list_machines: open,
  list_coordinators: open,
  get_duet_session: open,
  list_claude_sessions: open,
  read_claude_session: open,
  search_log: open,
  read_log: open,
  whoami: open,

  // A secret's value, a login, or a setting that holds one.
  list_secrets: "secret",
  search_secrets: "secret",
  read_secret: "secret",
  unmask_secret: "secret",
  read_login: "secret",
  set_secret: "secret",
  remove_secret: "secret",
  import_secrets: "secret",
  list_secret_links: "secret",
  list_link_vaults: "secret",
  link_vault: "secret",
  unlink_vault: "secret",
  sync_secret_links: "secret",
  list_bot_env: "secret",
  reveal_bot_env: "secret",
  set_bot_env: "secret",
  remove_bot_env: "secret",
  get_claude_api: "secret",
  set_claude_api: "secret",
  set_profile: "secret",
  delete_profile: "secret",
  update_providers: "secret",
  probe_provider_models: "secret",
  set_subagent_provider: "secret",
  export_docs: "secret",
  rotate_push_secret: "secret",
  rotate_webhook: "secret",
  create_push: "secret",
  // Who and what reaches throne, and where its data goes.
  get_access: "trust",
  update_access: "trust",
  reconnect_access: "trust",
  set_access_settings: "trust",
  connect_access: "trust",
  get_server_settings: "trust",
  set_server_settings: "trust",
  add_machine: "trust",
  remove_machine: "trust",
  invite_bot_person: "trust",
  list_bot_people: "trust",
  remove_bot_person: "trust",
  fix_bot_people: "trust",
  fix_bot_access: "trust",
  connect_bot: "trust",
  create_bot: "trust",
  update_bot: "trust",
  delete_bot: "trust",
  list_bot_mcp_servers: "trust",
  list_bot_connections: "trust",
  set_bot_mcp_server: "trust",
  remove_bot_mcp_server: "trust",
  list_gateway_servers: "trust",
  get_gateway_server: "trust",
  set_gateway_server: "trust",
  remove_gateway_server: "trust",
  detect_gateway_auth: "trust",
  connect_gateway_server: "trust",
  complete_gateway_server: "trust",
  disconnect_gateway_server: "trust",
  refresh_gateway_server: "trust",
  list_gateway_tools: "trust",
  call_gateway_tool: "trust",
  read_gateway_resource: "trust",
  get_gateway_prompt: "trust",
  list_gateway_skills: "trust",
  set_gateway_skill_roots: "trust",
  get_gateway_settings: "trust",
  check_gateway_client_metadata: "trust",
  set_gateway_settings: "trust",
  set_gateway_principal: "trust",
  get_gateway_access: "trust",
  list_gateway_grants: "trust",
  set_gateway_grant: "trust",
  remove_gateway_grant: "trust",
  set_mcp_event_policy: "trust",
  get_mcp_event_servers: "trust",
  set_mcp_event_server: "trust",
  create_alert_channel: "trust",
  update_alert_channel: "trust",
  delete_alert_channel: "trust",
  test_alert_channel: "trust",
  test_alert_draft: "trust",
  share: "trust",
  unshare: "trust",
  list_shares: "trust",
  get_quiet_hours: open,
  set_quiet_hours: open,
  add_push_device: "guests",
  add_push_iphone: "guests",
  remove_push_device: "guests",
  test_push_device: "trust",
  update_push_source: "trust",
  delete_push_source: "trust",
  update_push_route: "trust",
  delete_push_route: "trust",
  add_trigger: "trust",
  update_trigger: "trust",
  remove_trigger: "trust",
  list_pushes: "trust",
  list_webhooks: "trust",
  list_webhook_log: "trust",
  test_push: "trust",
  test_webhook: "trust",
  list_push_deliveries: "trust",
  retry_push_delivery: "trust",
  // How throne is set up.
  save_jobs: "setup",
  restart_service: "setup",
  create_bot_job: "setup",
  update_bot_job: "setup",
  delete_bot_job: "setup",
  run_bot_job: "setup",
  model_gateway: "setup",
  set_calendar: "setup",
  set_decision_models: "setup",
  change_decision_models: "setup",
  test_decision_model: "setup",
  get_log_settings: "setup",
  set_log_settings: "setup",
  delete_log_entries: "setup",
  set_bot_alerts: "setup",
  update_alert_settings: "setup",
  create_job: "setup",
  update_job: "setup",
  delete_job: "setup",
  restore_job_revision: "setup",
  send_run_event: "setup",
  add_job_alert: "setup",
  remove_job_alert: "setup",
  list_naming_models: "setup",
  test_naming: "setup",
  update_naming: "setup",
  update_models: "setup",
  set_model_available: "setup",
  refresh_provider_models: "setup",
  set_fallbacks: "setup",
  set_subagent: "setup",
  delete_subagent: "setup",
  set_project_roots: "setup",
  set_push_kinds: "setup",
  send_to_duet: "setup",
  send_to_claude_project: "setup",
  send_to_claude_session: "setup",
  // What software runs here.
  get_claude_updates: "updates",
  update_claude_updates: "updates",
  // The agents' side.
  list_mcp_events: "agents",
  subscribe_mcp_event: "agents",
  list_mcp_event_subscriptions: "agents",
  unsubscribe_mcp_event: "agents",
  read_mcp_event: "agents",
  decide: "agents",
  get_replies: "agents",
  notify: "agents",
  get_settings: "agents",
  update_settings: "agents",
  put_mod_pane: "agents",
  put_mod_frame: "agents",
  put_mod_commands: "agents",
  get_mod_mirror: "agents",
  reply_message: "agents",
  open_page: "agents",
  send_page: "agents",
  page_state: "agents",
  page_events: "agents",
}

interface Special {
  /** HEAD only where the page asks with it: it is served as itself, never as a GET. */
  readonly method: Method | "HEAD"
  /** Below /api/; `:name` is any one segment, and a last `*` the rest. */
  readonly path: string
}
const on = (path: string, ...methods: Special["method"][]): ReadonlyArray<Special> =>
  methods.map((method) => ({ method, path }))

/** Routes that are no action of throne's (`notActions`, and chat's own table). */
export const linkRoutes: ReadonlyArray<Special> = [
  ...on("files/opened", "GET"),
  ...on("themes/stream", "GET"),
  ...on("throne-updates", "GET"),
  ...on("file/raw", "GET"),
  ...on("jobs/:name/ui", "GET"),
  ...on("page-pictures/*", "GET"),
  ...on("pages/viewer", "GET"),
  ...on("pages/:page/:id", "GET", "HEAD"),
  ...on("pages/:page/:id/events", "POST"),
  ...on("pages/:page/:id/state", "POST"),
  ...on("pages/:page/:id/receipt", "POST"),
  ...on("paste-file", "POST"),
  ...on("paste-file/uploads", "POST"),
  ...on("paste-file/uploads/:id", "PUT", "DELETE"),
  ...on("paste-file/uploads/:id/finish", "POST"),
  ...on("draft/:terminal", "POST"),
  ...on("terminals/:address/transcript/image", "GET"),
  ...on("parked/:id/transcript/image", "GET"),
  ...on("bots/:name/avatar", "GET"),
  // The person's side of the agents' asks: never the wait, the hook or the asking.
  ...on("agent-asks", "GET"),
  ...on("agent-asks/viewed", "POST"),
  ...on("agent-asks/answers", "POST"),
  ...on("agent-asks/:id/answer", "POST"),
  ...on("agent-asks/:id/drop", "POST"),
  ...on("agent-asks/:id/reopen", "POST"),
  // Duet channels and Claude projects, as the person.
  ...on("claude-chats", "GET"),
  ...on("claude-chats/*", "GET", "POST"),
  // Chats with bots, as the person.
  ...on("chat/stream", "GET"),
  ...on("chat/attachments", "POST"),
  ...on("chat/attachments/:id", "GET", "DELETE"),
  ...on("chat/me", "GET"),
  ...on("chat/me/settings", "PUT"),
  ...on("chat/bots", "GET"),
  ...on("chat/bots/:bot", "PATCH"),
  ...on("chat/bots/:bot/messages", "GET", "POST"),
  ...on("chat/asks", "GET"),
  ...on("chat/asks/:ask", "GET"),
  ...on("chat/asks/:ask/answer", "POST"),
  ...on("chat/asks/:ask/drop", "POST"),
  ...on("chat/asks/:ask/reopen", "POST"),
]

/** The rest of `notActions` and of chat's table, each refused for its reason. */
export const refusedRoutes: Readonly<Record<string, Refusal>> = {
  shares: "trust",
  cloudflare: "trust",
  mic: "agents",
  "job-sdk": "agents",
  "chat-queue/mine/take": "agents",
  "chat-queue/mine/turn": "agents",
  "secrets/values": "secret",
  "chat/push/key": "trust",
  "chat/push/subscription": "trust",
}

const special = (method: string, segments: ReadonlyArray<string>) =>
  linkRoutes.some((one) => {
    if (one.method !== method) return false
    const want = one.path.split("/")
    const rest = want.at(-1) === "*"
    if (rest ? segments.length < want.length : segments.length !== want.length) return false
    return want.every(
      (part, at) =>
        (rest && at === want.length - 1) || part.startsWith(":") || part === segments[at],
    )
  })

export type Decision =
  | { readonly ok: true; readonly url: URL; readonly action?: string }
  | { readonly ok: false; readonly why: Refusal | "unknown" }

const refused = (why: Refusal | "unknown"): Decision => ({ ok: false, why })

/** Throne's sockets that the app may open, and why any other may not be. */
export const linkSockets: Readonly<Record<string, LinkAccess>> = {
  "/ws/term": open,
  "/ws/mods": open,
  "/ws/docs/:doc": open,
  // The page's streams all over one socket: over the link each is a channel of its own.
  "/ws/live": "carried",
}

/** Whether an address is one of them. */
export const linkSocket = (url: URL): boolean =>
  Object.entries(linkSockets).some(
    ([pattern, access]) =>
      access === open &&
      new RegExp(`^${pattern.replaceAll(/:\w+/g, "[\\w-]+")}$`).test(url.pathname),
  )

const base = "https://throne"

/**
 * Whether the app may ask for this. What is decided on is what is served: the address is read
 * once, into its segments, and written out again from them.
 */
export const decide = (
  method: string,
  address: string,
  actions: ReadonlyArray<ThroneAction>,
  /** Whether it is somebody else than the owner who asks. */
  guest = false,
): Decision => {
  let given: URL
  try {
    given = new URL(address, base)
  } catch {
    return refused("unknown")
  }
  if (given.origin !== base || !address.startsWith("/")) return refused("unknown")
  const segments = apiSegments(given.pathname)
  if (!segments || segments.length === 0 || segments.some((one) => one === "." || one === ".."))
    return refused("unknown")
  const url = new URL(base)
  url.pathname = `/api/${segments.map(encodeURIComponent).join("/")}`
  url.search = given.search
  // Throne's own routes come before its actions in one place: an agent's own queue.
  const why = refusedRoutes[segments.join("/")] ?? refusedRoutes[segments[0]!]
  if (why) return refused(why)
  if (method === "POST" && segments[0] === "throne-updates") return refused("updates")
  if (special(method, segments)) return { ok: true, url }
  const found = matchAction(actions, method, segments)
  if (!found) return refused("unknown")
  const access = linkAccess[found.action.name] ?? "undecided"
  if (access === open || (access === "guests" && guest))
    return { ok: true, url, action: found.action.name }
  return refused(access === "guests" ? "trust" : access)
}

/** Throne's actions that nobody has decided on. */
export const undecided = (names: ReadonlyArray<string>): ReadonlyArray<string> =>
  names.filter((name) => linkAccess[name] === undefined)
