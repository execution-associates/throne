// In the place of the server's sdk/agents.ts, for agents that run in the machine's own object and not
// as a program in a folder: what throne's actions ask of an SDK agent goes to turns.ts.
import type { SdkSpec, SdkState } from "../../../server/src/sdk/runner.ts"

export interface SdkAgents {
  /** Keeps what a new one starts from until its terminal is made (core.ts). */
  prepare(id: string, spec: SdkSpec): void
  state(id: string): SdkState | undefined
  spec(id: string): SdkSpec | undefined
  say(id: string, text: string): Promise<void>
  interrupt(id: string): Promise<void>
  events(id: string, after: number): SdkEvents
}
export interface SdkEvents {
  readonly events: ReadonlyArray<unknown>
  readonly next: number
}
export class SdkUnreachable extends Error {}

let agents: SdkAgents | undefined
/** The machine's own: it is alone in its isolate. */
export const runOn = (one: SdkAgents): void => {
  agents = one
}
const here = (): SdkAgents => {
  if (!agents) throw new SdkUnreachable("the agents are not running yet")
  return agents
}

/** There is none: nothing is found in it. */
export const sdkRoot = (): string => "/sdk"
export const newSdkId = (): string => crypto.randomUUID().replaceAll("-", "").slice(0, 16)

export async function prepareSdkAgent(id: string, spec: SdkSpec): Promise<string> {
  here().prepare(id, spec)
  return id
}
export const sdkState = async (id: string) => here().state(id)
export const sdkSpec = async (id: string) => here().spec(id)
export const readSdkEvents = async (id: string, after: number) => here().events(id, after)

export const sendSdk = (
  id: string,
  command: { readonly type: "user"; readonly text: string } | { readonly type: "interrupt" },
): Promise<void> => (command.type === "user" ? here().say(id, command.text) : here().interrupt(id))
