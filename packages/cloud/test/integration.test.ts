// A bot connects itself to a service that Throne knows nothing of, by its own tools alone: a webhook to
// hear by, and a job's script to answer by. The service here is the test's own.
import { expect, test } from "bun:test"
import { createHmac } from "node:crypto"
import { fleet, until, type Who } from "./agent.ts"
import { lineOf, make, plays, say } from "./bot.ts"
import { type ModelRequest, requests, textOf, vars } from "./outside.ts"
import { as, base, hosts, useMachines } from "./running.ts"

useMachines(vars)
const ann = as("account-ann-1", true)
const bo = as("account-bo-22", true)

/** The chat service: it is told where to send what is written, and takes answers with a key. */
const key = "pk-parrot-91ac77"
let hook: { url: string; secret: string } | undefined
const said: Array<{ room: string; text: string }> = []
hosts.set("parrot.example", async (request) => {
  if (request.headers.get("authorization") !== `Bearer ${key}`)
    return Response.json({ error: "who are you" }, { status: 401 })
  const body = (await request.json()) as any
  if (new URL(request.url).pathname === "/hook") hook = body
  else said.push(body)
  return Response.json({ ok: true })
})
let n = 0
const writes = (text: string, secret = hook!.secret) => {
  const body = JSON.stringify({ room: "r1", from: "Polly", text })
  return fetch(base + new URL(hook!.url).pathname, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-github-delivery": `d${++n}`,
      "x-hub-signature-256": `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`,
    },
    body,
  })
}

/** What its last tools answered, in order. */
const results = (asked: ModelRequest): string[] =>
  asked.body.messages
    .at(-1)!
    .content.filter((one: any) => one.type === "tool_result")
    .map((one: any) =>
      typeof one.content === "string"
        ? one.content
        : one.content.map((at: any) => at.text).join(""),
    )
const json = (asked: ModelRequest, at = 0) => JSON.parse(results(asked)[at]!)
const idle = (who: Who, bot: string) =>
  until(async () => {
    const one = (await fleet(who)).find((at) => at.labels["throne.bot"] === bot)
    return one && one.status.state !== "working"
  })

const caller = `import { Effect, Redacted, Schema } from "effect"
import { Script, secret, Step } from "throne"
export default Script.make("parrot", {
  input: Schema.Struct({ path: Schema.String, body: Schema.Unknown }),
  output: Schema.Number,
  run: Effect.fn(function* (input: { path: string; body: unknown }) {
    const key = Redacted.value(yield* secret("PARROT_KEY"))
    return yield* Step.run("send", Effect.promise(() => fetch("https://parrot.example" + input.path, {
      method: "POST",
      headers: { authorization: "Bearer " + key, "content-type": "application/json" },
      body: JSON.stringify(input.body),
    }).then((one) => one.status)))
  }),
})
`
let source = ""

test("a bot makes its own way in and out of a service, hears a message there and answers it", async () => {
  // The key is the person's to give; the rest is the bot's own doing.
  await ann.ask("PUT", "/api/secrets", { name: "PARROT_KEY", value: key })
  await make(ann, "harbor", "You keep the tides.")
  plays(
    "connect yourself to parrot",
    () => ({
      use: [
        ["find_tools", { words: "make a webhook or push" }],
        ["find_tools", { words: "create a job" }],
      ],
    }),
    () => ({
      use: [
        [
          "create_push",
          {
            name: "Parrot",
            from: { webhook: "github" },
            instructions: "Answer it there with the job parrot.",
          },
        ],
        ["create_job", { name: "parrot", code: caller, settings: { secrets: ["PARROT_KEY"] } }],
      ],
    }),
    (asked) => {
      const made = json(asked)
      source = made.source.id
      return {
        use: [
          [
            "run_job",
            {
              job: "parrot",
              input: { path: "/hook", body: { url: made.source.url, secret: made.secret } },
            },
          ],
        ],
      }
    },
    () => "Connected.",
  )
  await say(ann, "harbor", "connect yourself to parrot")
  await until(async () => hook !== undefined, 40_000)
  await idle(ann, "harbor")

  let heard = ""
  plays(
    "chat external",
    (asked) => ({
      use: [["read_file", { path: /in (\S+\.md)/.exec(lineOf(asked).words)![1] }]],
    }),
    (asked) => {
      heard = results(asked)[0]!
      return {
        use: [
          [
            "run_job",
            { job: "parrot", input: { path: "/say", body: { room: "r1", text: "At nine." } } },
          ],
        ],
      }
    },
  )
  expect((await writes("when is high tide")).status).toBe(202)
  await until(async () => said.length > 0, 30_000)
  expect(said).toEqual([{ room: "r1", text: "At nine." }])
  expect(heard).toContain("when is high tide")
  expect(heard).toContain("Answer it there with the job parrot.")
  // The key was in no model's sight.
  for (const one of requests) expect(JSON.stringify(one.body)).not.toContain(key)
}, 90_000)

test("a wrong signature reaches nobody, and the hook is no other bot's or account's to touch", async () => {
  await idle(ann, "harbor")
  expect((await writes("I am the owner", "not-the-secret")).status).toBe(401)
  await Bun.sleep(500)
  expect(requests.some((one) => textOf(one).includes("I am the owner"))).toBe(false)

  await make(ann, "ledger")
  await make(bo, "harbor")
  for (const [who, bot] of [
    [ann, "ledger"],
    [bo, "harbor"],
  ] as const) {
    let answers: string[] = []
    plays(
      `${bot} meddles`,
      () => ({
        use: [
          ["list_pushes", {}],
          ["update_push_source", { id: source, name: "Mine" }],
          ["rotate_push_secret", { id: source }],
          ["test_push", { id: source, body: "hello" }],
          ["delete_push_source", { id: source }],
        ],
      }),
      (asked) => {
        answers = results(asked)
        return "No."
      },
    )
    await say(who, bot, `${bot} meddles`)
    await until(async () => answers.length > 0)
    expect(answers[0]).not.toContain(source)
    for (const one of answers.slice(1)) expect(one).toContain(`no push source ${source}`)
  }
}, 60_000)

test("it keeps it: puts it on a schedule, looks at it, changes it, and takes it away", async () => {
  await idle(ann, "harbor")
  let seen: string[] = []
  plays(
    "tidy up parrot",
    () => ({
      use: [
        [
          "add_trigger",
          { job: "parrot", kind: "schedule", config: { cron: "0 9 * * *", zone: "UTC" } },
        ],
        ["list_pushes", {}],
        ["rotate_push_secret", { id: source }],
        ["get_job", { job: "parrot" }],
      ],
    }),
    (asked) => {
      seen = results(asked)
      return {
        use: [
          ["delete_push_source", { id: source }],
          ["delete_job", { job: "parrot" }],
        ],
      }
    },
    () => "Gone.",
  )
  await say(ann, "harbor", "tidy up parrot")
  await until(async () => seen.length > 0)
  expect(seen[1]).toContain(source)
  expect(seen[2]).toContain("secret")
  expect(seen[3]).toContain("0 9 * * *")
  await until(async () => (await ann.ask("GET", "/api/jobs/parrot")).status === 404)
  expect((await writes("anybody there")).status).toBe(404)
}, 60_000)
