// Only the fresh two-user install supplies this name. Its core reaches the
// agents' core via a root-owned launcher. A missing core must fail closed.
export const agentMachine = process.env.THRONE_AGENT_MACHINE || null
export const isAgentMachine = (machine: string | null) =>
  agentMachine !== null && machine === agentMachine

export function workParams(
  method: string,
  params: Record<string, unknown>,
  machine = agentMachine,
) {
  if (
    !machine ||
    params.on ||
    !(method === "machine.exec" || method === "terminal.run" || method.startsWith("file."))
  )
    return params
  return { ...params, on: machine }
}

// The installer grants exactly this invocation and clears the service environment.
export const agentLauncher = "/usr/bin/sudo -n -u agents -H /usr/local/bin/throne-as-agents"
export const agentHome = "/home/agents"

// Only a person at the keyboard may write into a service-account terminal.
export function localWrite(
  method: string,
  params: Record<string, unknown>,
  person: boolean,
  machine = agentMachine,
) {
  return (
    !!machine &&
    !person &&
    [
      "terminal.send",
      "terminal.attach",
      "terminal.keys",
      "terminal.interrupt",
      "terminal.kill",
      "terminal.rm",
      "terminal.label",
    ].includes(method) &&
    !String(params.terminal ?? "").includes("/")
  )
}

// The launcher is logged by sudo. Pass the program and its environment on
// the pipe. A line after startup is a signal or an MCP JSON-RPC object.
export function agentWork(
  argv: string[],
  cwd: string,
  env: Readonly<Record<string, string>>,
  stdio = false,
) {
  return {
    argv: [...agentLauncher.split(" "), "exec /usr/local/bin/throne supervise-work"],
    cwd: "/",
    start: JSON.stringify({ argv, cwd, env, stdio }) + "\n",
  }
}
export function supervisedWork(
  supervisor: string,
  command: string,
  cwd: string,
  env: Readonly<Record<string, string>> = {},
  machine = agentMachine,
) {
  if (machine) return agentWork(["/bin/sh", "-c", command], cwd, env)
  return {
    argv: ["/bin/sh", "-c", "read -r start || exit 1\n" + supervisor, "throne", command],
    cwd,
    start: "start\n",
  }
}
export function signalWork(stdin: Bun.FileSink, signal: "SIGTERM" | "SIGKILL") {
  try {
    stdin.write(signal + "\n")
    void stdin.flush()
    if (signal === "SIGKILL") stdin.end()
  } catch {
    /* Already gone. */
  }
}
