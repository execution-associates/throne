import { expect, test } from "bun:test"
import { buildRevision } from "../src/jobs/build.ts"
import { checkCodeCap } from "../src/jobs/hook-check.ts"
import { RevisionChecks } from "../src/jobs/runner.ts"
import { needsPortCheck } from "../src/jobs/services.ts"
import { waitForWorker, workerPid, workerBuild, workerCheck, workerText } from "../src/jobs/work.ts"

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

test("a check is read while a build goes, and a miss or a failure then is not for good", async () => {
  let now = 0
  let reads = 0
  let building = true
  const checks = new RevisionChecks(
    async () => {
      reads++
      if (reads === 1) return undefined
      if (reads === 2) throw new Error("worker timed out")
      return "ready"
    },
    () => now,
  )
  const get = () => checks.get("r", () => building)
  // Not there yet while it builds: asked again the next time.
  expect(await get()).toBeUndefined()
  building = false
  expect(await get()).toBeUndefined()
  expect(reads).toBe(2)
  now += 1000
  expect(await get()).toBeUndefined()
  expect(reads).toBe(2)
  now += 1000
  expect(await get()).toBe("ready")
  building = true
  expect(await get()).toBe("ready")
  expect(reads).toBe(3)
})

test("a service must pass a port scan when first ready, even after a recent failed HTTP probe", () => {
  expect(needsPortCheck(null, 1000, 1500, false)).toBe(false)
  expect(needsPortCheck(null, 1000, 1500, true)).toBe(true)
  expect(needsPortCheck(1500, 1500, 2000, true)).toBe(false)
  expect(needsPortCheck(1500, 1500, 61500, true)).toBe(true)
})

test("a stopped worker cannot hold a turn even when the launcher cannot signal it", async () => {
  const proc = Bun.spawn(["/bin/sh", "-c", "kill -STOP $$"], { stdout: "pipe", stderr: "ignore" })
  try {
    let decoded = false
    const blocked = Array.from({ length: 4 }, (_, i) =>
      buildRevision.inTurn(() =>
        waitForWorker(
          {
            exited: i === 0 ? proc.exited : Promise.resolve(0),
            stdout: i === 0 ? proc.stdout : new ReadableStream<Uint8Array<ArrayBuffer>>(),
            kill() {
              throw new Error("unreachable")
            },
          },
          100,
          1024,
          async () => {
            decoded = true
          },
        ),
      ),
    )
    const next = buildRevision.inTurn(async () => "started")
    const results = await Promise.allSettled(blocked)
    for (const result of results)
      expect(result).toMatchObject({
        status: "rejected",
        reason: new Error("Job worker timed out"),
      })
    expect(await next).toBe("started")
    expect(decoded).toBe(false)
    expect(proc.exitCode).toBeNull()
  } finally {
    proc.kill("SIGKILL")
    await proc.exited
  }
})

test("a late worker is named by the process id it said first, and nothing else it says", async () => {
  expect(workerPid("4242\n{}")).toBe("4242")
  for (const said of ["", "4242", "-1\n", "0\n", "1 2\n", "$(id)\n", "x\n4242\n"])
    expect(workerPid(said)).toBeUndefined()
  let said = ""
  const proc = Bun.spawn(["/bin/sh", "-c", "echo $$; exec sleep 30"], {
    stdout: "pipe",
    stderr: "ignore",
  })
  await expect(
    waitForWorker(
      proc,
      300,
      1024,
      async () => {},
      (text) => (said = text),
    ),
  ).rejects.toThrow("timed out")
  expect(workerPid(said)).toBe(String(proc.pid))
  await proc.exited
})
