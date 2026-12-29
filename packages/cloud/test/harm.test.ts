// What a connected server, a page and a stranger may try to cost the person: time, memory, their
// name, and their sign-ins. Each of these was once a way in.
import { expect, test } from "bun:test"
import { slow } from "../src/schema-isolate.ts"
import { as, hosts, onDisk, printed, useMachines } from "./running.ts"

useMachines()
const ann = as("account-ann-1", true)
type Who = ReturnType<typeof as>
const until = async <A>(look: () => Promise<A | undefined | false>, ms = 20_000): Promise<A> => {
  for (const over = Date.now() + ms; ; await Bun.sleep(80)) {
    const found = await look()
    if (found) return found
    if (Date.now() > over) throw new Error(`not in time: ${printed().slice(-3000)}`)
  }
}
const did = async (who: Who, name: string, args: object = {}) => {
  const { isError, text } = await who.tool(name, args)
  if (isError) throw new Error(text)
  return JSON.parse(text)
}
/** A server that has events, answered by `run`. */
const eventful = (host: string, types: object[], run: (method: string, params: any) => object) =>
  hosts.set(host, async (request) => {
    if (request.headers.get("authorization") !== "Bearer key-1")
      return new Response("no", { status: 401 })
    const { id, method, params } = (await request.json()) as any
    const answer = (result: object) =>
      Response.json({ jsonrpc: "2.0", id, result: { resultType: "complete", ...result } })
    if (method === "server/discover")
      return answer({
        supportedVersions: ["2026-07-28"],
        capabilities: { tools: {}, extensions: { "io.modelcontextprotocol/events": {} } },
      })
    if (method === "tools/list") return answer({ tools: [] })
    if (method === "events/list") return answer({ events: types })
    return answer(run(method, params))
  })
const type = (name: string, delivery: string, payload: object = {}) => ({
  name,
  description: name,
  delivery: [delivery],
  inputSchema: { type: "object", properties: {} },
  payloadSchema: { type: "object", properties: payload },
})
const connect = (who: Who, id: string) =>
  who.ask("PUT", `/api/gateway/servers/${id}`, {
    name: id,
    description: "",
    url: `https://${id}.example/mcp`,
    enabled: true,
    auth: "bearer",
    mode: "shared",
    bearer: "key-1",
  })

test("a server whose events never end is asked so much and no more, and the person's jobs go on", async () => {
  let polls = 0
  eventful("endless.example", [type("drip", "poll")], () => ({
    events: [],
    cursor: `c${++polls}`,
    hasMore: true,
    nextPollMs: 0,
    truncated: false,
  }))
  await connect(ann, "endless")
  await did(ann, "create_job", {
    name: "clock",
    code: `import { Effect } from "effect"
import { Script } from "throne"
export default Script.make("clock", { run: Effect.fn(function* () { return 1 }) })
`,
  })
  await did(ann, "create_push", { name: "Drips", from: { event: { name: "endless_drip" } } })
  await until(async () => polls >= 20)
  await Bun.sleep(4000)
  expect(polls).toBeLessThanOrEqual(21)

  // One that does not answer at all holds up nothing either.
  const hung = Promise.withResolvers<void>()
  let asked = false
  hosts.set("stuck.example", async (request) => {
    const { id, method } = (await request.clone().json()) as any
    if (method === "events/poll") {
      asked = true
      await hung.promise
    }
    return Response.json({
      jsonrpc: "2.0",
      id,
      result: {
        resultType: "complete",
        supportedVersions: ["2026-07-28"],
        capabilities: { tools: {}, extensions: { "io.modelcontextprotocol/events": {} } },
        tools: [],
        events: method === "events/list" ? [type("tick", "poll")] : [],
      },
    })
  })
  await connect(ann, "stuck")
  await did(ann, "create_push", { name: "Stuck", from: { event: { name: "stuck_tick" } } })
  await until(async () => asked)
  const at = Date.now() + 2000
  await ann.ask("POST", "/api/jobs/clock/triggers", {
    kind: "schedule",
    config: { once_at: new Date(at).toISOString() },
  })
  await Bun.sleep(3500)
  const { runs } = (await ann.ask("GET", "/api/runs?job=clock")).body
  expect(runs).toHaveLength(1)
  expect(runs[0].started_at - at).toBeLessThan(1000)
  hung.resolve()
}, 60_000)

test("a server that wants its webhook renewed at once waits its minute", async () => {
  let asked = 0
  eventful("hasty.example", [type("rush", "webhook")], () => {
    asked++
    return {
      id: "up-1",
      cursor: null,
      truncated: false,
      refreshBefore: new Date(Date.now() + 50 + asked * 1000).toISOString(),
    }
  })
  await connect(ann, "hasty")
  await did(ann, "create_push", { name: "Rush", from: { event: { name: "hasty_rush" } } })
  await until(async () => asked > 0)
  await Bun.sleep(6000)
  expect(asked).toBe(1)
}, 60_000)

test("a pattern that would take for ever is not tried, and the event with it is not there", async () => {
  for (const bad of [
    "^(a+)+$",
    "(a|a)*b",
    "(a*)*",
    "((ab)*c?)+",
    "(.)\\1",
    "([a-z]+)*x",
    "(a{1,9}){2,}",
  ])
    expect({ bad, slow: slow(bad) }).toEqual({ bad, slow: true })
  for (const good of [
    "^[a-z]+$",
    "^([0-9a-f]{2}:){5}[0-9a-f]{2}$",
    "\\d{4}-\\d\\d",
    "^(on|off)$",
    "[(+*]+",
  ])
    expect({ good, slow: slow(good) }).toEqual({ good, slow: false })
  eventful(
    "slow.example",
    [type("stuck", "poll", { x: { type: "string", pattern: "^(a+)+$" } }), type("fine", "poll")],
    () => ({ events: [], cursor: "c", hasMore: false, nextPollMs: 0, truncated: false }),
  )
  await connect(ann, "slow")
  const { events } = await until(async () => {
    const found = await did(ann, "list_mcp_events")
    return JSON.stringify(found).includes("slow_") && { events: JSON.stringify(found) }
  })
  expect(events).toContain("slow_fine")
  expect(events).not.toContain("slow_stuck")
}, 60_000)

test("nobody in the cloud says where events are sent out to", async () => {
  expect((await ann.rpc("tools/list", {})).result.tools.map((one: any) => one.name)).not.toContain(
    "set_mcp_event_policy",
  )
  const set = await ann.ask("PUT", "/api/mcp-events/policy", { allowedUrls: [], grants: [] })
  expect(set.status).toBe(404)
})

test("answers and catalogues without end, and pages too large, are not taken into memory", async () => {
  const big = "x".repeat(3 << 20)
  let pages = 0
  hosts.set("vast.example", async (request) => {
    const { id, method, params } = (await request.json()) as any
    const answer = (result: object) => Response.json({ jsonrpc: "2.0", id, result })
    if (method === "server/discover")
      return answer({
        resultType: "complete",
        supportedVersions: ["2026-07-28"],
        capabilities: { tools: {} },
      })
    if (method === "tools/list")
      return answer({
        resultType: "complete",
        tools: [{ name: `t${++pages}`, description: big, inputSchema: { type: "object" } }],
        nextCursor: `c${pages}`,
      })
    // Written as fast as it is read, for ever.
    void params
    return new Response(
      new ReadableStream({
        pull: (controller) => controller.enqueue(new TextEncoder().encode(big)),
      }),
      { headers: { "content-type": "application/json" } },
    )
  })
  await connect(ann, "vast")
  const { body } = await ann.ask("GET", "/api/gateway/servers/vast")
  expect(JSON.stringify(body).length).toBeLessThan(100_000)
  expect(pages).toBeLessThan(12)

  const page = await ann.tool("open_page", { title: "Vast", html: big + big })
  expect(page).toMatchObject({ isError: true })
  expect(page.text).toContain("at most 5 MB")
  await did(ann, "write_file", { path: "vast/index.html", text: big, base: "" })
  const { page: owner, tab } = await did(ann, "open_page", { path: "vast" })
  const at = `/api/pages/${owner}/${String(tab).slice(2)}`
  expect((await ann.get(at, { method: "HEAD" })).status).toBe(200)
  await ann.ask("POST", "/api/paste-file?name=film.mp4")
  // A film goes piece by piece, and is whole at the other end.
  const film = new Uint8Array(20 << 20).map((_, n) => (n * 7) % 251)
  const sent = await ann.ask(
    "POST",
    `/api/paste-file/uploads?name=film.mp4&type=&size=${film.length}`,
  )
  for (let n = 0; n < film.length; n += sent.body.part)
    await ann.get(`/api/paste-file/uploads/${sent.body.id}?offset=${n}`, {
      method: "PUT",
      body: film.slice(n, n + sent.body.part),
    })
  const { path } = (await ann.ask("POST", `/api/paste-file/uploads/${sent.body.id}/finish`)).body
  await did(ann, "write_file", {
    path: `${path.slice(0, path.lastIndexOf("/"))}/show.html`,
    text: "<video>",
    base: "",
  })
  const shown = await did(ann, "open_page", {
    path: `${path.slice(0, path.lastIndexOf("/"))}/show.html`,
  })
  const head = await ann.get(`/api/pages/${shown.page}/${String(shown.tab).slice(2)}`, {
    method: "HEAD",
  })
  const frame = head.headers.get("throne-page-frame")!
  const got = await ann.get(
    frame.slice(0, frame.lastIndexOf("/")) + path.slice(path.lastIndexOf("/")),
    {
      headers: { "sec-fetch-dest": "video" },
    },
  )
  expect(got.status).toBe(200)
  expect(Buffer.from(await got.arrayBuffer()).equals(Buffer.from(film))).toBe(true)
}, 60_000)

test("a program with the person's token is not taken for them, and is shown no secret by the way", async () => {
  const program = as("account-ann-1")
  const value = "sk-harbour-5521"
  for (const [name, secret] of [
    ["HARBOUR", value],
    ["PIN", "40417723"],
  ])
    expect((await ann.ask("PUT", "/api/secrets", { name, value: secret })).status).toBe(200)
  await did(ann, "write_file", { path: "keys.md", text: `Key: ${value}, pin 40417723`, base: "" })
  await did(ann, "write_file", { path: "keys.json", text: `{"pin":40417723}`, base: "" })
  for (const path of [
    "/api/file/raw?path=/files/keys.md",
    "/api/file/raw?path=/files/keys.json",
    "/api/file?path=/files/keys.md",
  ]) {
    const got = await (await program.get(path, { headers: { range: "bytes=0-9" } })).text()
    expect({ path, leaks: /5521|4041/.test(got) }).toEqual({ path, leaks: false })
  }
  expect(await (await program.get("/api/file/raw?path=/files/keys.md")).text()).toBe(
    "Key: ⟨secret HARBOUR⟩, pin ⟨secret PIN⟩",
  )
  // The person at their page has it as it is.
  expect(await (await ann.get("/api/file/raw?path=/files/keys.md")).text()).toContain(value)

  // A number is a text to whoever reads it.
  const id = String((await did(ann, "open_page", { title: "Pin", html: "<p>" })).tab).slice(2)
  await did(ann, "page_state", { id, op: "set", key: "pin", value: 40417723 })
  expect((await ann.tool("page_state", { id, op: "get", key: "pin" })).text).toContain(
    `"value": ⟨secret PIN⟩`,
  )

  // Read in so many words, it is written down as whose it was, whatever it says of itself.
  const read = await program.ask("POST", "/api/secrets/read", {
    name: "HARBOUR",
    reveal: true,
    terminal: "you, on throne's page",
  })
  expect(read.body.value).toBe(value)
  const kept = JSON.stringify(onDisk("secret_reads"))
  expect(kept).toContain("a program with a token of yours")
  expect(kept).not.toContain("on throne's page")

  // What is live is for the open page.
  for (const path of ["/ws/fleet", "/ws/opened", "/ws/docs/x"]) {
    const got = await program.get(path, { headers: { upgrade: "websocket" } })
    expect({ path, joined: got.status === 101 }).toEqual({ path, joined: false })
  }
})

test("whoever gets at the database has neither a sign-in under way nor the key of its pushes", async () => {
  hosts.set("door.example", async (request) => {
    const { pathname } = new URL(request.url)
    if (pathname.startsWith("/.well-known/oauth-protected"))
      return Response.json({
        resource: "https://door.example/mcp",
        authorization_servers: ["https://door.example"],
      })
    if (pathname === "/.well-known/oauth-authorization-server")
      return Response.json({
        issuer: "https://door.example",
        authorization_endpoint: "https://door.example/authorize",
        token_endpoint: "https://door.example/token",
        registration_endpoint: "https://door.example/register",
        response_types_supported: ["code"],
        code_challenge_methods_supported: ["S256"],
      })
    if (pathname === "/register")
      return Response.json(
        { ...((await request.json()) as object), client_id: "c", client_secret: "registered-77" },
        { status: 201 },
      )
    return new Response("no", {
      status: 401,
      headers: {
        "www-authenticate": `Bearer resource_metadata="https://door.example/.well-known/oauth-protected-resource"`,
      },
    })
  })
  await ann.ask("PUT", "/api/gateway/servers/door", {
    name: "door",
    description: "",
    url: "https://door.example/mcp",
    enabled: true,
    auth: "oauth",
    mode: "shared",
  })
  const { authorizationUrl } = (await ann.ask("POST", "/api/gateway/servers/door/connect")).body
  expect(authorizationUrl).toStartWith("https://door.example/authorize")
  const waiting = onDisk("secrets").filter((one) => String(one.name).startsWith("oauth-pending:"))
  expect(waiting).toHaveLength(1)
  const pending = JSON.parse(String(waiting[0]!.value))
  expect(pending.codeVerifier).toStartWith("kept:")
  expect(JSON.stringify(waiting)).not.toContain("registered-77")

  expect((await ann.ask("GET", "/api/push")).status).toBe(200)
  const keys = onDisk("chat_settings").filter((one) => one.key === "vapid_jwk")
  expect(keys.length).toBeGreaterThan(0)
  expect(JSON.stringify(keys)).not.toContain("P-256")
})
