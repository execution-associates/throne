import { expect, test } from "vitest"
import { readNow } from "./news.ts"

test("by the clock, where throne says nothing of news", () => {
  const none = {}
  expect(readNow("TickedReads", undefined, none, "")).toBe(none)
})

test("once for each news, and again for another page", () => {
  const first = readNow("TickedTranscript", 1, {}, "/a/t1")!
  expect(first).toEqual({ "TickedTranscript /a/t1": 1 })
  expect(readNow("TickedTranscript", 1, first, "/a/t1")).toBeUndefined()
  const other = readNow("TickedTranscript", 1, first, "/a/t2")!
  expect(other).toEqual({ "TickedTranscript /a/t2": 1 })
  expect(readNow("TickedTranscript", 2, other, "/a/t2")).toEqual({ "TickedTranscript /a/t2": 2 })
})

test("a tick that asks throne nothing goes on by the clock", () => {
  const read = { TickedReads: 1 }
  expect(readNow("Ticked", 1, read, "")).toBe(read)
  expect(readNow("TickedReads", 1, read, "")).toBeUndefined()
})
