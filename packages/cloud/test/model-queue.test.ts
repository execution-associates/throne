// A queue in front of the test model. The only callers are the machine's actual agents and bots.
import { expect, test } from "bun:test"
import { fleet, ownAccount, said, send, stands, start, tool, until, uses } from "./agent.ts"
import { make, say } from "./bot.ts"
import { meter, release, requests, script, textOf, vars } from "./outside.ts"
import { as, base, useMachines } from "./running.ts"
import type { TestQueue } from "./door.ts"

useMachines({ ...vars, TEST_QUEUE: "1" })
const person = as("account-queue", true)
const queue = async (id = "", grant = true) =>
  (await (
    await fetch(base, {
      headers: { "x-test-queue": id, ...(grant ? { "x-test-grant": "1" } : {}) },
    })
  ).json()) as ReturnType<TestQueue["state"]>
const ticket = () => until(async () => (await queue()).pending[0])
const notice = async (address: string) =>
  until(async () => {
    const terminal = (await fleet(person)).find((one) => one.address === address)
    const { msg, state } = terminal?.status ?? {}
    return state === "working" && msg?.includes("Waiting for the included model") && msg
  })

test("a retry is still the person's turn, and taking the call clears its wait while it streams", async () => {
  let calls = 0
  script("hold the line", () =>
    ++calls === 1 ? { status: 429, after: 2 } : { hang: "It started." },
  )
  const address = await start(person, "hold the line")
  const first = await ticket()
  expect(first.foreground).toBe(true)
  expect(await notice(address)).toContain("Settings › Models")
  expect(meter.asked).toHaveLength(0)
  await queue(first.id)
  const again = await ticket()
  expect(again.id).not.toBe(first.id)
  expect(again.foreground).toBe(true)
  expect((await queue()).pauses).toEqual([2000])
  await notice(address)
  await queue(again.id)
  try {
    await until(async () =>
      JSON.stringify((await person.ask("GET", `/api/terminals/${address}/stream`)).body).includes(
        "started.",
      ),
    )
    expect((await stands(person, address, "working")).status.msg).toBe("")
  } finally {
    release()
  }
  await stands(person, address, "done")
  await until(async () => meter.spent.some((one) => one.id === again.id))
  expect(meter.asked.map((one) => one.id)).toEqual([first.id, again.id])
  expect(meter.spent.filter((one) => one.id === again.id)).toHaveLength(1)
}, 60_000)

test("timeout saves the message and stops, and interrupt withdraws a later ticket", async () => {
  await ownAccount(person, "sk-test-account-1111")
  const address = await start(person, "remember the tide")
  const first = await ticket()
  expect(await notice(address)).not.toContain("Settings")
  await queue(first.id, false)
  expect((await stands(person, address, "error")).status.msg).toContain(
    "Send another message to continue",
  )
  expect(await said(person, address)).toContain("remember the tide")
  await send(person, address, "go on please")
  await queue((await ticket()).id)
  await stands(person, address, "done")
  expect(textOf(requests.at(-1)!)).toContain("remember the tide")
  await send(person, address, "stop before answering")
  const stopped = await ticket()
  await notice(address)
  await person.ask("POST", `/api/terminals/${address}/interrupt`)
  await until(async () => (await queue()).cancelled.includes(stopped.id))
  expect((await stands(person, address, "idle")).status.msg).toBe("")
  expect(meter.asked.some((one) => one.id === stopped.id || one.id === first.id)).toBe(false)
}, 60_000)

test("a bot hears the person in front, a job and a child agent work in the background", async () => {
  const bot = await make(person, "pilot")
  await say(person, "pilot", "check the compass")
  const chat = await ticket()
  expect(chat.foreground).toBe(true)
  await notice(bot.address)
  await queue(chat.id)
  await tool(person, "create_job", {
    name: "charts",
    code: `import { Effect } from "effect"
import { Script, agent } from "throne"
export default Script.make("charts", { run: Effect.fn(function* () {
  yield* agent({ repo: "scratch", prompt: "read the chart" })
}) })`,
  })
  await tool(person, "run_job", { job: "charts" })
  const job = await ticket()
  expect(job.foreground).toBe(false)
  await queue(job.id)
  script("assign a helper", [uses("create_agent", { prompt: "look for land" }), "Assigned."])
  const parent = await start(person, "assign a helper")
  await queue((await ticket()).id)
  const both = await until(async () => {
    const { pending } = await queue()
    return pending.length === 2 && pending
  })
  expect(both.map((one) => one.foreground).sort()).toEqual([false, true])
  for (const { id } of both) await queue(id)
  await stands(person, parent, "done")
}, 90_000)
