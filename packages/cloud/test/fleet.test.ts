// The fleet's live stream as an open page reads it, and that a page which is only open keeps no
// machine awake.
import { expect, test } from "bun:test"
import { FleetWatch } from "../src/agents/pages.ts"
import { as, base, useMachines } from "./running.ts"
import { script, vars } from "./outside.ts"

useMachines(vars)
const ann = as("account-ann-1")

/** An open page: every fleet it was told. */
const page = async (whose: string, path = "/api/fleet") => {
  const stop = new AbortController()
  const answer = await fetch(`${base}${path}`, {
    headers: { "x-test-account": whose, "x-test-person": "1", accept: "text/event-stream" },
    signal: stop.signal,
  })
  expect(answer.headers.get("content-type")).toBe("text/event-stream")
  const told: any[] = []
  void (async () => {
    let left = ""
    for await (const bytes of answer.body!.pipeThrough(new TextDecoderStream())) {
      const parts = (left + bytes).split("\n\n")
      left = parts.pop()!
      for (const one of parts) if (one.startsWith("data: ")) told.push(JSON.parse(one.slice(6)))
    }
  })().catch(() => undefined)
  return { told, close: () => stop.abort() }
}
const until = async (look: () => unknown, ms = 45_000) => {
  for (const over = Date.now() + ms; !look(); await Bun.sleep(40))
    if (Date.now() > over) throw new Error("not in time")
}
const start = async (prompt: string) =>
  (await ann.ask("POST", "/api/agents", { prompt, scratch: true })).body.address as string
const state = (fleet: any, address: string) =>
  fleet?.terminals.find((one: any) => one.address === address)?.status.state

test("an open page hears of each change, whoever makes it, and of nobody else's", async () => {
  const [one, two, theirs] = await Promise.all([
    page("account-ann-1"),
    page("account-ann-1"),
    page("account-bo-22"),
  ])
  await until(() => one.told.length > 0 && two.told.length > 0 && theirs.told.length > 0)
  expect(one.told[0]).toMatchObject({ connected: true, terminals: [] })
  script("wave", ["Waved."])
  const address = await start("wave")
  for (const { told } of [one, two]) {
    await until(() => state(told.at(-1), address) === "done")
    // Another number each time: the page reads then, and not by the clock.
    const news = told.map((fleet) => fleet.news)
    expect(news.toSorted((a, b) => a - b)).toEqual(news)
    expect(new Set(news).size).toBeGreaterThan(1)
  }
  const { news } = one.told.at(-1)
  await ann.ask("POST", "/api/docs", { title: "Reef", text: "x" })
  await until(() => one.told.at(-1).news > news)
  expect(theirs.told).toHaveLength(1)
  for (const open of [one, two, theirs]) open.close()
}, 60_000)

test("a machine sleeps under an open page, and the page hears of what comes after", async () => {
  const open = await page("account-ann-1")
  script("rest", ["Resting."])
  const address = await start("rest")
  await until(() => state(open.told.at(-1), address) === "done")
  // Counted from when the machine began: another number is another life of it.
  const life = async () =>
    (await ann.ask("GET", `/api/terminals/${address}/stream`)).body.next as number
  const first = await life()
  await Bun.sleep(1000)
  expect(await life()).toBe(first)
  const heard = open.told.length
  await Bun.sleep(16_000)
  expect(await life()).not.toBe(first)
  // It was woken by the question, and had no news of it.
  expect(open.told.length).toBe(heard)
  await ann.ask("POST", "/api/terminals/rename", { terminal: address, title: "Rested" })
  await until(() => open.told.at(-1).terminals.some((one: any) => one.title === "Rested"))
  open.close()
}, 60_000)

test("a stream that never has news asks nothing of the machine", async () => {
  const open = await page("account-nobody-1", "/api/themes/stream")
  expect(open.told).toEqual([])
  open.close()
  const socket = new WebSocket(`${base.replace("http", "ws")}/ws/mods?t=t1`, {
    headers: { "x-test-account": "account-nobody-1", "x-test-person": "1" },
  } as never)
  await until(() => socket.readyState === WebSocket.OPEN)
  await Bun.sleep(200)
  expect(socket.readyState).toBe(WebSocket.OPEN)
  socket.close()
  // A machine's page has its streams over one socket: here there is none, and each is its own.
  const live = new WebSocket(`${base.replace("http", "ws")}/ws/live`, {
    headers: { "x-test-account": "account-nobody-1", "x-test-person": "1" },
  } as never)
  await until(() => live.readyState === WebSocket.CLOSED)
})

test("a page joins before the guard's count of the previous fleet comes back", async () => {
  const watch = new FleetWatch()
  const count = Promise.withResolvers<number>()
  const previous = watch.tell(() => count.promise)
  watch.opened()
  count.resolve(0)
  await previous
  let heard = 0
  await watch.tell(async () => ++heard)
  expect(heard).toBe(1)
  await watch.tell(async () => 0)
  await watch.tell(async () => ++heard)
  expect(heard).toBe(1)
})
