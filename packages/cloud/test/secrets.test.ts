// A machine's secrets: changed on the page and through MCP, and never in an answer that a
// model reads but where it was asked for.
import { expect, test } from "bun:test"
import { as, base, printed, start, stop, useMachines } from "./running.ts"

useMachines()
/** At their own page; and what else the site lets in for the same account: a token, a program. */
const ann = as("account-ann-1", true)
const anns = as("account-ann-1")
const bo = as("account-bo-22", true)
const value = 'sk-reef-7f3a9c21"quoted'
const names = async (who = ann) =>
  (await who.ask("GET", "/api/secrets")).body.secrets.map((one: { name: string }) => one.name)

test("the person adds, changes and deletes a secret, whose value no list has", async () => {
  const put = await ann.ask("PUT", "/api/secrets", { name: "REEF_KEY", value, note: "the reef" })
  expect(put.status).toBe(200)
  expect(JSON.stringify(put.body)).not.toContain("sk-reef")
  await ann.ask("PUT", "/api/secrets", { name: "REEF_KEY", note: "the reef's own" })
  const { body } = await ann.ask("GET", "/api/secrets")
  expect(body.secrets).toMatchObject([{ name: "REEF_KEY", note: "the reef's own", served: 0 }])
  const read = (reveal: boolean) =>
    ann.ask("POST", "/api/secrets/read", { name: "REEF_KEY", reveal })
  expect((await read(false)).body.value).toBe("⟨secret REEF_KEY⟩")
  expect((await read(true)).body.value).toBe(value)
  expect(await names(bo)).toEqual([])
  expect(
    (await bo.ask("POST", "/api/secrets/read", { name: "REEF_KEY", reveal: true })).status,
  ).toBe(404)
  expect((await bo.ask("DELETE", "/api/secrets/REEF_KEY")).status).toBe(404)

  await ann.ask("PUT", "/api/secrets", { name: "GONE", value: "for-a-while" })
  expect((await ann.ask("DELETE", "/api/secrets/GONE")).status).toBe(200)
  expect(await names()).toEqual(["REEF_KEY"])
  await stop()
  await start()
  expect((await read(true)).body.value).toBe(value)
}, 60_000)

test("the local MCP tools can change a secret, while HTTP writes need the signed-in page", async () => {
  const change = JSON.stringify({ name: "REEF_KEY", value: "stolen" })
  const tried = async (who: typeof ann, headers: Record<string, string>, path = "/api/secrets") =>
    (
      await who.get(path, {
        method: "PUT",
        headers: { "content-type": "application/json", ...headers },
        body: change,
      })
    ).status
  // The account's, and not by the person's sign-in; whatever its headers say.
  for (const path of ["/api/secrets", "/api//secrets", "/api/%73ecrets", "/api/secrets/"])
    expect({ path, status: await tried(anns, { "sec-fetch-site": "same-origin" }, path) }).toEqual({
      path,
      status: 403,
    })
  expect((await anns.ask("DELETE", "/api/secrets/REEF_KEY")).status).toBe(403)
  // With the cookie, and not from throne's own page.
  for (const from of ["cross-site", "same-site", "none", ""])
    expect({ from, status: await tried(ann, { "sec-fetch-site": from }) }).toEqual({
      from,
      status: 403,
    })
  expect(await tried(ann, { origin: "null" })).toBe(403)
  expect(await tried(ann, { origin: "https://elsewhere.example" })).toBe(403)
  expect(
    (
      await fetch(`${base}/api/secrets`, {
        method: "PUT",
        body: change,
        headers: { "sec-fetch-site": "same-origin" },
      })
    ).status,
  ).toBe(404)

  for (const who of [ann, anns]) {
    const { result } = await who.rpc("tools/list", {})
    const tools = result.tools.map((one: { name: string }) => one.name)
    expect(tools).toContain("list_secrets")
    for (const not of ["import_secrets", "link_vault", "unmask_secret"])
      expect(tools).not.toContain(not)
    expect(
      (await who.tool("set_secret", { name: "TEMP_KEY", value: "temporary-test-key" })).isError,
    ).toBe(false)
    expect((await who.tool("read_secret", { name: "TEMP_KEY", reveal: true })).text).toContain(
      "temporary-test-key",
    )
    expect((await who.tool("remove_secret", { name: "TEMP_KEY" })).isError).toBe(false)
  }
  expect(
    (await ann.ask("POST", "/api/secrets/read", { name: "REEF_KEY", reveal: true })).body.value,
  ).toBe(value)
})

test("a value is its name in every tool's answer, the log and what a job prints, but where it was asked for", async () => {
  const text = `the key is ${value}, and in JSON ${JSON.stringify({ value })}`
  const doc = JSON.parse((await ann.tool("create_doc", { title: `Key ${value}`, text })).text)
  const id = doc.doc?.id ?? doc.id
  for (const said of [
    (await ann.tool("read_doc", { id })).text,
    (await ann.tool("list_docs")).text,
    (await ann.tool("read_doc", { id: value })).text,
    (await ann.tool("read_secret", { name: "REEF_KEY" })).text,
  ]) {
    expect(said).not.toContain("sk-reef")
  }
  expect((await ann.tool("read_doc", { id })).text).toContain("⟨secret REEF_KEY⟩")
  // The person reads their own doc as it is.
  expect((await ann.ask("GET", `/api/docs/${id}`)).body.doc?.text ?? "").toContain("sk-reef")

  const got = await ann.tool("read_secret", { name: "REEF_KEY", reveal: true })
  expect(JSON.parse(got.text).value).toBe(value)
  const [kept] = (await ann.ask("GET", "/api/secrets")).body.secrets
  expect(kept).toMatchObject({ readBy: "an MCP client" })

  const code = `import { Effect, Redacted } from "effect"
import { Script, secret } from "throne"
export default Script.make("keyed", { run: Effect.fn(function* () {
  const key = Redacted.value(yield* secret("REEF_KEY"))
  console.log("with " + key)
  return { key, long: key.length }
}) })
`
  await ann.tool("create_job", { name: "keyed", code, settings: { secrets: ["REEF_KEY"] } })
  const { run } = JSON.parse((await ann.tool("run_job", { job: "keyed" })).text)
  let seen: any
  for (let n = 0; n < 200 && !seen?.run?.ended_at; n++) {
    await Bun.sleep(50)
    seen = (await ann.ask("GET", `/api/runs/${run.id}`)).body
  }
  expect(seen.run).toMatchObject({ status: "succeeded" })
  expect(seen.output.long).toBe(value.length)
  expect(JSON.stringify(seen)).not.toContain("sk-reef")
  const { log } = (await ann.ask("GET", `/api/runs/${run.id}/log`)).body
  expect(log).toContain("with ")
  expect(log).not.toContain("sk-reef")
  expect((await ann.ask("GET", "/api/secrets")).body.secrets[0]).toMatchObject({
    usedBy: ["keyed"],
    readBy: "job keyed",
  })
  expect(printed()).not.toContain("sk-reef")
}, 60_000)

test("what needs a machine says so", async () => {
  const vault = "need a machine of your own"
  for (const [method, path, body] of [
    ["PUT", "/api/secrets", { name: "OP", value: "op://Vault/item/field" }],
    ["POST", "/api/secrets/links", { provider: "1password", vault: "V", mode: "keys" }],
    ["POST", "/api/secrets/import", { item: "op://V/i" }],
    ["POST", "/api/secrets/login", { login: "x" }],
  ] as const) {
    const { status, body: said } = await ann.ask(method, path, body)
    expect({ path, status }).toEqual({ path, status: 409 })
    expect(said.error).toContain(vault)
  }
  expect((await ann.ask("GET", "/api/secrets/links")).body.note).toContain(vault)
  const sent = await ann.ask("PUT", "/api/secrets", {
    name: "S",
    value: "some-value",
    send: { host: "api.example.com", header: "x-key" },
  })
  expect({ status: sent.status, error: sent.body.error }).toMatchObject({ status: 409 })
  expect(sent.body.error).toContain("tap")
  expect(await names()).toEqual(["REEF_KEY"])
})
