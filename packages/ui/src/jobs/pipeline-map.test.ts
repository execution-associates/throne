import { describe, expect, test } from "vitest"
import type { PipelineLine, PipelinePart, PipelineShown } from "./client.ts"
import { drawn, placed } from "./pipeline-map.ts"

const now = Date.parse("2026-12-26T12:00:00Z")
const part = (id: string, more: Partial<PipelinePart> = {}): PipelinePart => ({
  id,
  kind: id.split(":")[0]!,
  name: id.split(":")[1] ?? id,
  ...more,
})
const line = (from: string, to: string, more: Partial<PipelineLine> = {}): PipelineLine => ({
  id: `${from}>${more.on ?? ""}>${to}`,
  from,
  to,
  ...more,
})
const collectors = ["a", "b", "c", "d"].map((name) =>
  part(`service:${name}`, { on: true, state: "healthy", came: 2 }),
)
const shown = (
  parts: PipelinePart[] = [],
  lines: PipelineLine[] = [],
  revision = 1,
): PipelineShown => ({
  pipeline: { name: "duet", revision, live: true, on: true },
  parts: [
    ...collectors,
    part("merge:messages"),
    part("schedule:news", { name: "every 5m" }),
    part("script:news", { on: true }),
    part("script:facts", { on: true }),
    part("decide:triage"),
    part("duet:Claude"),
    part("duet:open-source"),
    ...parts,
  ],
  lines: [
    ...collectors.map((one) => line(one.id, "merge:messages")),
    line("merge:messages", "script:facts"),
    line("script:facts", "decide:triage"),
    line("decide:triage", "duet:Claude", { on: "deliver" }),
    line("decide:triage", "duet:Claude", { on: "digest" }),
    line("schedule:news", "script:news"),
    line("script:news", "duet:open-source"),
    ...lines,
  ],
})
const at = (view: ReturnType<typeof drawn>, id: string) => view.boxes.find((one) => one.id === id)!

describe("a pipeline's map", () => {
  test("many that start alike are one box, with the worst of them, until it is opened", () => {
    const fold = at(drawn(shown(), { now, open: [] }), "fold:merge:messages")
    expect(fold).toMatchObject({
      title: "4 collectors",
      tone: "good",
      detail: "all well · 8 today",
    })
    const ill = shown()
    const one = drawn(
      { ...ill, parts: ill.parts.map((p) => (p.name === "b" ? { ...p, state: "failing" } : p)) },
      { now, open: [] },
    )
    expect(at(one, "fold:merge:messages")).toMatchObject({
      tone: "bad",
      detail: "1 need a look · 8 today",
    })
    const open = drawn(shown(), { now, open: ["fold:merge:messages"] })
    expect(open.boxes.filter((box) => box.kind === "service")).toHaveLength(4)
  })

  test("what starts a script is said on it, and is no box", () => {
    const view = drawn(shown(), { now, open: [] })
    expect(view.boxes.some((one) => one.kind === "schedule")).toBe(false)
    expect(at(view, "script:news").word).toBe("Every 5m")
  })

  test("picking an end dims what does not lead to it; a run, what it did not pass", () => {
    const only = drawn(shown(), { now, open: [], only: "duet:open-source" })
    expect(only.boxes.filter((one) => !one.dim).map((one) => one.id)).toEqual([
      "script:news",
      "duet:open-source",
    ])
    const step = (id: string, ms: number) => ({
      line: id,
      state: "delivered",
      run: null,
      error: null,
      at: now + ms,
      settled: now,
    })
    const path = drawn(shown(), {
      now,
      open: [],
      path: [
        step("service:a>>merge:messages", 0),
        step("merge:messages>>script:facts", 0),
        step("script:facts>>decide:triage", 4000),
      ],
    })
    expect(at(path, "decide:triage").dim).toBe(false)
    expect(at(path, "duet:Claude").dim).toBe(true)
    expect(path.wires.find((one) => one.to === "decide:triage")!.label).toBe("+4s")
  })

  test("beside another revision, what is new and what is gone", () => {
    const next = shown([part("script:shout")], [line("merge:messages", "script:shout")], 2)
    const added = drawn(next, { now, open: [], against: shown() })
    expect(at(added, "script:shout").change).toBe("added")
    expect(at(added, "script:facts").change).toBe(null)
    const gone = drawn(shown(), { now, open: [], against: next })
    expect(at(gone, "script:shout").change).toBe("removed")
    expect(gone.wires.find((one) => one.to === "script:shout")!.change).toBe("removed")
  })

  test("a script that starts by itself says by what, and one wired to nothing is laid beside the rest", () => {
    const view = drawn(
      shown(
        [
          part("started:alert", { starts: [{ kind: "webhook", config: {} }] }),
          part("script:alert", { on: true, came: 3, last_run: now }),
          part("schedule:sweep", { name: "every 1h" }),
          part("script:sweep", { on: true }),
        ],
        [
          line("started:alert", "script:alert"),
          line("script:alert", "duet:Claude"),
          line("schedule:sweep", "script:sweep"),
        ],
      ),
      { now, open: [] },
    )
    expect(at(view, "script:alert")).toMatchObject({ word: "Webhook", detail: "3 today" })
    const spot = placed(view.boxes, view.wires, 1300)
    const paths = view.boxes
      .filter((one) => one.id !== "script:sweep")
      .map((one) => spot.at.get(one.id)!.y)
    expect(spot.at.get("script:sweep")!.y).toBeGreaterThan(Math.max(...paths))
  })

  test("no wire runs through a box, across or down", () => {
    const extra = shown(
      [part("script:asks"), part("script:keep")],
      [line("script:asks", "duet:Claude"), line("merge:messages", "script:keep")],
    )
    for (const open of [[], ["fold:merge:messages"]])
      for (const room of [1300, 340]) {
        const { boxes, wires } = drawn(extra, { now, open })
        const spot = placed(boxes, wires, room)
        expect(spot.across).toBe(room === 1300)
        expect(spot.width).toBeLessThanOrEqual(room)
        wires.forEach((wire, n) => {
          // Every level or upright stretch of it: a curve only joins two of them in the space between.
          let [x, y] = [0, 0]
          for (const [, op, rest] of spot.tracks[n]!.path.matchAll(/([MHVQC])([^MHVQC]*)/g)) {
            const n = rest!.trim().split(/\s+/).map(Number)
            const from = { x, y }
            if (op === "H") x = n[0]!
            else if (op === "V") y = n[0]!
            else [x, y] = [n.at(-2)!, n.at(-1)!]
            if (op !== "H" && op !== "V") continue
            for (const [id, box] of spot.at) {
              if (id === wire.from || id === wire.to) continue
              const apart =
                Math.max(from.x, x) <= box.x ||
                Math.min(from.x, x) >= box.x + spot.box.width ||
                Math.max(from.y, y) <= box.y ||
                Math.min(from.y, y) >= box.y + spot.box.height
              expect(apart, `${wire.from} to ${wire.to} past ${id}`).toBe(true)
            }
          }
        })
      }
  })
})
