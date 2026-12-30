// Throne's own store tests on a Durable Object's SQLite (run.ts): a query or a migration that the
// cloud's database takes otherwise fails here, before a machine has it. The server's other test
// files need what a cloud machine has not, such as programs and a disk.
import { expect, test } from "bun:test"
import { availableParallelism, loadavg } from "node:os"
import { join } from "node:path"

const files = `
  agent-asks agent-secrets alerts api-docs app-bridge ask-cloud-delivery ask-delivery ask-orphans calendar chat-queue
  chrome claude-updates cloudflare decisions docs-export docs-socket docs event-delivery events-dispatch
  events-inbound events-management events-policy events-store events-wakes job-alerts llm-fallbacks llm-model-list llm-providers
  log omp-asks page-state parked people permission-asks pins pipeline profiles push guard secret-links
  database.cases.ts limits.cases.ts
`
  .trim()
  .split(/\s+/)

/** Fewer where few CPUs are free: other test files run beside these. */
const free = availableParallelism() - loadavg()[0]!
const atOnce = Math.min(8, Math.max(3, Math.floor(free / 4)))
let running = 0
const waiting: Array<() => void> = []
const turn = async <A>(work: () => Promise<A>): Promise<A> => {
  if (running >= atOnce) await new Promise<void>((go) => waiting.push(go))
  running++
  try {
    return await work()
  } finally {
    running--
    waiting.shift()?.()
  }
}

for (const file of files)
  test.concurrent(
    file,
    () =>
      turn(async () => {
        const run = Bun.spawn(["bun", join(import.meta.dir, "run.ts"), file], {
          stdout: "pipe",
          stderr: "pipe",
        })
        const [out, errors, code] = await Promise.all([
          new Response(run.stdout).text(),
          new Response(run.stderr).text(),
          run.exited,
        ])
        expect({ code, out: code === 0 ? "" : `${out}${errors}`.slice(-6000) }).toEqual({
          code: 0,
          out: "",
        })
      }),
    300_000,
  )
