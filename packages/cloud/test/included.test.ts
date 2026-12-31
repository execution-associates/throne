// Change the catalogue under a real machine, keeping its disk, and carry on at the same addresses.
import { expect, test } from "bun:test"
import { fleet, ownAccount, said, send, stands, start, tool, until, uses } from "./agent.ts"
import { meter, release, requests, script, textOf, vars } from "./outside.ts"
import { as, change, cut, deploy, start as restart, useMachines } from "./running.ts"

useMachines(vars)
const person = as("account-models", true)
const program = as("account-models")

test("a model change keeps conversations, settings and usage, with effort set between calls", async () => {
  const saved = await person.ask("POST", "/api/agents/defaults", {
    claudeModel: "former-large",
    claudeEffort: "off",
  })
  expect(saved.body).toMatchObject({ claudeModel: "model-large", claudeEffort: "off" })
  const settings = (await person.ask("GET", "/api/fallbacks")).body
  expect(
    (
      await person.ask("PUT", "/api/fallbacks", {
        was: settings,
        policy: settings.policy,
        chains: {
          "included/model-large": ["included/model-small", "mine/large"],
          "mine/other": ["included/model-large", "included/model-small"],
        },
      })
    ).status,
  ).toBe(200)
  expect(
    (
      await person.ask("POST", "/api/bots", {
        name: "pilot",
        model: "former-large",
        args: ["--effort", "low"],
        autostart: false,
      })
    ).body.bot,
  ).toMatchObject({ model: "model-large", args: ["--effort", "low"] })
  script("a chart of the bay", [{ hang: "A quiet harbour." }])
  const agent = await start(person, "a chart of the bay")
  const first = await until(async () =>
    requests.find((one) => textOf(one).includes("a chart of the bay")),
  )
  const choose = (effort: string, who = person) =>
    who.ask("POST", "/api/agents/effort", { agent, effort })
  try {
    expect(first.body.output_config?.effort).toBe("off")
    expect((await choose("high", program)).status).toBe(403)
    expect((await choose("unknown")).status).toBe(400)
    expect((await choose("medium")).body).toEqual({ address: agent, effort: "high" })
  } finally {
    release()
  }
  await stands(person, agent, "done")
  const spent = await until(async () => meter.spent.find((entry) => entry.agent === agent))
  const old = await start(person, "a note to resume", { model: "model-small" })
  await stands(person, old, "done")
  const { parked } = (await person.ask("POST", "/api/terminals/park", { terminal: old })).body
  await person.ask("POST", "/api/providers/available", {
    model: "included/current",
    available: false,
  })
  await cut()
  // A legacy answer predates the explicit author field. Its original model still identifies it.
  change(`UPDATE cloud_lines SET record=json_insert(json_remove(record,'$.asked'),
    '$.message.content[#]',json('{"type":"thinking","thinking":"former thought"}'),
    '$.message.content[#]',json('{"type":"redacted_thinking","data":"former signature"}'))
    WHERE record->>'type'='assistant' AND record LIKE '%A quiet harbour.%'`)
  deploy({
    MODELS: JSON.stringify([
      {
        id: "current",
        name: "Current",
        aliases: ["model-large", "model-small"],
        context: 200_000,
        max_tokens: 4000,
        efforts: ["off", "low", "high", "max"],
      },
    ]),
  })
  await restart()
  const disable = await person.ask("POST", "/api/providers/available", {
    model: "included/model-large",
    available: false,
  })
  expect(disable.body.error).toContain("stays available")
  expect((await person.ask("GET", "/api/agents/defaults")).body).toMatchObject({
    claudeModel: "current",
    claudeEffort: "off",
  })
  expect((await person.ask("GET", "/api/fallbacks")).body.chains).toEqual({
    "included/current": ["mine/large"],
    "mine/other": ["included/current"],
  })
  expect((await stands(person, agent, "done")).labels).toMatchObject({
    "throne.model": "current",
    "throne.effort": "high",
  })
  expect(await said(person, agent)).toContain("former thought")
  await send(person, agent, "what was it like?")
  await stands(person, agent, "done")
  const next = requests.at(-1)!
  expect(next.body).toMatchObject({ model: "current", output_config: { effort: "high" } })
  expect(textOf(next)).toContain("A quiet harbour.")
  expect(textOf(next)).not.toMatch(/former thought|former signature/)
  expect(meter.spent.filter((one) => one.id === spent.id).map((one) => one.model)).toEqual([
    "model-large",
  ])
  expect((await choose("")).status).toBe(200)
  await send(person, agent, "use the usual level")
  await stands(person, agent, "done")
  expect(requests.at(-1)!.body.output_config).toBeUndefined()
  const resumed = await person.ask("POST", `/api/parked/${parked.id}/resume`, {
    message: "read the note",
  })
  expect((await stands(person, resumed.body.address, "done")).labels["throne.model"]).toBe(
    "current",
  )
  expect(await said(person, resumed.body.address)).toContain("a note to resume")
  expect((await person.ask("POST", "/api/bots/pilot/start", {})).status).toBe(200)
  const bot = await until(async () =>
    (await fleet(person)).find((one) => one.labels["throne.bot"] === "pilot"),
  )
  expect(bot.labels).toMatchObject({ "throne.model": "current", "throne.effort": "low" })
  script("delegate charting", [
    uses("create_agent", { model: "model-small", effort: "xhigh", prompt: "chart the cape" }),
    "Done.",
  ])
  await stands(person, await start(person, "delegate charting"), "done")
  const child = await until(async () =>
    requests.find(
      (one) => textOf(one).includes("chart the cape") && one.body.output_config?.effort === "max",
    ),
  )
  expect(child.body.model).toBe("current")
}, 120_000)

test("a disabled default falls back on direct and scheduled starts, while explicit choices stay strict", async () => {
  const user = as("account-defaults", true)
  const set = (args: object) => user.ask("POST", "/api/agents/defaults", args)
  // Install an account, choose it, and disable just the model while the account remains connected.
  expect((await ownAccount(user, "sk-the-account-11111111")).status).toBe(200)
  expect((await set({ claudeModel: "mine/big" })).status).toBe(200)
  expect(
    (await user.ask("POST", "/api/providers/available", { model: "mine/big", available: false }))
      .status,
  ).toBe(200)
  expect((await set({ claudeEffort: "high" })).body).toMatchObject({
    claudeModel: "mine/big",
    claudeEffort: "high",
  })
  expect((await set({ claudeModel: "absent" })).status).toBe(400)
  expect(
    (await user.ask("POST", "/api/agents", { prompt: "explicit", model: "mine/big" })).status,
  ).toBe(400)
  const first = (await user.ask("GET", "/api/harnesses")).body.harnesses[0].models[0]
  const direct = await start(user, "direct on the default")
  expect((await stands(user, direct, "done")).labels).toMatchObject({
    "throne.model": first,
    "throne.effort": "high",
  })
  await tool(user, "create_job", {
    name: "look",
    code: `import {Effect} from "effect"
import {Script, agent} from "throne"
export default Script.make("look",{run:Effect.fn(function* () {
  const started = yield* agent({repo:"scratch",prompt:"scheduled on the default"})
  return {address: started.address}
})})`,
  })
  await tool(user, "add_trigger", {
    job: "look",
    kind: "schedule",
    config: { once_at: new Date(Date.now() + 1500).toISOString() },
  })
  const scheduled = await until(
    async () => (await user.ask("GET", "/api/runs?job=look")).body.runs[0],
  )
  expect(scheduled.trigger_kind).toBe("schedule")
  const result = await until(async () => {
    const { body } = await user.ask("GET", `/api/runs/${scheduled.id}`)
    return body.run.ended_at && body
  })
  expect(result.run.status).toBe("succeeded")
  expect((await stands(user, result.output.address, "done")).labels).toMatchObject({
    "throne.model": first,
    "throne.effort": "high",
  })
}, 60000)

test("a bot can turn off autostart after its account is removed, including from the whole setup form", async () => {
  const user = as("account-bot-model", true)
  expect((await ownAccount(user, "sk-the-account-22222222")).status).toBe(200)
  const model = "mine/big"
  expect(
    (await user.ask("POST", "/api/bots", { name: "scout", model, autostart: true })).status,
  ).toBe(200)
  expect((await ownAccount(user)).status).toBe(200)
  const patch = (args: object) => user.ask("PATCH", "/api/bots/scout", args)
  expect((await patch({ autostart: false })).body.bot).toMatchObject({ model, autostart: false })
  expect(
    (await user.ask("POST", "/api/bots", { name: "scout", model, args: [], autostart: false })).body
      .bot,
  ).toMatchObject({
    model,
    autostart: false,
  })
  expect((await patch({ args: ["--effort", "high"] })).status).toBe(400)
  expect((await patch({ model: "unknown" })).status).toBe(400)
  expect((await patch({ model: null })).status).toBe(200)
}, 60000)
