import { expect, test } from "vitest"
import { readOffers } from "./offers.ts"

const says = (body: BodyInit | null, status = 200) =>
  readOffers(async () => new Response(body, { status }), 60)
const list = (offers: unknown) => says(JSON.stringify({ offers }))

test("a list of short words is what a machine can do", async () => {
  expect(await list(["GET docs", "POST docs"])).toEqual(["GET docs", "POST docs"])
})

test("anything else is as if it could do nothing", async () => {
  for (const wrong of [null, "GET docs", { includes: 1 }, ["GET docs", 1], [["GET docs"]]])
    expect(await list(wrong)).toEqual([])
  expect(await list(["x".repeat(201)])).toEqual([])
  expect(await list(Array.from({ length: 2001 }, () => "GET docs"))).toEqual([])
  expect(await says("null")).toEqual([])
  expect(await says("<h1>no</h1>")).toEqual([])
  expect(await says('{"offers":["GET docs"]}', 404)).toEqual([])
  expect(await says(null)).toEqual([])
})

test("and nobody waits for one that never ends, or never answers", async () => {
  let left = false
  let sent = 0
  const endless = new ReadableStream<Uint8Array>({
    pull: (to) => {
      sent += 65_536
      to.enqueue(new Uint8Array(65_536).fill(32))
    },
    cancel: () => void (left = true),
  })
  expect(await says(endless)).toEqual([])
  expect(left).toBe(true)
  expect(sent).toBeLessThan(1_000_000)
  expect(await says(new ReadableStream({}))).toEqual([])
  expect(await readOffers(() => new Promise(() => undefined), 30)).toEqual([])
})
