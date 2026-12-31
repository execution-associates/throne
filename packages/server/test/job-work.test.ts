import { expect, test } from "bun:test"
import { buildRevision } from "../src/jobs/build.ts"
import { checkCodeCap } from "../src/jobs/hook-check.ts"
import { RevisionChecks } from "../src/jobs/runner.ts"
import { workerBuild, workerCheck, workerText } from "../src/jobs/work.ts"

test("a revision shares a pending read, its answer and a miss until rebuilt", async () => {
  let reads = 0
  const checks = new RevisionChecks(async (dir) => {
    reads++
    return dir === "job/r2" ? undefined : dir
  })
  const first = checks.get("job/r1")
  expect(checks.get("job/r1")).toBe(first)
  expect(await first).toBe("job/r1")
  expect(await checks.get("job/r1")).toBe("job/r1")
  expect(await checks.get("job/r2")).toBeUndefined()
  expect(await checks.get("job/r2")).toBeUndefined()
  expect(reads).toBe(2)
  checks.forget("job/r2")
  await checks.get("job/r2")
  expect(reads).toBe(3)
})

test("the server admits four worker builds and releases a turn even on failure", async () => {
  const gate = Promise.withResolvers<void>()
  let started = 0
  const all = Array.from({ length: 6 }, (_, i) =>
    buildRevision.inTurn(async () => {
      started++
      await gate.promise
      if (i === 0) throw new Error("failed")
    }),
  )
  expect(started).toBe(4)
  gate.resolve()
  await Promise.allSettled(all)
  expect(started).toBe(6)
})

test("the work pipe stops at its byte limit even without EOF", async () => {
  let cancelled = false
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(Buffer.from("ab"))
      controller.enqueue(Buffer.from("é"))
    },
    cancel() {
      cancelled = true
    },
  })
  await expect(workerText(stream, 3)).rejects.toThrow("too large")
  expect(cancelled).toBe(true)
})

test("the server checks the shape, wiring and size of a worker's graph", () => {
  const ok = { ok: true, at: 1, lock: "", resolved: {} }
  const nodes = [
    { id: "a", kind: "script", name: "read" },
    { id: "b", kind: "script", name: "write" },
  ]
  const edges = [{ from: "a", to: "b" }]
  const valid = { ...ok, graph: { nodes, edges } }
  expect(workerBuild(valid, true)).toEqual(valid)
  expect(workerBuild(valid, false).ok).toBe(false)
  expect(workerBuild({ ...ok, contract: {} }, false).ok).toBe(true)
  for (const graph of [
    null,
    { nodes, edges: [{ from: "a", to: "missing" }] },
    { nodes, edges: [...edges, { from: "b", to: "a" }] },
    { nodes: [...nodes, nodes[0]], edges },
    { nodes: [...nodes, { id: "bad", kind: "other", name: "wrong" }], edges },
    { nodes, edges, own: { input: "a".repeat(1024 * 1024) } },
  ]) {
    expect(workerBuild({ ...ok, graph }, true).ok).toBe(false)
  }
})

test("a worker's webhook is bounded, checked and loaded in the server's isolate", async () => {
  const wrap = (source: unknown) => JSON.stringify({ files: { "webhook.ts": source } })
  const valid = wrap("export default () => true")
  expect(await workerCheck(valid)).toBe(valid)
  for (const code of [
    42,
    "{}",
    wrap(2),
    wrap("export default 1"),
    wrap("é".repeat(checkCodeCap / 2)),
  ])
    await expect(workerCheck(code)).rejects.toThrow()
})
