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
