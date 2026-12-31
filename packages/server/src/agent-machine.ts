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

// The installer grants exactly this invocation. The launcher clears the
// environment before it evaluates the command, including on older installs.
export const agentLauncher = "/usr/bin/sudo -n -u agents -H /usr/local/bin/throne-as-agents"
export const agentHome = "/home/agents"

// The launcher is logged by sudo. Pass the command and values on the pipe,
// preserving trailing newlines through shell command substitution. The work
// user changes directory and owns the supervisor that watches for EOF.
const receive = `
read_value() {
  IFS= read -r line || exit 1
  value=$(printf %s "$line" | /usr/bin/base64 -d && printf .) || exit 1
  value=\${value%.}
}
read_value
cd "$value" || exit 1
read_value
set -- "$value"
while true; do
  read_value
  [ -n "$value" ] || break
  set -- "$@" "$value"
done
apply_env() {
  shift
  while [ "$#" -gt 0 ]; do
    export "$1" || exit 1
    shift
  done
}
IFS= read -r start || exit 1
apply_env "$@"
`
export function supervisedWork(
  supervisor: string,
  command: string,
  cwd: string,
  env: Readonly<Record<string, string>> = {},
  machine = agentMachine,
) {
  if (!machine)
    return {
      argv: ["/bin/sh", "-c", "read -r start || exit 1\n" + supervisor, "throne", command],
      cwd,
      start: "start\n",
    }
  const entries = Object.entries(env)
  if (entries.some(([key]) => !/^[a-zA-Z_][a-zA-Z_0-9]*$/.test(key)))
    throw new Error("Invalid work environment")
  const fields = [cwd, command, ...entries.map(([key, value]) => `${key}=${value}`), ""]
  return {
    argv: [...agentLauncher.split(" "), receive + supervisor],
    cwd: "/",
    start: fields.map((value) => Buffer.from(value).toString("base64") + "\n").join("") + "start\n",
  }
}
