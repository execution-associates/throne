// The gate's own test jobs, a few times over on four processors that others work on too: for the
// tests that fail only on a busy machine, found before a release's gate finds them. Run by hand,
// before a release is named. It is no gate: nothing waits for it, and it stamps nothing.
//
//   bun infra/verify/soak.ts [rounds] [job …]     (bun run soak; three rounds of the four slowest jobs)
//
// Each round says which jobs failed and which tests in them; its whole log is dist/soak/<round>.log.
import { mkdirSync } from "node:fs"
import { availableParallelism } from "node:os"
import { resolve } from "node:path"
import { guard } from "../../packages/server/e2e/leftovers.ts"
import { fail, isb, main, mustIsb } from "../src/checkout.ts"

const held = 4
/** Processes that do nothing but take their share of those processors. */
const others = 2

const root = resolve(import.meta.dir, "../..")

/** In the sandbox. */
async function soak(rounds: number, jobs: ReadonlyArray<string>): Promise<number> {
  const cpus = availableParallelism()
  const first = Math.floor(Math.random() * Math.max(1, cpus - held + 1))
  const on = ["taskset", "-c", `${first}-${Math.min(cpus, first + held) - 1}`]
  // However this one ends, what it started does too.
  const run = crypto.randomUUID().slice(0, 8)
  const env = { ...process.env, THRONE_SOAK: run }
  guard(`THRONE_SOAK=${run}`)
  for (let n = 0; n < others; n++)
    Bun.spawn([...on, "bash", "-c", "while :; do :; done"], { env, stdin: "ignore" })
  mkdirSync(`${root}/dist/soak`, { recursive: true })
  let failed = false
  for (let round = 1; round <= rounds; round++) {
    const log = `${root}/dist/soak/${round}.log`
    const file = Bun.file(log)
    // What an earlier one left there is not this one's.
    await Bun.write(file, "")
    const child = Bun.spawn([...on, "bun", "infra/verify/jobs.ts", "all", ...jobs], {
      cwd: root,
      env,
      stdin: "ignore",
      stdout: file,
      stderr: "inherit",
    })
    failed = (await child.exited) !== 0 || failed
    const lines = (await file.text()).split("\n")
    const ended = lines.filter((line) => /^(ok|FAILED) /.test(line))
    console.log(`round ${round}: ${ended.map((line) => line.replace(/ +/g, " ")).join("; ")}`)
    const tests = lines.filter((line) => line.startsWith("(fail)"))
    for (const one of new Set(tests.map((line) => line.replace(/ \[[\d.]+ms\]$/, ""))))
      console.log(`  ${one}`)
  }
  return failed ? 1 : 0
}

main(async () => {
  const args = process.argv.slice(2)
  const here = args[0] === "--here"
  if (here) args.shift()
  const rounds = /^\d+$/.test(args[0] ?? "") ? Number(args.shift()) : 3
  if (rounds < 1 || args.some((one) => !/^test-\w+$/.test(one)))
    fail("usage: bun infra/verify/soak.ts [rounds] [test-… …]", 2)
  const jobs = args.length > 0 ? args : ["test-server", "test-chat", "test-journeys", "test-cloud"]
  if (here) process.exit(await soak(rounds, jobs))
  await mustIsb(["up", "-d"], { quiet: true })
  return isb([
    "exec",
    "dev",
    "--",
    "bash",
    "-lc",
    'exec bun infra/verify/soak.ts --here "$@"',
    "soak",
    String(rounds),
    ...jobs,
  ])
})
