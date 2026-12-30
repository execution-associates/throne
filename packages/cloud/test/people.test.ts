// Somebody whom a machine's owner lets in: known by the door's word alone, and what they start is theirs.
import { expect, test } from "bun:test"
import { said, stands, start, tool, until } from "./agent.ts"
import { textOf, script, vars } from "./outside.ts"
import { as, base, onDisk, useMachines } from "./running.ts"

useMachines(vars)
const whose = "account-ann-1"
const [cy, dee] = ["c".repeat(20), "d".repeat(20)]
const ann = as(whose, true)
const hers = as(whose, true, cy)
const people = async (...others: string[]) => {
  const got = await fetch(base, {
    method: "POST",
    headers: { "x-test-account": whose, "x-test-people": "1" },
    body: JSON.stringify({
      owner: "Ann",
      others: others.map((id) => ({ id, name: `P ${id[0]}` })),
    }),
  })
  expect(got.status).toBe(200)
}
const worksFor = () =>
  onDisk("works_for").map(({ kind, ref, person }) => `${kind} ${ref} ${String(person)[0]}`)

test("nobody is let in whom the door doesn't know, whatever they say they are", async () => {
  await ann.ask("POST", "/api/docs", { title: "Reef", text: "x" })
  expect((await hers.ask("GET", "/api/docs")).status).toBe(403)
  await people(cy)
  expect((await hers.ask("GET", "/api/docs")).body.docs).toHaveLength(1)
  expect((await as(whose, true, dee).ask("GET", "/api/docs")).status).toBe(403)
  // Another account's machine knows nothing of her.
  expect((await as("account-bo-22", true, cy).ask("GET", "/api/docs")).status).toBe(403)
  // A program with her token is hers as well.
  expect((await as(whose, false, cy).ask("GET", "/api/docs")).status).toBe(200)
}, 60_000)

test("what is one person's own is refused to her until it has a place for hers, and no word of hers changes who asks", async () => {
  for (const [method, path] of [
    ["GET", "/api/appearance"],
    ["GET", "/api/ui-state"],
    ["GET", "/api/pins"],
    ["GET", "/api/chat/me"],
  ] as const) {
    expect({ path, status: (await ann.ask(method, path)).status }).toEqual({ path, status: 200 })
    expect({ path, status: (await hers.ask(method, path)).status }).toEqual({ path, status: 403 })
    const said = await hers.get(`${path}?who=owner&person=owner`, {
      method,
      headers: { "throne-who": "owner", "x-throne-who": "owner", "x-throne-terminal": "t1" },
    })
    expect(said.status).toBe(403)
  }
  // Of a socket the same, said before it is one.
  for (const path of ["/ws/shell", "/ws/browser", "/ws/net/"])
    expect((await hers.get(path, { headers: { upgrade: "websocket" } })).status).toBe(403)
  // A stream that the door answers itself is asked the same, as the socket that it is behind it.
  const events = { headers: { accept: "text/event-stream" } }
  const chat = await hers.get("/api/chat/stream", events)
  await chat.body?.cancel()
  expect(chat.status).toBe(403)
  const fleet = await hers.get("/api/fleet", events)
  await fleet.body?.cancel()
  expect(fleet.status).toBe(200)
  expect((await hers.tool("get_appearance")).isError).toBe(true)
}, 60_000)

test("an agent works for whoever started it or wrote to it last, and what it starts does too", async () => {
  script("begin the tide", (asked) =>
    textOf(asked).includes("tool_result")
      ? "Begun."
      : { use: [["create_job", { name: "tide", code: job }]] },
  )
  script("mine", ["Yes."])
  const [first, second] = [await start(hers, "begin the tide"), await start(ann, "mine")]
  await stands(ann, first, "done")
  expect(await said(ann, first)).toContain("Begun.")
  const { id } = (await tool(ann, "get_job", { job: "tide" })).job ?? {}
  await until(async () => worksFor().length === 2)
  expect(worksFor().toSorted()).toEqual([`agent ${first} c`, `job ${id} c`].toSorted())
  // An agent of the owner's that she writes to is at her word from then on, and back at theirs.
  await stands(ann, second, "done")
  await hers.ask("POST", `/api/terminals/${second}/send`, { text: "mine" })
  await until(async () => worksFor().includes(`agent ${second} c`))
  await stands(ann, second, "done")
  await ann.ask("POST", `/api/terminals/${second}/send`, { text: "mine" })
  await until(async () => !worksFor().includes(`agent ${second} c`))
}, 100_000)

test("once she is let in no more all she has open ends, and what worked for her is the owner's", async () => {
  await people(cy)
  const open = await hers.get("/api/fleet", { headers: { accept: "text/event-stream" } })
  expect(open.status).toBe(200)
  const over = open.text()
  await people()
  await over
  expect((await hers.ask("GET", "/api/docs")).status).toBe(403)
  expect((await hers.get("/api/fleet", { headers: { accept: "text/event-stream" } })).status).toBe(
    403,
  )
  expect(worksFor()).toEqual([])
  // Let in again, she is let in: with nothing of what was.
  await people(cy)
  expect((await hers.ask("GET", "/api/docs")).status).toBe(200)
  expect(worksFor()).toEqual([])
}, 60_000)

const job = `import { Effect } from "effect"
import { Script } from "throne"
export default Script.make("tide", { run: Effect.fn(function* () { return { at: 1 } }) })
`
