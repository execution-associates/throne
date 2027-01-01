import { afterEach, expect, test, vi } from "vitest"
import { answerAsk, answerAsks, oneAtATime, queueToTerminal, sendToTerminal } from "./client.ts"

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

test("what is read again and again is asked for once at a time, and anew once it has come", async () => {
  vi.useFakeTimers()
  const asked: Array<{ resolve: (n: number) => void; reject: (error: Error) => void }> = []
  const read = (what = "chat t1") =>
    oneAtATime(what, () => {
      return new Promise<number>((resolve, reject) => asked.push({ resolve, reject }))
    })
  const both = [read(), read()]
  expect(asked).toHaveLength(1)
  // Another chat's, or from another line on, is another read.
  void read("chat t2")
  expect(asked).toHaveLength(2)
  asked[0]!.resolve(1)
  expect(await Promise.all(both)).toEqual([1, 1])
  const next = read()
  expect(asked).toHaveLength(3)
  // One that takes too long holds up nothing.
  vi.advanceTimersByTime(10_001)
  const beside = read()
  expect(asked).toHaveLength(4)
  asked[2]!.reject(new Error("lost"))
  await expect(next).rejects.toThrow("lost")
  // The one that was given up on takes nothing from the one after it.
  void read()
  expect(asked).toHaveLength(4)
  asked[3]!.resolve(2)
  expect(await beside).toBe(2)
})

test("what the page says of the person's own Chrome is in the address it sends to", async () => {
  const asked: string[] = []
  vi.stubGlobal("fetch", async (url: string | URL | Request) => {
    asked.push(String(url instanceof Request ? url.url : url))
    return Response.json({})
  })
  for (const lets of [true, false, undefined]) {
    asked.length = 0
    await sendToTerminal("t1", "x", true, undefined, lets)
    await queueToTerminal("t1", "x", undefined, lets)
    await answerAsk("a1", { choice: "yes" }, lets)
    await answerAsks([{ ask: "a1", choice: "yes" }], lets)
    expect(asked.map((one) => new URL(one, "http://page").search)).toEqual(
      // Not 1: a page from before it marked its buttons says that, and it lets nothing.
      Array(4).fill(lets === undefined ? "" : `?own_chrome=${lets ? 2 : 0}`),
    )
    asked.length = 0
    await sendToTerminal("t1", "x", true, undefined, lets, "?shell=b1")
    await queueToTerminal("t1", "x", undefined, lets, "?shell=b1")
    expect(asked.map((one) => new URL(one, "http://page").search)).toEqual(
      Array(2).fill(lets === undefined ? "?shell=b1" : `?own_chrome=${lets ? 2 : 0}&shell=b1`),
    )
  }
})
