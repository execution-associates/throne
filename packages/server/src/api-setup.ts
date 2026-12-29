// Setting this machine up, as actions (setup/machine.ts does the work): the screens a fresh
// machine opens on, and Settings' way back to them.
import { Schema as S } from "effect"
import { action, type ThroneAction } from "./actions.ts"
import type { MachineSetup, StepId } from "./setup/machine.ts"

const optional = S.optionalKey
const Tool = S.Literals(["claude", "codex", "omp"])

export function setupActions(setup: MachineSetup): ReadonlyArray<ThroneAction> {
  return [
    action({
      name: "get_machine_setup",
      description:
        "What this machine's agents can run on: whether Claude Code, Codex CLI and Oh My Pi are installed and signed in (a state, never a login), the providers connected by address and key, the installs and sign-ins under way or failed, what new agents can start on and what they do, and which step of the setup the person is at. brief: only whether the setup is still needed, without asking the programs. fresh: ask them again.",
      method: "GET",
      path: "setup",
      input: S.Struct({ brief: optional(S.String), fresh: optional(S.String) }),
      run: ({ brief, fresh }) =>
        brief === "true" || brief === "1"
          ? setup.brief()
          : setup.view(fresh === "true" || fresh === "1"),
    }),
    action({
      name: "run_setup_step",
      description:
        "Install programs for the user agents run as, each with its vendor's own installer (install), start a program's own sign-in in a terminal for the person to finish (sign_in; omp's is its sign-in to a ChatGPT plan), or sign out of it (sign_out). An install or a sign-in runs on after this answers: get_machine_setup's steps follow it. Only when the person asked for it.",
      method: "POST",
      path: "setup/steps",
      input: S.Struct({
        step: S.Literals(["install", "sign_in", "sign_out"]),
        tools: S.Array(Tool),
      }),
      run: async ({ step, tools }) => {
        await setup.run(step, tools)
        return setup.view()
      },
    }),
    action({
      name: "end_setup_step",
      description:
        "Stop an install or a sign-in of the setup, or put away one that failed: its id from get_machine_setup, such as sign_in:claude.",
      method: "POST",
      path: "setup/steps/end",
      input: S.Struct({ id: S.String }),
      run: async ({ id }) => {
        await setup.end(id as StepId)
        return setup.view()
      },
    }),
    action({
      name: "check_setup_provider",
      description:
        "Ask an OpenAI-compatible API whether its address and the person's key work, before any of it is used. The key is kept sealed on this machine and never answered. An address on this machine or its network is asked only with local true: else `local` answers the address it leads to, for the person to confirm. changes names the provider being changed; an empty address keeps the one it has, and without a key its saved one is used, when the host is the same. For the person's own page: a key does not belong in a tool's call.",
      method: "POST",
      path: "setup/provider/check",
      input: S.Struct({
        baseUrl: S.String,
        key: S.String,
        local: optional(S.Boolean),
        changes: optional(S.NullOr(S.String)),
      }),
      run: async ({ baseUrl, key, local, changes }) => {
        const answer = await setup.check({
          baseUrl,
          key,
          local: local === true,
          ...(changes ? { changes } : {}),
        })
        return { ...answer, setup: await setup.view() }
      },
    }),
    action({
      name: "use_setup_provider",
      description:
        "Connect the provider check_setup_provider last found good, with this model (one it lists, or a typed name): one short message is sent to the model first. Oh My Pi gets it in its own models.yml and Claude Code through throne's model gateway.",
      method: "POST",
      path: "setup/provider",
      input: S.Struct({ model: S.String }),
      run: async ({ model }) => {
        await setup.use(model)
        return setup.view()
      },
    }),
    action({
      name: "drop_setup_provider",
      description: "Forget the provider that was checked and not used yet, and its key.",
      method: "POST",
      path: "setup/provider/drop",
      run: async () => {
        await setup.drop()
        return setup.view()
      },
    }),
    action({
      name: "remove_setup_provider",
      description:
        "Disconnect a provider that was connected in the setup: its key, its entry in Oh My Pi's models.yml and in the model gateway.",
      method: "DELETE",
      path: "setup/provider/:name",
      input: S.Struct({ name: S.String }),
      run: async ({ name }) => {
        await setup.remove(name)
        return setup.view()
      },
    }),
    action({
      name: "set_setup_default",
      description:
        "What new agents start on: one of get_machine_setup's options by its id. set_agent_defaults sets the same, and more.",
      method: "POST",
      path: "setup/default",
      input: S.Struct({ option: S.String }),
      run: async ({ option }) => {
        await setup.choose(option)
        return setup.view()
      },
    }),
    action({
      name: "start_first_agent",
      description:
        "Start an agent on what new agents use, in a folder on this machine or, without one, in a new empty folder, and end the setup. create_agent does the same with more to choose.",
      method: "POST",
      path: "setup/first-agent",
      input: S.Struct({ folder: S.String, prompt: S.String, screen: optional(S.String) }),
      run: (args) => setup.firstAgent(args),
    }),
    action({
      name: "finish_machine_setup",
      description:
        "Keep how far the person is in the setup: models (what agents run on), agent (the first one), or done, after which the app no longer opens on it.",
      method: "POST",
      path: "setup/at",
      input: S.Struct({ at: S.Literals(["models", "agent", "done"]) }),
      run: async ({ at }) => {
        await setup.finish(at)
        return setup.view()
      },
    }),
  ]
}
