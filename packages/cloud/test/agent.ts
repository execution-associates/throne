// What the tests of the cloud's agents do in many words: make one, wait for it, answer it.
import { as, hosts, printed } from "./running.ts"
import type { Step } from "./outside.ts"

export type Who = ReturnType<typeof as>

export const until = async <A>(
  look: () => Promise<A | undefined | false>,
  ms = 45_000,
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
/** Saves these accounts and no other, as a page that has just read what there is. */
export const saves = async (who: Who, providers: ReadonlyArray<object>) =>
  who.ask("PUT", "/api/providers", {
    providers,
    was: (await who.ask("GET", "/api/providers")).body.providers,
  })
/** An account of the person's own, on the test's provider (outside.ts); no key: none any more. */
export const ownAccount = (who: Who, key?: string) =>
  saves(
    who,
    key === undefined
      ? []
      : [
          {
            name: "mine",
            api: "anthropic",
            baseUrl: "https://own.example.org",
            key,
            models: [{ id: "big" }],
          },
        ],
  )
/** Has the agents of `who` ask before they act, or not, as Settings does. */
export const askFirst = (who: Who, ask = true) =>
  who.ask("PUT", "/api/agents/allowed-tools", { ask })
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

/** An app that is signed in to at `host`, and what it registers those with who ask. */
export const signsIn = (host: string, secret: string) =>
  hosts.set(host, async (request) => {
    const { pathname } = new URL(request.url)
    if (pathname.startsWith("/.well-known/oauth-protected"))
      return Response.json({
        resource: `https://${host}/mcp`,
        authorization_servers: [`https://${host}`],
      })
    if (pathname === "/.well-known/oauth-authorization-server")
      return Response.json({
        issuer: `https://${host}`,
        authorization_endpoint: `https://${host}/authorize`,
        token_endpoint: `https://${host}/token`,
        registration_endpoint: `https://${host}/register`,
        response_types_supported: ["code"],
        code_challenge_methods_supported: ["S256"],
      })
    if (pathname === "/register")
      return Response.json(
        { ...((await request.json()) as object), client_id: "c", client_secret: secret },
        { status: 201 },
      )
    return new Response("no", {
      status: 401,
      headers: {
        "www-authenticate": `Bearer resource_metadata="https://${host}/.well-known/oauth-protected-resource"`,
      },
    })
  })
/** What connects it (`PUT /api/gateway/servers/<id>`). */
export const app = (id: string, more: object = {}) => ({
  name: id,
  description: "",
  url: `https://${id}.example/mcp`,
  enabled: true,
  auth: "oauth",
  mode: "shared",
  ...more,
})
