// What the site does with a whole machine: takes everything out for its person, stops it and lets it
// go on, and deletes it.
import { expect, test } from "bun:test"
import { createECDH, randomBytes } from "node:crypto"
import { app, said, send, signsIn, stands, start as agent, tool, until } from "./agent.ts"
import { meter, type ModelRequest, release, script, vars } from "./outside.ts"
import { as, base, onDisk, start, stop, useMachines } from "./running.ts"

useMachines({ ...vars, PAGES: "apart" })
const ann = as("account-ann-1", true)
const bo = as("account-bo-22", true)
const cy = as("account-cy-33", true)
const site = async (whose: string, does: string) => {
  const got = await fetch(base, { headers: { "x-test-account": whose, "x-test-does": does } })
  return { status: got.status, text: await got.text() }
}
/** Waits, and says when it went on. */
const waits = `import { Effect } from "effect"
import { Script, sleep } from "throne"
export default Script.make("tide", { run: Effect.fn(function* () {
  yield* sleep("2 seconds")
  return { at: Date.now() }
}) })
`

test("everything of one account comes out as a file, with no secret's value and nothing of another's", async () => {
  const made = await ann.ask("POST", "/api/docs", {
    title: "Reef",
    text: "Two moorings. My models are at https://own.example.org.",
  })
  expect(made.status).toBe(201)
  await ann.tool("ask_user", { question: "Paint the buoy?" })
  await tool(ann, "create_job", { name: "tide", code: waits })
  await bo.ask("POST", "/api/docs", { title: "Barnacle", text: "Not hers." })

  // One of each kind that opens something, made as the person makes it.
  const hook = await tool(ann, "add_trigger", { job: "tide", kind: "webhook", auth: "github" })
  const bearer = await tool(ann, "add_trigger", { job: "tide", kind: "webhook", auth: "bearer" })
  const push = await tool(ann, "create_push", { name: "Deploys", from: { webhook: "github" } })
  signsIn("door.example", "registered-77")
  const auth = randomBytes(16).toString("base64url")
  for (const [method, path, body] of [
    ["PUT", "/api/secrets", { name: "TIDES_KEY", value: "tides-key-0001" }],
    [
      "PUT",
      "/api/providers",
      {
        providers: [
          {
            name: "mine",
            api: "anthropic",
            baseUrl: "https://own.example.org",
            key: "sk-own-key-of-ann-0001",
            models: [{ id: "big" }],
          },
        ],
      },
    ],
    [
      "PUT",
      "/api/gateway/servers/charts",
      app("charts", { auth: "bearer", bearer: "bearer-of-charts" }),
    ],
    ["PUT", "/api/gateway/servers/door", app("door")],
    [
      "PUT",
      "/api/calendar",
      { url: "https://calendar.example/ann/", user: "ann", password: "cal-pass-1" },
    ],
    [
      "POST",
      "/api/alerts/channels",
      {
        kind: "webhook",
        name: "Ops",
        enabled: true,
        secrets: { url: "https://alerts.example/in/hidden-path", signing_secret: "signing-1" },
      },
    ],
    [
      "POST",
      "/api/push/devices",
      {
        endpoint: "https://push.example/send/device-77",
        keys: { p256dh: createECDH("prime256v1").generateKeys("base64url"), auth },
        name: "Firefox",
      },
    ],
  ] as const) {
    const { status, body: answer } = await ann.ask(method, path, body)
    expect({ path, done: status < 300, answer }).toMatchObject({ path, done: true })
  }
  const signIn = (await ann.ask("POST", "/api/gateway/servers/door/connect")).body
  const state = new URL(signIn.authorizationUrl).searchParams.get("state")!
  // And where the person themselves put one.
  await tool(ann, "write_file", { path: "notes.txt", text: "It is tides-key-0001.", base: "" })
  const told = await agent(ann, "Use tides-key-0001 and sk-own-key-of-ann-0001")
  await stands(ann, told, "done")

  const { status, text } = await site("account-ann-1", "everything")
  expect(status).toBe(200)
  const lines = text
    .trim()
    .split("\n")
    .map((one) => JSON.parse(one) as Record<string, any>)
  expect(lines[0]!.throne).toBe("everything on this machine")
  expect(lines).toContainEqual({
    doc: made.body.doc.id,
    title: "Reef",
    // The address of an account is no secret, only its key is.
    text: expect.stringContaining("https://own.example.org"),
  })
  const rows = (table: string) => lines.filter((one) => one.table === table).map((one) => one.row)
  expect(rows("agent_asks")[0].question).toBe("Paint the buoy?")
  expect(JSON.stringify(rows("cloud_lines"))).toContain("Hello.")
  const file = rows("cloud_file_parts").map((one) => Buffer.from(one.bytes.base64, "base64") + "")
  expect(file).toContain("It is ⟨secret TIDES_KEY⟩.")
  // What there is of each is named.
  expect(rows("secrets").length).toBeGreaterThan(6)
  expect(rows("secrets").every((one) => one.value === "(not in this file)")).toBe(true)
  expect(rows("alert_channels")[0]).toMatchObject({ name: "Ops", secret: "(not in this file)" })
  const sealed = ["secrets", "chat_settings", "alert_channels"]
    .flatMap((table) => onDisk(table).flatMap(Object.values))
    .filter((one) => typeof one === "string")
    .flatMap((one) => (one as string).match(/v1:[\w+/=]{38,}/g) ?? [])
  expect(sealed.length).toBeGreaterThan(8)
  for (const one of [
    ...sealed,
    hook.webhook.key,
    bearer.webhook.key,
    push.secret,
    state,
    auth,
    "tides-key-0001",
    "sk-own-key-of-ann-0001",
    "bearer-of-charts",
    "registered-77",
    "cal-pass-1",
    "hidden-path",
    "signing-1",
    "device-77",
    "Barnacle",
  ])
    expect([one, text.includes(one)]).toEqual([one, false])
  expect(text).not.toMatch(/\b(kept|sealed|v1):[\w+/]/)
}, 60_000)

test("one that is switched off answers nobody and does nothing, and goes on where it was", async () => {
  const ran = JSON.parse((await ann.tool("run_job", { job: "tide" })).text).run.id as string
  const of = async () => (await ann.ask("GET", `/api/runs/${ran}`)).body
  while ((await of()).run.status !== "waiting") await Bun.sleep(50)

  expect((await site("account-ann-1", "rest")).status).toBe(200)
  expect(await ann.ask("GET", "/api/docs")).toMatchObject({ status: 503 })
  // Its person may still take everything away.
  expect((await site("account-ann-1", "everything")).text).toContain("Two moorings.")
  expect((await bo.ask("GET", "/api/docs")).status).toBe(200)
  // Also after the Workers were stopped and started.
  await stop()
  await start()
  // Well past the time the job waits for.
  await Bun.sleep(3000)
  expect((await ann.ask("GET", "/api/docs")).status).toBe(503)

  const on = Date.now()
  expect((await site("account-ann-1", "go")).status).toBe(200)
  while ((await of()).run.ended_at === null) await Bun.sleep(50)
  expect((await of()).output.at).toBeGreaterThanOrEqual(on)
}, 60_000)

test("a deleted account's machine is empty, and stays shut; the others are as they were", async () => {
  const id = (await site("account-ann-1", "machine")).text
  const [trigger] = (await ann.ask("GET", "/api/jobs/tide")).body.job.triggers
  expect(id).toMatch(/^[0-9a-f]{64}$/)
  expect((await site("account-ann-1", "forget")).status).toBe(200)
  const over = async () => {
    expect((await ann.ask("GET", "/api/docs")).status).toBe(410)
    const { status, text } = await site("account-ann-1", "everything")
    expect([status, text]).toEqual([410, '{"error":"this machine was deleted"}'])
    // Its webhooks name it, and wake nothing.
    const hook = await fetch(base + trigger.path, { method: "POST", body: "{}" })
    expect(hook.status).toBe(410)
  }
  await over()
  // Nothing brings it back: not being let go on, nor both, nor a restart, nor what it had due.
  for (const does of ["go", "rest", "go"]) await site("account-ann-1", does)
  await over()
  await stop()
  await start()
  await Bun.sleep(1500)
  await over()
  expect((await bo.tool("list_docs")).text).toContain("Barnacle")
  // Twice is once.
  expect((await site("account-ann-1", "forget")).status).toBe(200)
  await over()
}, 60_000)

test("what a machine was in the middle of ends with it, and what a model used is told first", async () => {
  // Everything that holds something open: an agent's answer, a page's streams, a doc's live editing.
  // A saved prompt does not mean the model has been reached. Other accounts have made
  // requests too. Follow just this script, and wait for the agent to receive its partial answer.
  const hanging = (word: string) => {
    const arrived = Promise.withResolvers<ModelRequest>()
    script("a long answer", (request) => {
      arrived.resolve(request)
      return { hang: word }
    })
    return async (address: string) => {
      const request = await arrived.promise
      await until(async () => {
        const { body } = await cy.ask("GET", `/api/terminals/${address}/stream`)
        return body.busy && JSON.stringify(body.events).includes(word)
      })
      const hold = meter.asked.findLast((one) => one.agent === address)
      expect(hold).toBeDefined()
      return { request, id: hold!.id }
    }
  }
  const first = hanging("Beginning")
  const address = await agent(cy, "a long answer")
  const asked = await first(address)
  const headers = { "x-test-account": "account-cy-33", "x-test-person": "1" }
  const listens = () =>
    Promise.all(
      ["/api/fleet", "/api/files/opened"].map((path) =>
        fetch(base + path, { headers: { ...headers, accept: "text/event-stream" } }),
      ),
    )
  const ends = async (streams: Response[]) => {
    for (const one of streams)
      expect(await Promise.race([one.text(), Bun.sleep(5000).then(() => "it goes on")])).not.toBe(
        "it goes on",
      )
  }
  const streams = await listens()
  const { doc } = await tool(cy, "create_doc", { title: "Open", text: "x" })
  const socket = new WebSocket(`${base.replace("http", "ws")}/ws/docs/${doc.id}`, {
    headers,
  } as never)
  await new Promise((open) => socket.addEventListener("message", open, { once: true }))
  const closed = new Promise((done) => socket.addEventListener("close", done))
  await tool(cy, "write_file", { path: "sea/index.html", text: "<h1>Sea</h1>", base: "" })
  const { page, tab } = await tool(cy, "open_page", { path: "sea" })
  const at = `/api/pages/${page}/${String(tab).slice(2)}`
  const shown = async () => (await cy.get(at, { method: "HEAD" })).headers.get("throne-page-frame")!
  let frame = await shown()
  const framed = () => fetch(frame, { headers: { "sec-fetch-dest": "iframe" } })
  expect((await framed()).status).toBe(200)
  const push = await tool(cy, "create_push", { name: "Gulls", from: { webhook: "bearer" } })
  const post = () =>
    fetch(base + new URL(push.source.url ?? push.source.path, base).pathname, {
      method: "POST",
      headers: { authorization: `Bearer ${push.secret}` },
      body: "{}",
    })
  expect((await post()).status).toBeWithin(200, 300)

  const spent = meter.spent.length
  expect((await site("account-cy-33", "rest")).status).toBe(200)
  // Told by now, once, though the answer never ended.
  expect(meter.spent.slice(spent)).toMatchObject([
    { id: asked.id, agent: address, cut: true, tokens: { cache_read: 1000, output: 3 } },
  ])
  await until(async () => asked.request.gone)
  await ends(streams)
  await closed
  expect([(await framed()).status, (await post()).status]).toEqual([503, 503])
  for (const one of await listens()) expect(one.status).toBe(503)
  release()
  script("a long answer", ["Done now."])
  // Let go on, the turn that was cut off is taken up again.
  await site("account-cy-33", "go")
  await stands(cy, address, "done")
  expect(await said(cy, address)).toContain("Done now.")
  expect(meter.spent.filter((one) => one.id === asked.id)).toHaveLength(1)
  frame = await shown()
  expect((await framed()).status).toBe(200)

  // The same for good; a meter that can't be told has the site ask again, and nothing is left of it.
  const second = hanging("Continuing")
  await send(cy, address, "a long answer")
  const resumed = await second(address)
  expect(resumed.id).not.toBe(asked.id)
  const last = await listens()
  const told = meter.spent.length
  meter.down = true
  expect((await site("account-cy-33", "forget")).status).toBe(500)
  await ends(last)
  expect((await cy.ask("GET", "/api/fleet")).status).toBe(410)
  expect([(await framed()).status, (await post()).status]).toEqual([410, 410])
  expect(onDisk("cloud_agents").some((one) => one.address === address)).toBe(false)
  meter.down = false
  expect((await site("account-cy-33", "forget")).status).toBe(200)
  expect(meter.spent.slice(told)).toMatchObject([
    { id: resumed.id, agent: address, cut: true, tokens: { cache_read: 1000, output: 3 } },
  ])
  await until(async () => resumed.request.gone)
  release()
  expect((await site("account-cy-33", "forget")).status).toBe(200)
  expect(meter.spent.length).toBe(told + 1)
}, 90_000)

test("none of it is done for what is no account's id", async () => {
  for (const does of ["machine", "rest", "everything", "forget"])
    expect((await site("../bo", does)).status).toBe(500)
})
