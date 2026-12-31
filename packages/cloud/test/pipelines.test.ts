// Pipelines on the cloud machine: scripts wired to a schedule, a webhook, an event and each other, held,
// watched, cut off and called, over HTTP and MCP on Cloudflare's own runtime.
import { expect, test } from "bun:test"
import { ownAccount, until } from "./agent.ts"
import { requests, textOf, vars } from "./outside.ts"
import { as, cut, hosts, onDisk, printed, start, useMachines } from "./running.ts"

useMachines(vars)
const ann = as("account-ann-1", true)
const bo = as("account-bo-22", true)
type Who = ReturnType<typeof as>

const parts = `import { Schema } from "effect"
import { Pipeline, Script } from "throne"
const Row = Schema.Struct({ id: Schema.String, text: Schema.String, facts: Schema.Struct({ big: Schema.Boolean }) })
export const take = Script.define("take", { input: Schema.Unknown, output: Row })
export const find = Script.define("find", { output: Schema.Array(Row) })
export const mark = Script.define("mark", { input: Row, output: Row })
export const pair = Script.define("pair", { input: Schema.Array(Row), output: Schema.Struct({ ids: Schema.Array(Schema.String) }) })
export const tell = Script.define("tell", { input: Row, output: Schema.Null })
`
const script = (body: string) =>
  `import { Effect } from "effect"\nimport { Step } from "throne"\nimport { find, mark, pair, take, tell } from "./parts.ts"\n${body}\nvoid [Effect, Step, find, mark, pair, take, tell]\n`
const make = async (who: Who, name: string, code: string, more: object = {}) => {
  const { isError, text } = await who.tool("create_job", {
    name,
    code,
    files: { "parts.ts": parts },
    ...more,
  })
  if (isError) throw new Error(text)
  const { job } = JSON.parse(text)
  expect(job.build).toMatchObject({ ok: true })
  return job
}
const fetches = (path: string, of: string) =>
  `Effect.promise(() => fetch("https://sea.example/${path}", { method: "POST", body: JSON.stringify(${of}) }).then((one) => one.json()))`
/** What the scripts told the world outside. */
const told: Array<{ path: string; body: any }> = []
let found: Array<{ id: string; text: string; facts: { big: boolean } }> = []
let slow = 0
hosts.set("sea.example", async (request) => {
  const path = new URL(request.url).pathname.slice(1)
  const body = await request.json()
  told.push({ path, body })
  if (path === "mark" && slow > 0) await Bun.sleep(slow)
  return Response.json(path === "find" ? found.splice(0) : null)
})
const jobs = async (who: Who) => {
  await make(
    who,
    "find",
    script(
      `export default find.handler(() => Step.run("look", ${fetches("find", "{}")}) as never)`,
    ),
  )
  await make(
    who,
    "mark",
    script(
      `export default mark.handler((row) => Step.run("mark", ${fetches("mark", "row")}).pipe(Effect.as({ ...row, text: row.text + "!" })) as never)`,
    ),
  )
  await make(
    who,
    "take",
    script(`export default take.handler((item: any) => Effect.succeed(item.data) as never)`),
  )
  await make(
    who,
    "pair",
    script(
      `export default pair.handler((rows) => Step.run("pair", ${fetches("pair", "rows")}).pipe(Effect.as({ ids: rows.map((one) => one.id) })) as never)`,
    ),
  )
  await make(
    who,
    "tell",
    script(
      `import { agent } from "throne"
export default tell.handler((row) => Effect.gen(function* () {
  if (row.id === "a") yield* agent({repo:"scratch",prompt:"check the tide table"})
  yield* Step.run("tell", ${fetches("tell", "row")})
  return null
}) as never)`,
    ),
  )
}
const wired = (lines: string, name = "tides") =>
  `import { Pipeline } from "throne"\nimport { find, mark, pair, take, tell } from "./parts.ts"\nexport default Pipeline.make("${name}", [${lines}])\nvoid [find, mark, pair, take, tell]\n`
const of = (path: string) => told.filter((one) => one.path === path).map((one) => one.body)

test("what a schedule finds goes from script to script, by a rule, each item once", async () => {
  await jobs(ann)
  // Even when its person's default disappears, a scheduled pipeline can still start an agent.
  expect((await ownAccount(ann, "sk-the-account-44444444")).status).toBe(200)
  expect((await ann.ask("POST", "/api/agents/defaults", { claudeModel: "mine/big" })).status).toBe(
    200,
  )
  expect((await ownAccount(ann)).status).toBe(200)
  found = [
    { id: "a", text: "low", facts: { big: true } },
    { id: "b", text: "high", facts: { big: false } },
  ]
  const job = await make(
    ann,
    "tides",
    wired(`Pipeline.every("1 minute", find).to(mark).decide("size", {
      rules: [{ item: [{ field: "facts.big", op: "is", value: "true" }], outcome: "deliver" }], otherwise: "log" }).on("deliver").to(tell)`),
    { pipeline: true },
  )
  expect(job.spec.pipeline).toBe(true)
  // The page has it: its parts, its lines, and what went along them.
  const { body } = await ann.ask("GET", "/api/pipelines/tides")
  expect(body.parts.map((one: any) => one.kind).toSorted()).toEqual([
    "decide",
    "schedule",
    "script",
    "script",
    "script",
  ])
  await until(async () => of("tell").length === 1, 75_000).catch(async () => {
    throw new Error(
      JSON.stringify([
        told,
        onDisk("push_deliveries").map((one) => [one.state, one.error]),
        printed().slice(-1500),
      ]),
    )
  })
  expect(of("tell")).toEqual([{ id: "a", text: "low!", facts: { big: true } }])
  const asked = await until(async () =>
    requests.find((one) => textOf(one).includes("check the tide table")),
  )
  expect(asked.body.model).toBe("model-large")
  expect(
    of("mark")
      .map((one) => one.id)
      .toSorted(),
  ).toEqual(["a", "b"])
  const runs = await until(async () => {
    const all = (await ann.ask("GET", "/api/runs?job=tides")).body.runs as any[]
    return all.length === 2 && all.every((one) => one.status === "succeeded") && all
  })
  const path = (await ann.ask("GET", `/api/runs/${runs[0].id}`)).body.path
  expect(path.length).toBeGreaterThanOrEqual(2)
}, 120_000)

/** Pushes an item in by the webhook that `create_push` made. */
const pushing = async (who: Who, name: string) => {
  const { source, secret } = JSON.parse(
    (await who.tool("create_push", { name, from: { webhook: "bearer" } })).text,
  )
  return async (row: object) => {
    const got = await fetch(source.url, {
      method: "POST",
      headers: { authorization: `Bearer ${secret}`, "content-type": "application/json" },
      body: JSON.stringify(row),
    })
    expect(got.status).toBeLessThan(300)
  }
}
const row = (id: string, text = "low") => ({ id, text, facts: { big: false } })

test("held, nothing goes on and nothing is lost; released, it goes on where it was", async () => {
  told.length = 0
  const push = await pushing(ann, "harbour")
  await make(ann, "gate", wired(`Pipeline.webhook("harbour").to(take).to(mark).to(tell)`, "gate"), {
    pipeline: true,
  })
  await ann.tool("hold_pipeline", { pipeline: "gate" })
  for (const id of ["x", "y", "z"]) await push(row(id))
  await Bun.sleep(2500)
  expect(told).toEqual([])
  const waiting = (await ann.ask("GET", "/api/pipelines/gate")).body.lines.reduce(
    (sum: number, one: any) => sum + one.waiting,
    0,
  )
  expect(waiting).toBe(3)
  // The power goes while they wait, and while they are on their way.
  await cut()
  await start()
  slow = 1500
  await ann.tool("release_pipeline", { pipeline: "gate" })
  await until(async () => of("mark").length > 0)
  await cut()
  await start()
  slow = 0
  await until(async () => new Set(of("tell").map((one) => one.id)).size === 3, 60_000)
  expect(
    of("tell")
      .map((one) => one.id)
      .toSorted(),
  ).toEqual(["x", "y", "z"])
}, 120_000)

test("items are gathered, and a pipeline that is called answers", async () => {
  told.length = 0
  const push = await pushing(ann, "quay")
  await make(
    ann,
    "crane",
    wired(
      `Pipeline.webhook("quay").to(take).gather({ by: "text", quiet: "2 seconds", most: "20 seconds" }).to(pair)`,
      "crane",
    ),
    { pipeline: true },
  )
  for (const id of ["p", "q"]) await push(row(id, "same"))
  await push(row("r", "other"))
  await until(async () => of("pair").flat().length === 3, 40_000)
  expect(
    of("pair")
      .map((all) => all.map((one: any) => one.id).toSorted())
      .toSorted((a, b) => b.length - a.length),
  ).toEqual([["p", "q"], ["r"]])

  await make(
    ann,
    "grow",
    `import { Pipeline } from "throne"
import { Schema } from "effect"
import { mark, take } from "./parts.ts"
const grow = Pipeline.define("grow", { input: Schema.Unknown, output: Schema.Unknown })
export default grow.wire(({ input, answer }) => [input.to(take).to(mark).to(answer)])`,
    { pipeline: true },
  )
  const { run } = JSON.parse(
    (await ann.tool("run_job", { job: "grow", input: { data: row("g", "small") } })).text,
  )
  const done = await until(async () => {
    const { body } = await ann.ask("GET", `/api/runs/${run.id}`)
    return body.run.ended_at !== null && body
  })
  expect(done).toMatchObject({ run: { status: "succeeded" }, output: { id: "g", text: "small!" } })
}, 90_000)

test("one account's pipelines are not another's", async () => {
  expect((await bo.ask("GET", "/api/pipelines/tides")).status).toBe(404)
  expect((await bo.tool("hold_pipeline", { pipeline: "tides" })).isError).toBe(true)
})

test("one that needs what the cloud has not is refused, and says what to do", async () => {
  const no = await bo.tool("create_job", {
    name: "kept",
    pipeline: true,
    code: `import { Schema } from "effect"
import { Pipeline, Script, Service } from "throne"
const inbox = Service.define("inbox", { emits: Schema.String })
const eat = Script.define("eat", { input: Schema.String, output: Schema.Null })
export default Pipeline.make("kept", [Pipeline.from(inbox).to(eat)])`,
  })
  expect(no.text).toContain("inbox is a service")
  expect(no.text).toContain("a schedule or a webhook in its place")
})
