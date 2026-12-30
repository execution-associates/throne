import { Effect } from "effect"
import { expect, test, vi } from "vitest"

const sent: unknown[] = []
vi.mock("./agent/page-bridge.ts", async (whole) => ({
  ...(await whole<typeof import("./agent/page-bridge.ts")>()),
  sendToPage: (_page: string, _id: string, data: unknown) => sent.push(data) && 1,
}))
const { DeliverPageMessage } = await import("./commands.ts")

test("a message that comes by two of the page's streams reaches its frame once, and counts once", async () => {
  const told: unknown[] = []
  vi.stubGlobal("fetch", async (_: unknown, init?: RequestInit) => {
    told.push(JSON.parse(String(init?.body)))
    return Response.json({})
  })
  const gets = (receipt: string, data: string, message?: string) =>
    Effect.runPromise(
      DeliverPageMessage.make({
        page: "t1",
        id: "p1",
        data,
        receipt,
        ...(message === undefined ? {} : { message }),
      }).effect as Effect.Effect<unknown>,
    )
  await gets("r1", "sail", "m1")
  await gets("r2", "sail", "m1")
  // Said twice it is two, and an earlier throne names none.
  await gets("r3", "sail", "m2")
  await gets("r4", "old")
  await gets("r5", "old")
  expect(sent).toEqual(["sail", "sail", "old", "old"])
  expect(told).toEqual([
    { receipt: "r1", frames: 1 },
    { receipt: "r2", frames: 0 },
    { receipt: "r3", frames: 1 },
    { receipt: "r4", frames: 1 },
    { receipt: "r5", frames: 1 },
  ])
  vi.unstubAllGlobals()
})
