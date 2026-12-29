// The line before the models (src/agents/line.ts): who goes first, and what comes of a provider that is
// busy for twenty agents at the same moment.
import { expect, test } from "bun:test"
import { Line } from "../src/agents/line.ts"
import { start, until } from "./agent.ts"
import { meter, refuse, requests, script, textOf, vars } from "./outside.ts"
import { as, useMachines } from "./running.ts"

test("six at a time, the person's first, and of what nobody watches two", async () => {
  const line = new Line()
  const went: string[] = []
  const go = async (name: string, rank: "person" | "alone" | "aside") => {
    const place = (await line.place(rank, 10))!
    went.push(name)
    return place
  }
  const aside = await Promise.all([go("a1", "aside"), go("a2", "aside")])
  const third = go("a3", "aside")
  const person = await Promise.all([1, 2, 3, 4].map((n) => go(`p${n}`, "person")))
  const alone = go("w", "alone")
  const last = go("p5", "person")
  await Bun.sleep(5)
  expect(went).toEqual(["a1", "a2", "p1", "p2", "p3", "p4"])
  aside[0]!.leave()
  await last
  expect(went.at(-1)).toBe("p5")
  person[0]!.leave()
  await alone
  person[1]!.leave()
  await third
  expect(went.slice(-3)).toEqual(["p5", "w", "a3"])
})

test("one turned away waits longer each time, holds back who comes after it, and gives up in the end", async () => {
  let now = 0
  const line = new Line(
    () => now,
    () => 0,
  )
  const turned = { times: 0, since: 0 }
  const began = performance.now()
  const paused = line.pause("person", turned)
  let went = false
  void line.place("aside", 1).then(() => (went = true))
  await Bun.sleep(50)
  expect(went).toBe(false)
  expect(await paused).toBe(true)
  await Bun.sleep(1)
  expect(went).toBe(true)
  expect(performance.now() - began).toBeGreaterThan(450)
  const stop = new AbortController()
  const long = line.pause("person", turned, undefined, stop.signal)
  stop.abort()
  expect(await long).toBe(false)
  now = 10 * 60_000
  expect(await line.pause("person", turned)).toBe(false)
})

useMachines({ ...vars, LIMITS: JSON.stringify({ agents_at_once: 30 }) })
const ann = as("account-ann-1", true)

test("twenty agents at once at a provider that takes three: each is answered, and nothing refused is paid", async () => {
  refuse.over = 3
  script(
    "tide table",
    Array.from({ length: 20 }, () => "High at nine."),
  )
  const all = await Promise.all(
    Array.from({ length: 20 }, (_, n) => start(ann, `tide table ${n}.`)),
  )
  await until(async () => {
    const { terminals } = (await ann.ask("GET", "/api/fleet")).body
    const mine = terminals.filter((one: any) => all.includes(one.address))
    return mine.length === 20 && mine.every((one: any) => one.status.state === "done")
  }, 100_000)
  refuse.over = Infinity
  expect(refuse.times).toBeGreaterThan(0)
  const answered = requests.filter((one) => textOf(one).includes("tide table")).length
  expect(answered).toBe(20)
  await until(async () => meter.spent.length === 20 + refuse.times)
  const paid = meter.spent.filter((one) => one.tokens.input + one.tokens.output > 0)
  expect(paid).toHaveLength(20)
}, 120_000)
