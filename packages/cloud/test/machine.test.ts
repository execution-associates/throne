// The cloud machine: throne's docs, asks and /mcp, each account's its own.
import { expect, test } from "bun:test"
import { as, base, start, stop, useMachines } from "./running.ts"

useMachines()
const ann = as("account-ann-1", true)
const bo = as("account-bo-22", true)

test("throne's own tools make, change and find a doc, and the page's address reads the same one", async () => {
  const { result } = await ann.rpc("tools/list", {})
  const names = result.tools.map((one: { name: string }) => one.name)
  expect(names).toContain("create_doc")
  expect(names).toContain("ask_user")
  expect(names).toContain("search_log")
  expect(names).toContain("set_secret")
  expect(
    (await ann.tool("update_settings", { section: "agents", change: { kind: "scratch" } })).isError,
  ).toBe(false)
  expect((await ann.tool("get_theme_schema")).isError).toBe(false)
  expect((await ann.tool("notify", { message: "Ready" })).isError).toBe(false)

  const made = JSON.parse(
    (await ann.tool("create_doc", { title: "Reef", text: "# Reef\n\nTwo moorings." })).text,
  )
  const id = made.doc?.id ?? made.id
  const { status, body } = await ann.ask("GET", `/api/docs/${id}`)
  expect(status).toBe(200)
  expect(JSON.stringify(body)).toContain("Two moorings.")
})

test("an ask filed over MCP is answered from the page, and read back by whoever asked", async () => {
  const filed = JSON.parse(
    (
      await ann.tool("ask_user", {
        question: "Paint the buoy?",
        options: [
          { id: "red", label: "Red" },
          { id: "blue", label: "Blue" },
        ],
      })
    ).text,
  )
  const answered = await ann.ask("POST", `/api/agent-asks/${filed.ask_id}/answer`, {
    choice: "blue",
  })
  expect(answered.status).toBe(200)
  expect(JSON.parse((await ann.tool("get_ask", { ask_id: filed.ask_id })).text)).toMatchObject({
    state: "answered",
    choice: "blue",
  })
})

test("one account's machine knows nothing of another's", async () => {
  const listed = (await ann.tool("list_docs")).text
  expect(listed).toContain("Reef")
  const id = /"id":\s*"([^"]+)"/.exec(listed)![1]!
  expect((await bo.tool("list_docs")).text).not.toContain("Reef")
  expect((await bo.ask("GET", `/api/docs/${id}`)).status).toBe(404)
  expect((await bo.tool("read_doc", { id })).isError).toBe(true)
})

test("nobody is let in without the site's word, whatever the request says", async () => {
  expect((await fetch(`${base}/api/docs`)).status).toBe(404)
  expect((await fetch(`${base}/account-ann-1/api/docs`)).status).toBe(404)
  const named = { host: "machine.throne.internal", "x-forwarded-host": "machine.throne.internal" }
  expect((await fetch(`${base}/account-ann-1/api/docs`, { headers: named })).status).toBe(404)
  expect((await as("no").ask("GET", "/api/docs")).status).toBe(500)
  expect((await as("../account-ann-1").ask("GET", "/api/docs")).status).toBe(500)
})

test("what it holds is there after it was stopped and started again", async () => {
  await stop()
  await start()
  expect((await ann.tool("list_docs")).text).toContain("Reef")
}, 60_000)

test("two accounts at work at the same moment neither wait for nor see each other", async () => {
  const cy = as("account-cy-333")
  const work = async (who: ReturnType<typeof as>, word: string) => {
    await Promise.all(
      Array.from({ length: 12 }, async (_, n) => {
        const made = await who.ask("POST", "/api/docs", { title: `${word} ${n}`, text: word })
        expect(made.status).toBe(201)
        const read = await who.tool("read_doc", { id: made.body.doc.id })
        expect(read.text).toContain(word)
        expect((await who.ask("GET", "/api/docs/doc_nothere")).status).toBe(404)
      }),
    )
    return (await who.tool("list_docs")).text
  }
  const [cys, bos] = await Promise.all([work(cy, "Kelp"), work(bo, "Barnacle")])
  expect(cys.match(/Kelp \d+/g)).toHaveLength(12)
  expect(cys).not.toContain("Barnacle")
  expect(bos.match(/Barnacle \d+/g)).toHaveLength(12)
  expect(bos).not.toContain("Kelp")
}, 60_000)

test("a doc is edited live, by its own account alone", async () => {
  const { body } = await ann.ask("POST", "/api/docs", { title: "Live", text: "Low tide." })
  const first = (whose: string, person = true) =>
    new Promise<string>((resolve) => {
      const socket = new WebSocket(`${base.replace("http", "ws")}/ws/docs/${body.doc.id}`, {
        headers: { "x-test-account": whose, ...(person ? { "x-test-person": "1" } : {}) },
      } as never)
      socket.binaryType = "arraybuffer"
      const done = (what: string) => {
        socket.close()
        resolve(what)
      }
      socket.addEventListener("message", ({ data }) =>
        done(typeof data === "string" ? data : "bytes"),
      )
      socket.addEventListener("close", ({ code }) => done(`closed ${code}`))
    })
  expect(JSON.parse(await first("account-ann-1"))).toMatchObject({ type: "hello", level: "manage" })
  expect(await first("account-bo-22")).toBe("closed 4404")
  // What a program would read there is looked through by nobody.
  expect(await first("account-ann-1", false)).toStartWith("closed")
})

test("a deployment without a shell says so, and nobody hears of one", async () => {
  const { offers } = (await ann.ask("GET", "/api/offers")).body
  expect(offers).toContain("GET fleet")
  expect(offers).toContain("GET throne-updates")
  expect(offers).not.toContain("POST throne-updates")
  expect((await ann.ask("GET", "/api/throne-updates")).body).toMatchObject({
    mode: "cloud",
    owner: false,
    latest: null,
  })
  expect((await ann.ask("POST", "/api/throne-updates", { action: "update" })).status).toBe(404)
  expect(
    offers.filter((one: string) => /shell|^POST terminals(\/:address\/(keys|close))?$/.test(one)),
  ).toEqual([])
  expect((await ann.ask("GET", "/api/shell")).status).toBe(404)
  for (const path of ["/ws/shell?page=12345678", "/ws/net/"]) {
    const got = await ann.get(path, { headers: { upgrade: "websocket" } })
    expect({ path, status: got.status }).toEqual({ path, status: 404 })
  }
  const names = (await ann.rpc("tools/list", {})).result.tools.map((one: any) => one.name)
  expect(names).not.toContain("start_terminal")
})

test("an older site or connection keeps exactly the limited MCP tools", async () => {
  const granted = as(ann.whose)
  const full = (await granted.rpc("tools/list", {})).result.tools.map((one: any) => one.name)
  const added =
    `answer_permission answer_question answer_questions answer_bot press_dialog_key queue_message unqueue_message set_allowed_tools set_agent_effort update_settings get_settings notify decide get_theme_schema update_providers probe_provider_models refresh_provider_models set_model_available set_fallbacks set_secret remove_secret export_docs set_mcp_event_policy`.split(
      " ",
    )
  for (const level of [null, "limited", "unknown"]) {
    const client = as(ann.whose, false, level)
    const names = (await client.rpc("tools/list", {})).result.tools.map((one: any) => one.name)
    expect(names).toEqual(
      full.filter(
        (name: string) => !added.includes(name) && !/^(inbox|agent_ask_|chat_)/.test(name),
      ),
    )
    expect(names).toContain("set_agent_defaults")
    expect(names).toContain("call_gateway_tool")
    for (const name of ["inbox_answer", "set_secret", "set_allowed_tools", "answer_permission"]) {
      const { error, result } = await client.rpc("tools/call", { name, arguments: { ask: true } })
      expect(error ?? result.isError).toBeTruthy()
    }
  }
}, 60_000)
