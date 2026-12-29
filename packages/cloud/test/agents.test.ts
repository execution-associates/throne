// Agents on the cloud machine, by the routes and tools that throne's page and an MCP client use, with
// a scripted model behind them (outside.ts). All of it over HTTP, on Cloudflare's own runtime.
import { expect, test } from "bun:test"
import { as, printed, useMachines } from "./running.ts"
import { requests, script, vars } from "./outside.ts"

useMachines(vars)
const ann = as("account-ann-1")
type Who = ReturnType<typeof as>

const until = async <A>(look: () => Promise<A | undefined | false>, ms = 20_000): Promise<A> => {
  for (const over = Date.now() + ms; ; await Bun.sleep(40)) {
    const found = await look().catch(() => undefined)
    if (found) return found
    if (Date.now() > over) throw new Error(`not in time: ${printed().slice(-3000)}`)
  }
}
const fleet = async (who: Who) => (await who.ask("GET", "/api/fleet")).body.terminals as any[]
const stands = (who: Who, address: string, state: string) =>
  until(async () => {
    const found = (await fleet(who)).find((one) => one.address === address)
    return found?.status.state === state && found
  })
const start = async (who: Who, prompt: string, more: object = {}): Promise<string> => {
  const { status, body } = await who.ask("POST", "/api/agents", { prompt, scratch: true, ...more })
  if (status !== 200) throw new Error(JSON.stringify(body))
  return body.address
}

test("an agent made from the page answers", async () => {
  script("say hello", ["Hello **there**."])
  const address = await start(ann, "say hello")
  console.log(await stands(ann, address, "done"))
  console.log(JSON.stringify((await ann.ask("GET", `/api/terminals/${address}/transcript`)).body))
  console.log(
    requests.map((one) => [
      one.body.tools.length,
      JSON.stringify(one.body.tools).length,
      one.body.tools.map((t) => t.name).join(" "),
    ]),
  )
}, 60_000)
void expect
