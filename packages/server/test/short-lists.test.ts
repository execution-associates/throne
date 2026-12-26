import { expect, test } from "bun:test"
import { answers, shortArchived, shortJob } from "../src/short-lists.ts"

test("a job in short says what starts it and how it went, and nothing of its script", () => {
  const job = {
    name: "tide",
    description: `${"x".repeat(200)}\nmore`,
    enabled: true,
    owner_kind: "person",
    owner: "you",
    triggers: [{ kind: "schedule" }, { kind: "schedule" }, { kind: "webhook" }],
    next_fire: Date.UTC(2026, 11, 27, 8, 15),
    recent: [{ status: "failed", started_at: Date.UTC(2026, 11, 26, 8, 15) }],
    spec: { code: "secret" },
  } as unknown as Parameters<typeof shortJob>[0]
  const short = JSON.parse(JSON.stringify(shortJob(job)))
  expect(short.about).toHaveLength(140)
  expect(short).toEqual({
    name: "tide",
    about: short.about,
    on: true,
    runs_on: "schedule, webhook",
    next: "2026-12-27T08:15Z",
    last: "failed 2026-12-26T08:15Z",
  })
})

test("words are found in any order and however a name joins them", () => {
  expect(answers("feed intake", "intake-feed", null)).toBe(true)
  expect(answers("intake-feed", "Intake feed")).toBe(true)
  expect(answers(undefined, "anything")).toBe(true)
  expect(answers("intake mail", "intake-feed")).toBe(false)
  expect(
    shortArchived({ id: 1, title: "A", summary: null, machine: null, parkedMs: 0 }).archived,
  ).toBe("1970-01-01T00:00Z")
})
