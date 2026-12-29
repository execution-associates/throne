// What the tests of the cloud's agents do in many words: make one, wait for it, answer it.
import { as, printed } from "./running.ts"
import type { Step } from "./outside.ts"

export type Who = ReturnType<typeof as>

export const until = async <A>(
  look: () => Promise<A | undefined | false>,
  ms = 20_000,
): Promise<A> => {
  for (const over = Date.now() + ms; ; await Bun.sleep(40)) {
    const found = await look().catch(() => undefined)
    if (found) return found
    if (Date.now() > over) throw new Error(`not in time: ${printed().slice(-3000)}`)
  }
}
export const fleet = async (who: Who) =>
  (await who.ask("GET", "/api/fleet")).body.terminals as any[]
export const stands = (who: Who, address: string, state: string, ms?: number) =>
  until(async () => {
    const found = (await fleet(who)).find((one) => one.address === address)
    return found?.status.state === state && found
  }, ms)
export const start = async (who: Who, prompt: string, more: object = {}): Promise<string> => {
  const { status, body } = await who.ask("POST", "/api/agents", { prompt, scratch: true, ...more })
  if (status !== 200) throw new Error(JSON.stringify(body))
  return body.address
}
export const lines = async (who: Who, address: string): Promise<any[]> =>
  (await who.ask("GET", `/api/terminals/${address}/transcript?tail=1`)).body.records
export const said = async (who: Who, address: string) => JSON.stringify(await lines(who, address))
export const send = (who: Who, address: string, text: string) =>
  who.ask("POST", `/api/terminals/${address}/send`, { text })
export const answer = async (who: Who, address: string, allow: boolean) => {
  const { status } = await stands(who, address, "blocked")
  return who.ask("POST", "/api/permission", { agent: address, allow, expect: status.msg })
}
export const uses = (name: string, input: object): Step => ({ use: [[name, input]] })
export const allow = (who: Who, tools: string[]) =>
  who.ask("PUT", "/api/agents/allowed-tools", { tools })
export const docs = async (who: Who) => (await who.tool("list_docs")).text
export const tool = async (who: Who, name: string, args: object) => {
  const { isError, text } = await who.tool(name, args)
  if (isError) throw new Error(text)
  return JSON.parse(text)
}
