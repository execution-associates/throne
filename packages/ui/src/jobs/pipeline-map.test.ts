import { describe, expect, test } from "vitest"
import type { PipelineLine, PipelinePart, PipelineShown } from "./client.ts"
import { drawn, heightOf, placed } from "./pipeline-map.ts"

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
  test("the places items come from are in one box, each by name with how it is", () => {
    const named = shown()
    const view = drawn(
      {
        ...named,
        parts: named.parts.map((p) =>
          p.name === "a"
            ? { ...p, title: "iMessage", last_came: now - 300_000 }
            : p.name === "b"
              ? { ...p, state: "failing" }
              : p.name === "c"
                ? { ...p, came: 0, last_run: now - 120_000 }
                : p,
        ),
      },
      { now },
    )
    const box = at(view, "from:merge:messages")
    expect(box.title).toBe("4 sources")
    expect(box.rows.map((row) => [row.title, row.tone])).toEqual([
      ["iMessage", "good"],
      ["b", "bad"],
      ["c", "good"],
      ["d", "good"],
    ])
    expect(box.rows[0]!.detail).toBe("5m")
    expect(box.rows[1]!.detail).toBe("failing")
    // That it ran and found nothing takes no room from its name.
    expect(box.rows[2]!.detail).toBe("")
    // One run's way: only where it came from stands out.
    const path = [
      {
        line: "service:a>>merge:messages",
        state: "delivered",
        run: null,
        error: null,
        at: now,
        settled: now,
      },
    ]
    expect(
      at(drawn(named, { now, path }), "from:merge:messages").rows.map((row) => row.dim),
    ).toEqual([false, true, true, true])
  })

  test("two outcomes to one place are one wire that names both", () => {
    const wires = drawn(shown(), { now }).wires.filter((one) => one.to === "duet:Claude")
    expect(wires.map((one) => one.label)).toEqual(["deliver, digest"])
    // One of them new, it is seen which.
    const one = shown()
    const before = { ...one, lines: one.lines.filter((line) => line.on !== "digest") }
    const [beside] = drawn(one, { now, against: before }).wires.filter(
      (wire) => wire.to === "duet:Claude",
    )
    expect(beside).toMatchObject({ label: "deliver, + digest", change: "added" })
  })

  test("one source held says so on its row; all of them held, on their wire", () => {
    const hold = (...names: string[]) => {
      const one = shown()
      const lines = one.lines.map((line) =>
        names.includes(line.from) ? { ...line, held: true } : line,
      )
      const view = drawn({ ...one, lines }, { now })
      return {
        rows: at(view, "from:merge:messages").rows.map((row) => row.detail),
        wire: view.wires.find((wire) => wire.to === "merge:messages")!,
      }
    }
    const some = hold("service:b")
    expect(some.rows.filter((word) => word === "held")).toHaveLength(1)
    expect(some.wire).toMatchObject({ held: false, label: "" })
    expect(hold(...collectors.map((one) => one.id)).wire).toMatchObject({
      held: true,
      label: "held",
    })
  })

  test("a listed source that a decision is told by is drawn from its list", () => {
    const told = shown(
      [part("script:brief", { on: true, state: "succeeded", came: 3, last_came: now - 300_000 })],
      [line("script:brief", "merge:messages")],
    )
    const parts = told.parts.map((one) =>
      one.kind === "decide" ? { ...one, context: "brief" } : one,
    )
    const { boxes, wires } = drawn({ ...told, parts }, { now })
    expect(wires.find((wire) => wire.tells)!.from).toBe("from:merge:messages")
    expect(boxes.flatMap((box) => box.rows).find((row) => row.title === "brief")!.detail).toBe("5m")
    for (const room of [1300, 340])
      expect(
        placed(boxes, wires, room)
          .tracks.map((one) => one.path)
          .join(),
      ).not.toContain("NaN")
  })

  test("what starts a script is said on it, and is no box", () => {
    const view = drawn(shown(), { now })
    expect(view.boxes.some((one) => one.kind === "schedule")).toBe(false)
    expect(at(view, "script:news").word).toBe("Every 5m")
  })

  test("picking an end dims what does not lead to it; a run, what it did not pass", () => {
    const only = drawn(shown(), { now, only: "duet:open-source" })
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
    const added = drawn(next, { now, against: shown() })
    expect(at(added, "script:shout").change).toBe("added")
    expect(at(added, "script:facts").change).toBe(null)
    const gone = drawn(shown(), { now, against: next })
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
      { now },
    )
    expect(at(view, "script:alert")).toMatchObject({ word: "Webhook", detail: "3 today" })
    const spot = placed(view.boxes, view.wires, 1300)
    const paths = view.boxes
      .filter((one) => one.id !== "script:sweep")
      .map((one) => spot.at.get(one.id)!.y)
    expect(spot.at.get("script:sweep")!.y).toBeGreaterThan(Math.max(...paths))
  })

  test("a script in a list says what starts it, and a service has its dot", () => {
    const starts = {
      paper: [{ kind: "schedule" as const, config: { every_seconds: 300 } }],
      alerts: [{ kind: "webhook" as const, config: {} }],
      texts: [
        {
          kind: "schedule" as const,
          config: { cron: "*/10 8-21 * * *", time_zone: "America/Los_Angeles" },
        },
      ],
      hand: [],
    }
    const names = Object.keys(starts) as Array<keyof typeof starts>
    const view = drawn(
      shown(
        [
          ...names.flatMap((name) => [
            part(`started:${name}`, { starts: starts[name] }),
            part(`script:${name}`, { on: true }),
          ]),
          part("schedule:often", { name: "every 900000ms", config: { every_seconds: 900 } }),
          part("script:often", { on: true }),
          part("schedule:sweep", { name: "every 120000ms", config: { every_seconds: 120 } }),
          part("script:sweep", { on: true }),
        ],
        [
          ...names.flatMap((name) => [
            line(`started:${name}`, `script:${name}`),
            line(`script:${name}`, "merge:messages"),
          ]),
          line("schedule:often", "script:often"),
          line("script:often", "merge:messages"),
          line("schedule:sweep", "script:sweep"),
        ],
      ),
      { now },
    )
    const rows = at(view, "from:merge:messages").rows
    expect(rows.filter((row) => row.starts).map((row) => [row.title, row.starts])).toEqual([
      ["paper", { by: "clock", words: "Every 5 minutes" }],
      ["alerts", { by: "trigger", words: "Webhook" }],
      ["texts", { by: "clock", words: "Every 10 minutes, 08:00 to 21:59, America/Los_Angeles" }],
      ["hand", { by: "trigger", words: "By hand" }],
      ["often", { by: "clock", words: "Every 15 minutes" }],
    ])
    expect(rows.filter((row) => row.starts === null)).toHaveLength(4)
    expect(at(view, "script:sweep").word).toBe("Every 2 minutes")
  })

  test("what starts a script is said whole, with its zone, and as it is now beside another revision", () => {
    const listed = (starts: PipelinePart[], from: string[], revision = 1): PipelineShown =>
      shown(
        [...starts, part("script:poll", { on: true })],
        [...from.map((id) => line(id, "script:poll")), line("script:poll", "merge:messages")],
        revision,
      )
    const startsOf = (view: ReturnType<typeof drawn>) =>
      at(view, "from:merge:messages").rows.find((row) => row.title === "poll")!.starts
    const often = part("schedule:poll", { name: "every 300000ms", config: { every_seconds: 300 } })
    const ended = part("event:poll", { name: "run_ended" })
    const own = part("started:poll")

    const both = { by: "clock", words: "Every 5 minutes; When a run ends" }
    expect(startsOf(drawn(listed([often, ended], [often.id, ended.id]), { now }))).toEqual(both)
    expect(startsOf(drawn(listed([ended, often], [ended.id, often.id]), { now }))).toEqual({
      by: "clock",
      words: "When a run ends; Every 5 minutes",
    })
    const daily = part("schedule:poll", {
      name: "*/10 8-21 * * *",
      config: { cron: "*/10 8-21 * * *", time_zone: "UTC" },
    })
    expect(startsOf(drawn(listed([daily], [daily.id]), { now }))!.words).toBe(
      "Every 10 minutes, 08:00 to 21:59, UTC",
    )
    // Another revision does not tell what starts the script itself: that is not "by hand".
    const before = listed([own], [own.id])
    expect(startsOf(drawn(before, { now }))!.words).toBe("By its own schedule or trigger")
    const next = listed([often], [often.id], 2)
    expect(startsOf(drawn(next, { now, against: before }))).toEqual({
      by: "clock",
      words: "Every 5 minutes",
    })
    // One that is gone keeps what started it.
    expect(startsOf(drawn(shown([], [], 3), { now, against: next }))!.words).toBe("Every 5 minutes")
  })

  test("no wire runs through a box, across or down", () => {
    const extra = shown(
      [part("script:asks"), part("script:keep")],
      [line("script:asks", "duet:Claude"), line("merge:messages", "script:keep")],
    )
    for (const room of [1300, 340]) {
      const { boxes, wires } = drawn(extra, { now })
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
              Math.min(from.x, x) >= box.x + spot.wide ||
              Math.max(from.y, y) <= box.y ||
              Math.min(from.y, y) >= box.y + heightOf(boxes.find((one) => one.id === id)!)
            expect(apart, `${wire.from} to ${wire.to} past ${id}`).toBe(true)
          }
        }
      })
    }
  })
})
