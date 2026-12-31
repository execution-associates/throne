// The checks and the tests, each as a job of its own, all at once: the one
// list of them. Runs where the dependencies are: in the sandbox
// (infra/verify/verify.ts puts it there), or on a CI runner set up as one.
//
//   bun infra/verify/jobs.ts [check|test|all|release] [name …|but name …]
//
// `release` is the checks that read a release's version and notes: all that is left to run
// once the rest has passed on the same files (verify.ts).
// A job's output is shown only when it fails. Exits non-zero when any job did.
import { availableParallelism, loadavg } from "node:os"
import { resolve } from "node:path"
import { guard } from "../../packages/server/e2e/leftovers.ts"
import { ensurePostgres } from "./postgres.ts"

type Kind = "check" | "test"
interface Job {
  readonly kind: Kind
  readonly name: string
  /** A bash command line, run from the checkout's root. */
  readonly command: string
  readonly env?: Record<string, string>
  /** Runs when the others are done: its tests have a limit that can't be set, and a full computer passes it. */
  readonly last?: true
}

const checks = (): Array<Job> => [
  { kind: "check", name: "tsc-cloud", command: "cd packages/cloud && bun run check" },
  { kind: "check", name: "tsc-docs", command: "cd packages/docs && bun run check" },
  { kind: "check", name: "tsc-link", command: "cd packages/link && bun run check" },
  { kind: "check", name: "tsc-protocol", command: "cd packages/protocol && bun run check" },
  { kind: "check", name: "tsc-share", command: "cd packages/share && bun run check" },
  { kind: "check", name: "tsc-server", command: "cd packages/server && bunx tsc -p ." },
  {
    kind: "check",
    name: "tsc-ui",
    command: "cd packages/ui && bunx tsc -p . && bun scripts/classes.ts",
  },
  { kind: "check", name: "tsc-chat", command: "cd packages/chat && bunx tsc -p ." },
  { kind: "check", name: "tsc-panes", command: "bunx tsc -p mod/skills/panes" },
  // The deploy, the releases and the tools run with bun (infra/ has packages of its own).
  {
    kind: "check",
    name: "tsc-infra",
    command:
      "cd infra && bun install --frozen-lockfile --ignore-scripts >/dev/null && bunx tsc -p . && bunx tsc -p tsconfig.tools.json",
  },
  {
    kind: "check",
    name: "desktop",
    command:
      "cd desktop/src-tauri && cargo fmt --check && cargo clippy --locked --all-targets -- -D warnings",
  },
  { kind: "check", name: "names", command: "bun scripts/rename-to-throne.ts --check" },
  { kind: "check", name: "lint", command: "bunx oxlint && bunx oxfmt --check" },
]

// The first test in a run to open a database builds the template every test's
// database is copied from (every migration, a few seconds), and the jobs here
// run at once, beside whatever else the machine does: bun's 5 s per test is too
// short, and a minute only ends a test that is stuck. CI supplies a
// Postgres service; the sandbox starts its own. Browser journeys are ordinary
// Bun tests under packages/server, not a separate opt-in runner.
//
// The journeys run side by side, and the server's and the cloud's test files in
// processes of their own: one after another, either would outlast every other job here.
// timings.json has how long each file took, so that the longest start first: one
// begun last is waited for alone. `--update-timings` beside it writes it again.
// As many as the CPUs nothing else is using: more only wait on each other until
// they are out of time. On a busy machine still some, which get their share.
const cpus = availableParallelism()
const free = Math.max(0, cpus - loadavg()[0]!)
const atOnce = (each: number, most: number) =>
  Math.max(Math.min(6, Math.floor(cpus / each)), Math.min(most, Math.floor(free / each)), 2)
const journeysAtOnce = atOnce(4 / 3, 14)
const serverWorkers = atOnce(2, 12)
// Each starts a machine on Cloudflare's runtime, and some a Chrome; one starts eight more (stores.test.ts):
// few beside the journeys, which take longer than all of these.
// CI, where a part has a runner to itself, names its own number.
const cloudWorkers =
  Number(process.env.THRONE_CLOUD_WORKERS) ||
  Math.max(cpus < 16 ? 2 : 3, Math.min(4, Math.floor(free / 8)))
// "1/3": CI gives each runner a share of the cloud's test files or of the journeys
// (journeys.test.ts reads it too). Unset, as everywhere else, all of them run.
const shard = process.env.THRONE_TEST_SHARD
const sharded = shard ? ` --shard=${shard}` : ""
const tests = (database: string | undefined): Array<Job> => [
  {
    kind: "test",
    name: "test-cloud",
    command: `bun test --parallel=${cloudWorkers} --timings=infra/verify/timings.json --timeout 120000${sharded} --update-timings packages/cloud/test`,
  },
  { kind: "test", name: "test-share", command: "cd packages/share && bun run test" },
  ...(database === undefined
    ? []
    : [
        {
          kind: "test" as const,
          name: "test-server",
          command: `bun test --parallel=${serverWorkers} --timings=infra/verify/timings.json --timeout 60000 packages/server/test packages/server/src packages/protocol packages/link`,
          env: { THRONE_TEST_DATABASE_URL: database, THRONE_TEST_SCHEMA_MS: "5000" },
        },
        {
          kind: "test" as const,
          name: "test-journeys",
          command: `bun test --max-concurrency=${journeysAtOnce} --timeout 60000 packages/server/e2e`,
          env: { THRONE_TEST_DATABASE_URL: database },
        },
        {
          kind: "test" as const,
          name: "test-chat",
          command: "bun test --timeout 60000 packages/chat",
          env: { THRONE_TEST_DATABASE_URL: database },
        },
      ]),
  {
    kind: "test",
    name: "test-mod",
    last: true,
    command: "cd mod && bunx --package @anthropic-ai/claude-code@2.1.348 claude plugin test .",
  },
  { kind: "test", name: "test-infra", command: "bun test infra/src" },
  { kind: "test", name: "test-panes", command: "bun test mod/skills/panes" },
  { kind: "test", name: "test-desktop", command: "cd desktop/src-tauri && cargo test --locked" },
  { kind: "test", name: "test-ui", command: "cd packages/ui && bun run test" },
]

interface Result {
  readonly name: string
  readonly ok: boolean
  readonly seconds: number
  readonly log: string
}

// Longer than any job takes: one still running is stuck where no test's own
// timeout reaches. It is ended, and shows what it said and what was running,
// which a cancelled CI run would not.
const deadline = Number(process.env.THRONE_JOB_DEADLINE_SECONDS ?? 30 * 60) * 1000

/** Each job's process group, so that ending this one ends theirs. */
const groups = new Set<number>()
const endGroup = (pid: number) => {
  try {
    process.kill(-pid, "SIGKILL")
  } catch {}
}
for (const signal of ["SIGINT", "SIGTERM"] as const)
  process.on(signal, () => {
    for (const pid of groups) endGroup(pid)
    process.exit(130)
  })

const runJob = async (job: Job, cwd: string): Promise<Result> => {
  const started = Date.now()
  const child = Bun.spawn(["bash", "-c", `exec 2>&1; ${job.command}`], {
    cwd,
    env: { ...process.env, ...job.env },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "inherit",
    detached: true,
  })
  groups.add(child.pid)
  const reader = child.stdout.getReader()
  const decoder = new TextDecoder()
  let log = ""
  const read = (async () => {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) return
      log += decoder.decode(value, { stream: true })
    }
  })()
  let stuck = ""
  const timer = setTimeout(() => {
    const running = Bun.spawnSync(["ps", "-eo", "pid,ppid,etime,stat,args"]).stdout.toString()
    stuck = `\n=== ${job.name} was still running after ${deadline / 1000}s and was ended. Running then:\n${running}`
    endGroup(child.pid)
    // Something outside the group may hold the pipe: it is not waited for.
    setTimeout(() => void reader.cancel(), 5000).unref()
  }, deadline)
  await read
  const code = await child.exited
  clearTimeout(timer)
  groups.delete(child.pid)
  return {
    name: job.name,
    ok: code === 0 && stuck === "",
    seconds: Math.round((Date.now() - started) / 1000),
    log: log + stuck,
  }
}

const [what = "all", ...names] = process.argv.slice(2)
// Some of them alone, or all but some: CI has several small machines, and gives each a part.
const but = names[0] === "but"
if (but) names.shift()
if (!["check", "test", "all", "release"].includes(what)) {
  console.error("usage: bun infra/verify/jobs.ts [check|test|all|release] [name …|but name …]")
  process.exit(2)
}
const cwd = resolve(import.meta.dir, "../..")

const share = Bun.spawnSync(["bun", "run", "build"], {
  cwd: `${cwd}/packages/share`,
  stdin: "ignore",
  stdout: "inherit",
  stderr: "inherit",
})
if (share.exitCode !== 0) process.exit(1)

const early: Array<Result> = []
let database: string | undefined
const testing = what === "test" || what === "all"
if (testing) {
  try {
    database = process.env.THRONE_TEST_DATABASE_URL || ensurePostgres()
  } catch (error) {
    early.push({
      name: "postgres",
      ok: false,
      seconds: 0,
      log: `infra/verify/postgres.ts could not start Postgres: ${String(error)}\n`,
    })
  }
}
// Names this run's databases (packages/chat/server/src/pg.ts): its processes share their
// template, and what a killed one left is dropped at the end.
const run = crypto.randomUUID().slice(0, 8)
process.env.THRONE_TEST_RUN = run
// A SIGKILL (the host's end of `isb exec` killed) runs no handler here, and the jobs
// would go on alone. Postgres is not of the run: it was started above, without the mark.
guard(`THRONE_TEST_RUN=${run}`)
const all = [...checks(), ...tests(database)].filter(
  (job) =>
    what === "all" ||
    job.kind === what ||
    (what === "release" && (job.name === "names" || job.name === "lint")),
)
const unknown = names.filter((name) => !all.some((job) => job.name === name))
if (unknown.length > 0) {
  console.error(`no job is called ${unknown.join(", ")}`)
  process.exit(2)
}
const jobs = all.filter((job) => names.length === 0 || names.includes(job.name) !== but)
if (testing)
  console.log(
    `${cpus} CPUs, ${Math.round(free)} free: ${journeysAtOnce} journeys, ${serverWorkers} server and ${cloudWorkers} cloud test files at once`,
  )
const together = (some: ReadonlyArray<Job>) => Promise.all(some.map((job) => runJob(job, cwd)))
const results = [
  ...early,
  ...(await together(jobs.filter((job) => !job.last))),
  ...(await together(jobs.filter((job) => job.last))),
]

if (database !== undefined) {
  const sql = new Bun.SQL(database, { max: 1 })
  const left = await sql`SELECT datname FROM pg_database WHERE datname LIKE ${`throne_t%_${run}_%`}`
  for (const { datname } of left)
    await sql.unsafe(`DROP DATABASE IF EXISTS ${datname} WITH (FORCE)`).catch(() => {})
  await sql.close()
}

for (const r of results)
  console.log(`${(r.ok ? "ok" : "FAILED").padEnd(7)} ${r.name.padEnd(12)} ${r.seconds}s`)
const failed = results.filter((r) => !r.ok)
for (const r of failed) {
  // Bun's own summary of the failures is at the end of a long log: said first as well.
  const named = r.log.split("\n").filter((line) => line.startsWith("(fail)"))
  await Bun.write(
    Bun.stdout,
    `\n=== ${r.name} ===\n${named.length > 0 ? `${[...new Set(named)].join("\n")}\n\n` : ""}${r.log}`,
  )
}
// Not process.exit: that drops what a pipe has not taken yet, the end of the log.
process.exitCode = failed.length === 0 ? 0 : 1
