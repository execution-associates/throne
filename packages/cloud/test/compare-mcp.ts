// The link-browser journey compares the real local, relayed and cloud MCP catalogues.
import assert from "node:assert/strict"
import { mcpHeaders, modernParams } from "@throne/protocol"
import { as, begin, over } from "./running.ts"

/** Each missing local tool needs a reason tied to what the cloud machine runs. */
const absent = {
  "No host fleet or local listener to install or configure": `add_machine remove_machine get_server_settings set_server_settings connect_access get_access reconnect_access set_access_settings update_access check_setup_provider drop_setup_provider end_setup_step finish_machine_setup get_machine_setup remove_setup_provider run_setup_step set_setup_default start_first_agent use_setup_provider`,
  "No git checkout or host project roots": `branch_status get_changes get_project_roots list_branches set_project_roots trust_folder`,
  "No persistent host shell or command scheduler": `schedule_command list_commands get_command cancel_command`,
  "No installed agent CLI, mod or model gateway": `get_claude_api get_claude_updates get_credits get_mod_mirror model_gateway put_mod_commands put_mod_frame put_mod_pane restart_agent resume_agent set_claude_api update_claude_updates`,
  "No CLI profiles or subagent configuration": `delete_profile delete_subagent set_profile set_subagent set_subagent_provider update_models`,
  "No separate naming endpoint or repository prompt reader": `list_naming_models name_agent name_archived read_prompt test_naming update_naming`,
  "The cloud decision model comes from the deployment or the machine's model accounts": `change_decision_models get_decision_models set_decision_models test_decision_model`,
  "No external bot process, channels, bot users or local bot configuration": `check_bot_channels dismiss_bot_alert fix_bot_access fix_bot_people hold_bot invite_bot_person list_bot_connections list_bot_env list_bot_mcp_servers list_bot_people list_bot_skills release_bot remove_bot_env remove_bot_mcp_server remove_bot_person reveal_bot_env set_bot_alerts set_bot_env set_bot_mcp_server`,
  "No theme or skill directories on disk": `delete_theme get_theme get_theme_brief list_gateway_skills save_theme set_gateway_skill_roots`,
  "No host tap or vault CLI": `import_secrets link_vault list_link_vaults read_login sync_secret_links unlink_vault unmask_secret`,
  "No desktop session or coordinator process": `get_duet_session list_coordinators send_to_claude_project send_to_duet`,
  "Page sharing is served by the site": `list_shares share unshare`,
  "Only web push is available": `add_push_iphone`,
}
const params = modernParams({}, { name: "throne-e2e", version: "1" })
const response = await fetch(`${process.argv[2]}/mcp`, {
  method: "POST",
  headers: mcpHeaders("tools/list", params),
  body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params }),
})
const { result } = (await response.json()) as { result: { tools: Array<{ name: string }> } }
await begin({ SHELL: "/shell/1/" })
try {
  const cloud = (await as("account-tools").rpc("tools/list", {})).result.tools as Array<{
    name: string
  }>
  const names = new Set(cloud.map((one) => one.name))
  assert.deepEqual(
    result.tools
      .map((one) => one.name)
      .filter((name) => !names.has(name))
      .sort(),
    Object.values(absent)
      .flatMap((group) => group.split(/\s+/))
      .sort(),
  )
} finally {
  await over()
}
