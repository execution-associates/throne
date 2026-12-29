// What the site does with a whole machine: takes everything out for its person, stops it and lets it
// go on, and deletes it.
import { expect, test } from "bun:test"
import { as, base, start, stop, useMachines } from "./running.ts"

useMachines()
const ann = as("account-ann-1")
const bo = as("account-bo-22")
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
  const made = await ann.ask("POST", "/api/docs", { title: "Reef", text: "Two moorings." })
  expect(made.status).toBe(201)
  await ann.tool("ask_user", { question: "Paint the buoy?" })
  const job = await ann.tool("create_job", { name: "tide", code: waits })
  expect(job.isError).toBe(false)
  // Its key is kept sealed, and shown this once.
  const hook = await ann.tool("add_trigger", { job: "tide", kind: "webhook", auth: "github" })
  expect(hook.isError).toBe(false)
  const key = (JSON.parse(hook.text) as { webhook: { key: string } }).webhook.key
  expect(key.length).toBeGreaterThan(20)
  await bo.ask("POST", "/api/docs", { title: "Barnacle", text: "Not hers." })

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
    text: expect.stringContaining("Two moorings."),
  })
  expect(lines.find((one) => one.table === "agent_asks")!.row.question).toBe("Paint the buoy?")
  const secrets = lines.filter((one) => one.table === "secrets")
  expect(secrets).toHaveLength(1)
  expect(secrets.every((one) => one.row.value === "(not in this file)")).toBe(true)
  expect(text).not.toContain(key)
  expect(text).not.toContain("sealed:")
  expect(text).not.toContain("Barnacle")
})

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
  expect(id).toMatch(/^[0-9a-f]{64}$/)
  expect((await site("account-ann-1", "forget")).status).toBe(200)
  const over = async () => {
    expect((await ann.ask("GET", "/api/docs")).status).toBe(410)
    const { status, text } = await site("account-ann-1", "everything")
    expect([status, text]).toEqual([410, '{"error":"this machine was deleted"}'])
    // Its webhooks name it, and wake nothing.
    const hook = await fetch(`${base}/hooks/jobs/trg_x/${id}`, { method: "POST", body: "{}" })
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

test("none of it is done for what is no account's id", async () => {
  for (const does of ["machine", "rest", "everything", "forget"])
    expect((await site("../bo", does)).status).toBe(500)
})
