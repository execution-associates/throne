// A peer's schema is checked in an isolate of its own, which is ended when it takes too long: one
// can be written to take for ever.
import type { SchemaCheck } from "./schema-check.ts"

// Standalone Bun resolves worker entry points from the shared src/ root.
const workerUrl = new URL(
  Bun.isStandaloneExecutable ? "./gateway/events/schema-worker.ts" : "./schema-worker.ts",
  import.meta.url,
)
// A peer's schema gets a second. Only the test suite gives more
// (infra/verify/jobs.ts), beside which a sound one can take longer.
const verdictMs = Number(process.env.THRONE_TEST_SCHEMA_MS) || 1000
let available = 4
const waiting: (() => void)[] = []
/**
 * A check that reached no verdict: its isolate did not start, ran past its
 * deadline or died, as happens on a busy machine. Not an RpcError: callers take
 * those as the peer's or the caller's fault and pause or end a subscription,
 * where this is retried.
 */
export class SchemaCheckUnfinished extends Error {
  constructor() {
    super("Event schema check did not finish")
  }
}

export async function check(request: SchemaCheck) {
  for (const schema of [request.input, request.payload])
    if (schema && Buffer.byteLength(JSON.stringify(schema)) > 256 * 1024) return false

  // Bound concurrent isolates even when several catalogs or batches arrive
  // together. Starting one has a deadline of its own: it takes most of a second
  // on a busy machine, and says nothing about the schema. `verdictMs` covers
  // compilation and evaluation.
  if (available) available--
  else {
    const slot = Promise.withResolvers<void>()
    waiting.push(slot.resolve)
    await slot.promise
  }
  const { promise, resolve } = Promise.withResolvers<boolean | undefined>()
  let timer = setTimeout(() => resolve(undefined), 10_000)
  let worker: Worker | undefined
  try {
    worker = new Worker(workerUrl)
    worker.addEventListener("message", ({ data }: MessageEvent<unknown>) => {
      if (data !== "ready") return resolve(data === true)
      clearTimeout(timer)
      timer = setTimeout(() => resolve(undefined), verdictMs)
    })
    worker.addEventListener("error", () => resolve(undefined))
    worker.addEventListener("close", () => resolve(undefined))
    worker.postMessage(request)
    const verdict = await promise
    if (verdict === undefined) throw new SchemaCheckUnfinished()
    return verdict
  } finally {
    clearTimeout(timer)
    worker?.terminate()
    const next = waiting.shift()
    if (next) next()
    else available++
  }
}
