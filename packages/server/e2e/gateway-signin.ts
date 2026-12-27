import assert from "node:assert/strict"
import { join } from "node:path"
import type { System } from "./system.ts"

/** An OAuth MCP server over HTTPS, the only part of this journey that is not Throne. */
function upstream(key: string, cert: string) {
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    tls: { key: Bun.file(key), cert: Bun.file(cert) },
    async fetch(req) {
      const url = new URL(req.url)
      const { origin, pathname: path, searchParams } = url
      if (path === "/protected")
        return Response.json({ resource: `${origin}/mcp`, authorization_servers: [origin] })
      if (path === "/.well-known/oauth-authorization-server")
        return Response.json({
          issuer: origin,
          authorization_endpoint: `${origin}/authorize`,
          token_endpoint: `${origin}/token`,
          registration_endpoint: `${origin}/register`,
          response_types_supported: ["code"],
          code_challenge_methods_supported: ["S256"],
          token_endpoint_auth_methods_supported: ["none"],
        })
      if (path === "/register")
        return Response.json({ ...(await req.json()), client_id: "throne" }, { status: 201 })
      // The person's consent: straight back to Throne with a code.
      if (path === "/authorize")
        return Response.redirect(
          `${searchParams.get("redirect_uri")}?code=good&state=${searchParams.get("state")}`,
        )
      if (path === "/token")
        return Response.json({ access_token: "token", token_type: "Bearer", expires_in: 3600 })
      if (path !== "/mcp") return new Response(null, { status: 404 })
      if (req.headers.get("authorization") !== "Bearer token")
        return new Response(null, {
          status: 401,
          headers: { "www-authenticate": `Bearer resource_metadata="${origin}/protected"` },
        })
      if (req.method !== "POST") return new Response(null, { status: 405 })
      const { id, method } = await req.json()
      if (id === undefined) return new Response(null, { status: 202 })
      const reply = (result: object) => Response.json({ jsonrpc: "2.0", id, result })
      if (method === "initialize")
        return reply({
          protocolVersion: "2025-06-18",
          capabilities: { tools: {} },
          serverInfo: { name: "orchard", version: "1" },
        })
      if (method === "tools/list")
        return reply({ tools: [{ name: "pick", inputSchema: { type: "object" } }] })
      return new Response(null, { status: 400 })
    },
  })
  return { url: `${server.url.origin}/mcp`, stop: () => server.stop(true) }
}

/** A person types a server's URL, saves, consents, and sees it connected without reloading. */
export async function run(s: System) {
  const { page } = s
  const key = join(s.home, "upstream.key")
  const cert = join(s.home, "upstream.crt")
  await Bun.$`openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=127.0.0.1 -addext subjectAltName=IP:127.0.0.1 -keyout ${key} -out ${cert}`.quiet()
  // Throne trusts the upstream's certificate from its next start.
  s.env.NODE_EXTRA_CA_CERTS = cert
  await s.restart()
  const fake = upstream(key, cert)
  try {
    const at = s.base
    await s.tool("set_gateway_settings", { redirectBase: at })
    await page.goto(`${at}/settings/connections/gateway`)
    const press = async (label: string) => {
      await page.waitForFunction(
        (label) => {
          const button = [...document.querySelectorAll("button")].find(
            (one) => one.textContent?.trim() === label && !one.disabled,
          )
          button?.click()
          return !!button
        },
        {},
        label,
      )
    }
    const type = async (label: string, text: string) => {
      const id = await page.waitForFunction(
        (label) =>
          [...document.querySelectorAll("label")].find((one) => one.textContent === label)?.htmlFor,
        {},
        label,
      )
      await page.type(`[id="${await id.jsonValue()}"]`, text)
    }
    await press("Add server")
    await type("Server ID", "orchard")
    await type("Name", "Orchard")
    await type("Server URL", fake.url)
    await page.waitForFunction(() => document.body.textContent?.includes("Detected: OAuth."))
    await press("Save server")
    // Saving signs in by itself, and the list hears of it with no reload.
    await page.waitForSelector("::-p-aria(Orchard, connected: details for orchard)", {
      timeout: 30_000,
    })
    // A second sync can still be running: wait for the server's settled state.
    const saved = await s.until(async () => {
      const { servers } = await s.tool<{
        servers: Array<{ id: string; auth: string; status: string; toolCount: number }>
      }>("list_gateway_servers", {})
      const one = servers.find((server) => server.id === "orchard")
      return one?.status === "connected" && one
    }, "orchard connected")
    assert.deepEqual([saved.auth, saved.toolCount], ["oauth", 1])
  } finally {
    await fake.stop()
  }
}
