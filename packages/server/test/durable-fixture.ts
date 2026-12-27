// What the tests of jobs' runs on DBOS (durable*.test.ts) stand on: a real DBOS
// in a Postgres database of the file's own. DBOS is one per process, so a file
// launches it once; the files run side by side.
import { afterAll, beforeAll } from "bun:test"
import { readFileSync, rmSync } from "node:fs"
import { join } from "node:path"
import { type Harness, harness, world } from "../../chat/server/test/helpers.ts"
import type { ClaudeUpdates } from "../src/claude-updates.ts"
import { type DurableWork, type ShareStep, startDurable } from "../src/durable.ts"
import { BotTargets } from "../src/jobs/bot-target.ts"
import { JobRunner } from "../src/jobs/runner.ts"
import { JobStore } from "../src/jobs/store.ts"
import { migrateThrone } from "../src/schema.ts"

export const OFFLINE = 60_000
export let h: Harness
export let w: Awaited<ReturnType<typeof world>>
export let work: DurableWork
export const lines: string[] = []
export const shareSteps: string[] = []
export let jobs: JobStore
export let runner: JobRunner
export let sdk: ReturnType<typeof Bun.serve>
export const botSends: Array<{ bot: string; text: string; clientId: string }> = []
export let targets: BotTargets
/** What a watch's command answers, run by run, in place of the bot's folder (the journeys run it there). */
export const watchResults: Array<{
  exit_code: number
  timed_out: boolean
  output: string
  ms: number
}> = []
/** What a test puts in the way, while set. */
export const holds: {
  /** Holds a watch's command until it resolves. */
  watchGate?: ReturnType<typeof Promise.withResolvers<void>> | undefined
  /** Takes a share's step in place of the list. */
  runShare?: ShareStep | undefined
} = {}
/** A secret's value as throne would serve it to a job's step. */
export const secretValue = "s3cr3t-value-9f2"

/** Starts them before a file's tests, and ends them after. Called once, at its top. */
export function useDurable() {
  beforeAll(async () => {
    h = await harness({ jobOfflineMs: OFFLINE })
    w = await world(h)
    const updates = { passAt: async () => false } as unknown as ClaudeUpdates
    await migrateThrone(h.store.db)
    jobs = new JobStore(h.store.db)
    // The local listener's one route a job's script calls (main.ts).
    sdk = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: (request) =>
        runner.serveSdk(request, new URL(request.url).pathname.slice("/api/job-sdk/".length)),
    })
    runner = new JobRunner({
      store: jobs,
      root: join(h.dir, "jobs"),
      localUrl: async () => `http://127.0.0.1:${sdk.port}`,
      secrets: {
        values: async (names) => ({
          values: Object.fromEntries(
            names.filter((name) => name === "DEPLOY_KEY").map((name) => [name, secretValue]),
          ),
          missing: Object.fromEntries(
            names.filter((name) => name !== "DEPLOY_KEY").map((name) => [name, "no such secret"]),
          ),
        }),
      },
      sendToBot: async (bot, text, clientId) => {
        botSends.push({ bot, text, clientId })
        return { bot, sent: true }
      },
      createAgent: async () => ({ address: "t99" }),
      agentIdle: () => true,
      botJobs: {
        fire: (run, due) => targets.fire(run, due),
        state: (run) => targets.state(run),
        online: (bot) => targets.online(bot),
      },
      ended: (run) =>
        jobs.emit("run_ended", {
          job: run.job,
          job_id: run.job_id,
          status: run.status,
          run: run.id,
        }),
      log: (line) => lines.push(line),
    })
    work = await startDurable({
      brief: async () => {},
      share: async (job, input) => {
        if (holds.runShare) return holds.runShare(job, input)
        shareSteps.push(job + input)
      },
      url: h.address,
      updates,
      runner,
      log: (line) => lines.push(line),
    })
    runner.control = work.runs
    targets = new BotTargets({
      store: jobs,
      runner,
      chat: h.store.jobs,
      reach: async () =>
        ({
          runWatch: async () => {
            await holds.watchGate?.promise
            return watchResults.shift() ?? { exit_code: 0, timed_out: false, output: "", ms: 1 }
          },
        }) as never,
      log: (line) => lines.push(line),
    })
    h.store.jobs.backend = targets
  }, 60_000)

  afterAll(async () => {
    sdk.stop(true)
    await work.close()
    const dir = h.dir
    await h.close()
    rmSync(dir, { recursive: true, force: true })
  }, 30_000)
}

/** The bot's channel polled just now. */
export const seen = () =>
  h.store.db.run("UPDATE chat_bots SET channel_seen_at = ? WHERE id = ?", Date.now(), w.jess.id)

export const eventually = async (check: () => Promise<boolean>, ms = 60_000) => {
  const until = Date.now() + ms
  while (!(await check())) {
    if (Date.now() > until) throw new Error("not in time")
    await Bun.sleep(100)
  }
}

/** A run that waits, or did: a short wait may be over before a busy machine looks. */
export const waited = (id: string) =>
  eventually(async () => {
    const run = await jobs.run(id)
    return run?.status === "waiting" || run?.ended_at != null
  })

/** A run to its end, and what it answered. */
export const settled = async (run: string) => {
  await eventually(async () => (await jobs.run(run))?.ended_at != null, 120_000)
  return { run: (await jobs.run(run))!, output: (await jobs.runOutput(run)) as any }
}

export const ended = async (id: string) => {
  await eventually(async () => (await jobs.run(id))?.ended_at != null, 120_000)
  return (await jobs.run(id))!
}

/** A script that is given any JSON and answers any, `body` its generator's. */
export const script = (body: string) => `import { Deferred, Effect, Redacted, Schema } from "effect"
import { appendFileSync, existsSync, readFileSync } from "node:fs"
import { Script, secret, sleep, Step, tellBot, waitFor } from "throne"
const wide = { concurrency: "unbounded" } as const
/** Another job, by its name. */
const job = (name: string) => Script.define(name, { input: Schema.Any, output: Schema.Any })
const now = <A>(work: () => A) => Effect.sync(work)
const add = (file: string, line: unknown) => appendFileSync(file, line + "\\n")
export default job("any").handler(Effect.fn(function* (input) {
${body}
}))
`

export const make = (name: string, body: string, settings: Record<string, unknown> = {}) =>
  jobs.create({ name, owner_kind: "person", owner: "you", spec: { code: script(body), settings } })

/** How many times a marker file was written: a step's side effect, counted. */
export const times = (file: string) => {
  try {
    return readFileSync(file, "utf8").split("\n").filter(Boolean).length
  } catch {
    return 0
  }
}
