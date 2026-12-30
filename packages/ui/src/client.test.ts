import { afterEach, expect, test, vi } from "vitest"
import { oneAtATime } from "./client.ts"

afterEach(() => void vi.useRealTimers())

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
