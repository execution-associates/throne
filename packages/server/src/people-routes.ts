// What somebody who was let in may ask for here: every action, route and socket by name, and what is in
// none of these lists is refused to them. The owner is asked nothing of this.
//
// `everybody`: it is the machine's, and they do with it as the owner does. `later`: it is one person's
// own, or of a computer of theirs, and there is only the owner's as yet: theirs would be written over it.
// Inviting and removing people, the machine's name and end, its plan and its times are no action of
// throne's: they are the door's (packages/link, the site), which has the list.
import { atTheDoor } from "./people.ts"

export type Whose = "everybody" | "later"
const words = (text: string) => text.split(/\s+/).filter(Boolean)
const table = (lists: Readonly<Record<Whose, ReadonlyArray<string>>>) =>
  new Map(
    (["everybody", "later"] as const).flatMap((whose) =>
      lists[whose].map((one) => [one, whose] as const),
    ),
  )

/** By name. A tool has the name of its action. */
export const actionsHere = table({
  everybody: words(`
  add_job_alert add_machine add_trigger answer_permission answer_question answer_questions
  archive_agent archive_doc branch_status call_gateway_tool cancel_run change_decision_models
  check_bot_channels check_gateway_client_metadata check_setup_provider close_terminal
  complete_gateway_server connect_access connect_bot connect_gateway_server create_agent
  create_alert_channel create_bot create_bot_job create_doc create_job create_push decide
  delete_agent delete_alert_channel delete_bot delete_bot_job delete_doc delete_file delete_job
  delete_log_entries delete_profile delete_push_route delete_push_source delete_subagent
  delete_theme detect_gateway_auth disconnect_gateway_server dismiss_bot_alert drop_setup_provider
  end_setup_step export_docs find_path finish_machine_setup fix_bot_access fix_bot_people
  forget_archived get_access get_agent get_agent_defaults get_alert_settings get_allowed_tools
  get_bot get_calendar get_changes get_claude_api get_claude_updates get_credits
  get_decision_models get_fallbacks get_fleet get_gateway_access
  get_gateway_prompt get_gateway_server get_gateway_settings get_job get_log_settings
  get_machine_setup get_mcp_event_servers get_mod_mirror get_models get_naming get_next_meeting
  get_pipeline get_project_roots get_remote_control get_replies get_run get_server_settings
  get_settings get_theme get_theme_brief get_theme_schema get_usage hold_bot hold_pipeline
  import_secrets interrupt_terminal invite_bot_person link_vault list_agents list_alert_channels
  list_archived list_bot_alerts list_bot_connections list_bot_env list_bot_jobs
  list_bot_mcp_servers list_bot_people list_bot_skills list_bots list_branches
  list_doc_history list_docs list_files list_gateway_grants list_gateway_servers
  list_gateway_skills list_gateway_tools list_harnesses list_hosts list_job_alerts
  list_job_revisions list_jobs list_link_vaults list_machines list_mcp_event_subscriptions
  list_mcp_events list_mod_panes list_naming_models list_omp_models list_pages list_profiles
  list_projects list_providers list_push_deliveries list_pushes list_remote_controls list_repos
  list_runs list_secret_links list_secrets list_shared_pages list_shares list_subagents list_terminals list_themes
  list_webhook_log list_webhooks model_gateway move_agent name_agent name_archived notify
  open_file open_page page_events page_state pin_doc pin_page press_dialog_key
  preview_bot_job_schedule probe_provider_models put_mod_commands put_mod_frame put_mod_pane
  queue_message read_agent read_archived_transcript read_doc read_file read_gateway_resource
  read_log read_login read_mcp_event read_prompt read_run_log read_sdk_stream read_secret
  read_terminal read_transcript reconnect_access refresh_gateway_server refresh_provider_models
  release_bot release_pipeline remove_bot_env remove_bot_mcp_server remove_bot_person
  remove_gateway_grant remove_gateway_server remove_job_alert remove_machine remove_page
  remove_secret remove_setup_provider remove_trigger rename_agent rename_archived reopen_page
  reply_message restart_agent restart_bot restart_service restore_doc restore_job_revision
  resume_agent resume_archived retry_push_delivery retry_run reveal_bot_env rotate_push_secret
  rotate_webhook run_bot_job run_job run_setup_step save_jobs save_theme search_log search_secrets
  send_agent send_page send_run_event send_terminal send_terminal_keys send_to_claude_project
  send_to_duet set_access_settings set_agent_defaults set_agent_effort set_allowed_tools set_bot_alerts set_bot_env
  set_bot_mcp_server set_calendar set_claude_api set_decision_models set_fallbacks
  set_gateway_grant set_gateway_principal set_gateway_server set_gateway_settings
  set_gateway_skill_roots set_log_settings set_mcp_event_policy set_mcp_event_server
  set_model_available set_profile set_project_roots set_secret set_server_settings
  set_setup_default set_subagent set_subagent_provider share share_page end_shared_page start_bot start_first_agent
  start_terminal stop_bot subscribe_mcp_event sync_secret_links test_alert_channel
  test_alert_draft test_decision_model test_naming test_push test_webhook trust_folder
  unarchive_doc unlink_vault unmask_secret unqueue_message unshare unsubscribe_mcp_event
  update_access update_alert_channel update_alert_settings update_bot update_bot_job
  update_claude_updates update_doc update_job update_models update_naming update_providers
  update_push_route update_push_source update_settings update_trigger use_setup_provider
  wait_agent watch_pipeline whoami write_file
  get_appearance update_appearance report_scheme report_modal get_ui_state update_ui_state list_seen mark_seen list_pins
  pin_agent pin_bot reorder_pins get_push set_push_kinds add_push_device add_push_iphone remove_push_device test_push_device
  send_bot read_bot_chat answer_bot get_quiet_hours set_quiet_hours
`),
  later: words(
    `get_duet_session list_claude_sessions list_coordinators read_claude_session send_to_claude_session`,
  ),
})

/**
 * MCP's tools that are no action, by name. The app's two are for who is behind Access.
 */
export const toolsHere = table({
  everybody: words(`
  ask_user get_ask withdraw_ask list_my_asks agent_ask_list agent_ask_answer agent_ask_drop
  agent_ask_reopen schedule_command list_commands get_command cancel_command model_gateway
  inbox inbox_answer inbox_drop inbox_reopen
`),
  later: words(`open_throne throne_app find_tools run_code web_fetch`),
})

/** Routes that are no action, as they are registered (http.ts), on a machine of one's own and in the cloud. */
export const routesHere = table({
  everybody: words(`
  /* /api /api/* /mcp /gw /gw/* /llm /llm/*
  /api/fleet /api/files/opened /api/themes/stream /api/throne-updates /api/offers /api/file/raw /api/paste-file /api/paste-file/*
  /api/jobs/:name/ui /api/job-sdk/* /api/bots/:name/avatar /api/pages /api/pages/* /api/page-pictures/*
  /page-files/* /api/agent-asks/* /api/chat-queue/mine/take /api/chat-queue/mine/turn
  /api/terminals/:address/transcript/image /api/parked/:id/transcript/image
  /api/secrets/values /api/secrets/import /api/secrets/links /api/secrets/links/* /api/secrets/login
  /api/secrets/unmask /api/shares /api/shared/page /api/cloudflare /api/browser /api/browser/forget
  /api/chat/* /api/push/apns
  /hooks/in/* /hooks/in/:source /hooks/jobs/* /hooks/jobs/:trigger /hooks/mcp-events/* /hooks/mcp-events/:route
  /bot-mcp /bot/v1/* /hooks/bots/*
`),
  later: words(
    `/api/claude-chats /api/claude-chats/* /api/draft /api/draft/* /api/shell /api/own-chrome /api/own-chrome/waits/:id /api/mic`,
  ),
})

export const socketsHere = table({
  everybody: words(`/ws/live /ws/term /ws/mods /ws/docs /ws/fleet /ws/opened`),
  later: words(`/ws/chat /ws/shell /ws/net /ws/relay /ws/browser /ws/own-chrome`),
})

/** The actions that change who has access to the machine, or how one gets to it. */
export const changesAccess: ReadonlySet<string> = new Set(
  words(`
  invite_bot_person remove_bot_person fix_bot_people fix_bot_access update_access set_access_settings
  connect_access reconnect_access
`),
)

/** Why whoever is at the door may not, in words for them; undefined where they may. */
export const refusedHere = (list: ReadonlyMap<string, Whose>, name: string): string | undefined =>
  atTheDoor().owner || list.get(name) === "everybody"
    ? undefined
    : "Only the owner of this machine has this so far."

/** A tool, refused by its name to whoever it is not for, whether it is an action's or its own. */
export const guarded = <T extends { readonly name: string; readonly run: (...args: any[]) => any }>(
  tool: T,
): T => ({
  ...tool,
  run: async (...args: any[]) => {
    const no = refusedHere(actionsHere.has(tool.name) ? actionsHere : toolsHere, tool.name)
    if (no) throw new Error(no)
    return tool.run(...args)
  },
})

/** The socket's own path, whatever comes behind it: a doc's id, a network's place. */
export const socketPath = (pathname: string): string =>
  /^\/ws\/[\w-]+/.exec(pathname)?.[0] ?? pathname
