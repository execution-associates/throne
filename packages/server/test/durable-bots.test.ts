// Bots' jobs as runs on DBOS (jobs/bot-target.ts), the updates' schedule and shares' steps.
import { afterEach, expect, test } from "bun:test"
import { existsSync } from "node:fs"
import { join } from "node:path"
import { jobActions } from "../src/jobs/api.ts"
import { botJobName, migrateBotJobs, type Unmoved } from "../src/jobs/bot-target.ts"
import { HookLimiter, type HookDeps, serveBotJobHook } from "../src/jobs/hook.ts"
import { JobClock } from "../src/jobs/clock.ts"
import { closeShares, email, harness as sharingHarness } from "./share-fixture.ts"
import {
  h,
  w,
  work,
  shareSteps,
  jobs,
  runner,
  targets,
  watchResults,
  holds,
  useDurable,
  seen,
  eventually,
  settled,
} from "./durable-fixture.ts"

useDurable()
afterEach(closeShares)

test("a run whose row was made as throne stopped begins when it is started again", async () => {
  const job = await jobs.create({
    name: "cut off",
    spec: {
      code: `import { Effect } from "effect"\nimport { Script } from "throne"\nexport default Script.make("cut off", { run: (input) => Effect.succeed(input) })`,
    },
    owner_kind: "person",
    owner: "you",
  })
  await runner.build(job.id, job.revision)
  const id = "run_push_cut-off"
  const begin = { id, job, revision: job.revision, trigger_kind: "push", input: { n: 1 } }
  expect((await jobs.beginRun(begin)).status).toBe("queued")
  await runner.startRun(job.id, { id, trigger_kind: "push", input: { n: 1 } })
  const { run, output } = await settled(id)
  expect(run.status).toBe("succeeded")
  expect(output).toEqual({ n: 1 })
  // Asked for once more, it is that run and not another.
  expect((await runner.startRun(job.id, { id, trigger_kind: "push" })).n).toBe(run.n)
  await jobs.remove(job.id)
})

test("a bot's job made with its own tool fires as runs, coalesced into one event until delivered", async () => {
  const made = await h.call(w.jess.token, "POST", "/bot/v1/job_create", {
    name: "brief",
    message: "Write the brief.",
    cron: "0 0 1 1 *",
    time_zone: "America/Los_Angeles",
  })
  expect(made.status).toBe(200)
  const id = made.json.job.id as string
  expect(made.json.job).toMatchObject({ name: "brief", created_by: "bot", webhook: false })
  expect(await jobs.get(id)).toMatchObject({
    name: botJobName("jess", "brief"),
    owner_kind: "bot",
    owner: "jess",
  })
  // Another bot sees none of it.
  expect((await h.call(w.other.token, "POST", "/bot/v1/job_list", {})).json.jobs).toEqual([])
  await seen()
  const first = await runner.startRun(id, { trigger_kind: "manual" })
  expect((await settled(first.id)).output).toMatchObject({ fired: "prompt", status: "queued" })
  const second = await runner.startRun(id, { trigger_kind: "manual" })
  await settled(second.id)
  const event = await h.claim(w.jess.token)
  expect(event?.meta).toMatchObject({
    event: "job",
    job: "brief",
    job_id: id,
    count: "2",
    trigger: "manual",
    time_zone: "America/Los_Angeles",
  })
  expect(event?.content).toBe("Write the brief.")
  await h.ack(w.jess.token, [event!.id])
  // Away: the firing is dropped, and its run fails saying so.
  await h.store.db.run("UPDATE chat_bots SET channel_seen_at = NULL WHERE id = ?", w.jess.id)
  const away = await settled((await runner.startRun(id, { trigger_kind: "manual" })).id)
  expect(away.run.status).toBe("failed")
  expect(away.run.error).toContain("not connected")
  expect(away.output).toMatchObject({ status: "dropped_offline" })
  expect((await h.call(w.jess.token, "POST", "/bot/v1/job_list", {})).json.jobs[0]).toMatchObject({
    last_status: "dropped_offline",
    last_run_id: away.run.id,
  })
  // Throne fired it itself: no script was built or run for it.
  expect(existsSync(join(h.dir, "jobs", id))).toBe(false)
  expect((await h.call(w.jess.token, "POST", "/bot/v1/job_delete", { job: "brief" })).status).toBe(
    200,
  )
  expect(await jobs.get(id)).toBeUndefined()
}, 180_000)

test("a webhook's run hands the bot its body, fenced, and names the run", async () => {
  const made = await h.call(w.jess.token, "POST", "/bot/v1/job_create", {
    name: "deploys",
    message: "A deploy happened.",
    cron: "0 0 1 1 *",
    time_zone: "UTC",
  })
  const id = made.json.job.id as string
  await seen()
  const run = await runner.startRun(id, { trigger_kind: "webhook", input: { sha: "abc123" } })
  await settled(run.id)
  const event = await h.claim(w.jess.token)
  expect(event?.meta).toMatchObject({ trigger: "webhook", run_id: run.id, webhook_payloads: "1" })
  expect(event?.content).toContain("A deploy happened.")
  expect(event?.content).toMatch(
    /<<<untrusted-webhook-data 1 received=\S+ fence=([0-9a-f]+)>>>\n\{"sha":"abc123"\}\n<<<end fence=\1>>>/,
  )
  await h.ack(w.jess.token, [event!.id])
  await h.call(w.jess.token, "POST", "/bot/v1/job_delete", { job: id })
}, 180_000)

test("a watch is told only when it prints or fails, its failures damped, then its recovery", async () => {
  const job = await h.call(w.jess.token, "POST", "/bot/v1/job_create", {
    name: "disk",
    message: "Check the disk.",
    cron: "0 0 1 1 *",
    time_zone: "UTC",
    command: "df -h",
    timeout_seconds: 30,
  })
  const id = job.json.job.id as string
  await seen()
  const fire = async (result: { exit_code: number; timed_out?: boolean; output: string }) => {
    watchResults.push({ timed_out: false, ms: 3, ...result })
    return await settled((await runner.startRun(id, { trigger_kind: "manual" })).id)
  }
  const quiet = await fire({ exit_code: 0, output: "" })
  expect(quiet.run.status).toBe("succeeded")
  expect(quiet.output).toMatchObject({ fired: "watch", status: "silent", exit: 0, streak: 0 })
  expect(await h.claim(w.jess.token)).toBeNull()
  const broken = [
    await fire({ exit_code: 2, output: "no disk\n" }),
    await fire({ exit_code: 124, timed_out: true, output: "" }),
    await fire({ exit_code: 2, output: "still no disk\n" }),
  ]
  expect(broken.map((one) => [one.run.status, one.output.status, one.output.streak])).toEqual([
    ["failed", "failed", 1],
    ["failed", "timed_out", 2],
    ["failed", "failed", 3],
  ])
  await fire({ exit_code: 0, output: "disk back\n" })
  const told = await h.claim(w.jess.token)
  expect(told?.meta).toMatchObject({ watch: "true", job: "disk", count: "3" })
  const content = told!.content
  expect(content).toStartWith("Check the disk.\n\n[Chat: this job is a watch.")
  expect(content).toContain(
    "exit 2, FAILED (1st failure in a row; the next one you are told of is the 2nd)]",
  )
  expect(content).toContain(
    "exit 124, TIMED OUT after 30s and was killed (2nd failure in a row; the next one you are told of is the 4th)]",
  )
  expect(content).not.toContain("still no disk")
  expect(content).toContain("exit 0, RECOVERED after 3 failures in a row]")
  expect(content).toContain("disk back")
  await h.ack(w.jess.token, [told!.id])
  await h.call(w.jess.token, "POST", "/bot/v1/job_delete", { job: id })
}, 180_000)

test("bots' chat jobs move to Jobs once: schedules, one-offs, watches and webhooks at their old addresses", async () => {
  const at = new Date().toISOString()
  const hash = (key: string) => new Bun.CryptoHasher("sha256").update(key).digest("hex")
  const later = Date.now() + 3600_000
  const once = Date.now() + 2 * 3600_000
  // The Job that mirrored one of them, as that release wrote it, with a run of its own.
  const mirror = await jobs.create({
    name: "jess.nightly",
    spec: {
      code: 'import { job } from "throne/jobs"\nexport default job({ run: (ctx) => ctx.botJob("j_nightly") })\n',
    },
    owner_kind: "bot",
    owner: "jess",
  })
  await jobs.addTrigger(mirror.id, "schedule", { cron: "0 3 * * *", time_zone: "UTC" })
  await jobs.beginRun({
    id: "run_mirrorold",
    job: mirror,
    revision: 1,
    trigger_kind: "schedule",
    input: null,
  })
  const row = (id: string, name: string, extra: Record<string, unknown>) => ({
    id,
    bot_id: w.jess.id,
    name,
    message: `${name} message`,
    cron: "0 3 * * *",
    once_at: null,
    time_zone: "America/New_York",
    enabled: 1,
    next_run: later,
    webhook_key_hash: null,
    legacy_hook: null,
    command: null,
    timeout_seconds: 120,
    created_by: "owner",
    lasso_job: null,
    created_at: at,
    updated_at: at,
    ...extra,
  })
  const rows = [
    row("j_nightly", "nightly", { lasso_job: mirror.id }),
    row("j_soon", "soon", { cron: "", once_at: once, next_run: once }),
    row("j_spent", "spent", { cron: "", once_at: Date.now() - 86400_000, next_run: null }),
    row("j_watch", "watch", { command: "df -h", timeout_seconds: 45, created_by: "bot" }),
    row("j_legacy", "legacy", {
      webhook_key_hash: hash("throne8-legacy-key"),
      legacy_hook: "jess/legacy",
    }),
    row("j_hooked", "hooked", { webhook_key_hash: hash("pwh_hooked_key") }),
    row("j_paused", "paused", { enabled: 0 }),
  ]
  for (const r of rows) {
    const keys = Object.keys(r)
    await h.store.db.run(
      `INSERT INTO chat_jobs (${keys.join(", ")}) VALUES (${keys.map(() => "?").join(", ")})`,
      ...Object.values(r),
    )
  }
  // One of them had a firing waiting for its bot.
  await h.store.db.run(
    `INSERT INTO chat_bot_events (bot_id, kind, job_id, body, count, state, created_at)
       VALUES (?, 'job', 'j_hooked', ?, 1, 'queued', ?)`,
    w.jess.id,
    JSON.stringify({
      triggers: ["webhook"],
      first_at: at,
      last_at: at,
      payloads: [{ at, text: "old body" }],
      omitted: 0,
    }),
    at,
  )
  expect(await migrateBotJobs(h.store.db, jobs, () => {})).toBe(rows.length)
  // Once: a second start moves nothing.
  expect(await migrateBotJobs(h.store.db, jobs, () => {})).toBe(0)
  const moved = await targets.list("jess")
  const by = (name: string) => moved.find((one) => one.name === name)!
  expect(moved.map((one) => one.name)).toEqual([
    "hooked",
    "legacy",
    "nightly",
    "paused",
    "soon",
    "spent",
    "watch",
  ])
  // The mirror is the job now: its id and its runs kept, one schedule, its next time carried.
  expect(by("nightly")).toMatchObject({
    id: mirror.id,
    cron: "0 3 * * *",
    time_zone: "America/New_York",
    next_run: new Date(later).toISOString(),
    last_run_id: "run_mirrorold",
  })
  expect(
    (await jobs.list())
      .find((one) => one.id === mirror.id)
      ?.triggers.filter((t) => t.kind === "schedule"),
  ).toHaveLength(1)
  expect(by("soon")).toMatchObject({
    once_at: new Date(once).toISOString(),
    done: false,
    next_run: new Date(once).toISOString(),
  })
  expect(by("spent")).toMatchObject({ done: true, enabled: true })
  expect(by("spent").next_run).toBeUndefined()
  expect(by("watch")).toMatchObject({
    command: "df -h",
    timeout_seconds: 45,
    created_by: "bot",
    webhook: false,
  })
  expect(by("paused")).toMatchObject({ enabled: false })
  expect(by("legacy")).toMatchObject({ webhook: true, legacy_path: "/hooks/bots/jess/legacy" })
  expect(by("hooked")).toMatchObject({ webhook: true, legacy_path: "/hooks/jobs/j_hooked" })
  // Their old addresses answer their old keys, and nothing else.
  expect((await jobs.botWebhook("/hooks/bots/jess/legacy", "throne8-legacy-key"))?.job_id).toBe(
    by("legacy").id,
  )
  expect((await jobs.botWebhook("/hooks/jobs/j_hooked", "pwh_hooked_key"))?.job_id).toBe(
    by("hooked").id,
  )
  expect(await jobs.botWebhook("/hooks/jobs/j_hooked", "pwh_other")).toBeUndefined()
  // What waited for the bot is the new job's, and reads as before.
  await seen()
  const waiting = await h.claim(w.jess.token)
  expect(waiting?.meta).toMatchObject({
    job: "hooked",
    job_id: by("hooked").id,
    trigger: "webhook",
  })
  expect(waiting?.content).toContain("old body")
  await h.ack(w.jess.token, [waiting!.id])
  for (const one of moved) await targets.remove("jess", one.id)
}, 180_000)

/** A chat_jobs row as production has them, with what a test changes of it. */
const chatRow = (id: string, name: string, extra: Record<string, unknown> = {}) => ({
  id,
  bot_id: w.jess.id,
  name,
  message: `${name} message`,
  cron: "0 3 * * *",
  once_at: null,
  time_zone: "UTC",
  enabled: 1,
  next_run: Date.now() + 3600_000,
  webhook_key_hash: null,
  legacy_hook: null,
  command: null,
  timeout_seconds: 120,
  created_by: "owner",
  lasso_job: null,
  created_at: new Date().toISOString(),
  updated_at: new Date().toISOString(),
  ...extra,
})
const insertChat = (row: Record<string, unknown>) =>
  h.store.db.run(
    `INSERT INTO chat_jobs (${Object.keys(row).join(", ")}) VALUES (${Object.keys(row)
      .map(() => "?")
      .join(", ")})`,
    ...(Object.values(row) as string[]),
  )
const keyHash = (key: string) => new Bun.CryptoHasher("sha256").update(key).digest("hex")

/** What the release before the move does to a chat job's Job (its bot-jobs.ts). */
const mirrorCode = (id: string) =>
  `import { job } from "throne/jobs"\n\nexport default job({ run: (ctx) => ctx.botJob("${id}") })\n`
const mirrorOf = async (id: string, name: string, enabled: boolean) => {
  const job = await jobs.create({
    name: `jess.${name}`,
    spec: { code: mirrorCode(id), settings: { one_at_a_time: true, timeout_seconds: 300 } },
    enabled,
    owner_kind: "bot",
    owner: "jess",
  })
  await h.store.db.run("UPDATE chat_jobs SET lasso_job = ? WHERE id = ?", job.id, id)
  return job
}

const hookDeps = (): HookDeps => ({ store: jobs, runner, limiter: new HookLimiter() })
const post = async (path: string, key: string, body: string) => {
  const url = new URL(`http://throne${path}`)
  const answer = await serveBotJobHook(
    new Request(url, { method: "POST", headers: { authorization: `Bearer ${key}` }, body }),
    url,
    hookDeps(),
  )
  return { status: answer?.status, json: (await answer?.json()) as any }
}

/** Claims and acks every event waiting, and answers them. */
const drain = async () => {
  const taken = []
  for (;;) {
    const one = await h.claim(w.jess.token)
    if (!one) return taken
    taken.push(one)
    await h.ack(w.jess.token, [one.id])
  }
}

const clearJobs = async () => {
  await targets.removeBot("jess")
  await h.store.db.run("DELETE FROM chat_jobs")
  await h.store.db.run("DELETE FROM job_bot_moves")
  await drain()
}

const tool = (name: string, args: Record<string, unknown>) =>
  h.call(w.jess.token, "POST", `/bot/v1/${name}`, args)

test("a webhook job turned off in chat keeps firing after the move, bursts and all, its schedule off", async () => {
  await insertChat(
    chatRow("j_mail", "mail", {
      cron: "0 0 1 1 *",
      enabled: 0,
      next_run: Date.now() + 86400_000,
      webhook_key_hash: keyHash("pwh_mail_key"),
      legacy_hook: "jess/mail",
    }),
  )
  await mirrorOf("j_mail", "mail", false)
  expect(await migrateBotJobs(h.store.db, jobs, () => {})).toBe(1)
  const [job] = await targets.list("jess")
  expect(job).toMatchObject({ enabled: false, webhook: true })
  expect(job!.next_run).toBeUndefined()
  expect(await jobs.due(Date.now() + 400 * 86400_000)).toEqual([])
  // Away: the sender is told to try again, as chat told it.
  await h.store.db.run("UPDATE chat_bots SET channel_seen_at = NULL WHERE id = ?", w.jess.id)
  expect((await post("/hooks/bots/jess/mail", "pwh_mail_key", "{}")).status).toBe(409)
  await seen()
  // A burst past the one-at-a-time and the rate limit: none refused, none lost.
  const burst = await Promise.all(
    Array.from({ length: 20 }, (_, n) =>
      post("/hooks/bots/jess/mail", "pwh_mail_key", `mail ${n}`),
    ),
  )
  expect(burst.map((one) => one.status)).toEqual(Array.from({ length: 20 }, () => 202))
  for (const one of burst) await settled(one.json.run_id)
  const events = await drain()
  expect(events).toHaveLength(1)
  expect(events[0]!.meta.webhook_payloads).toBe("20")
  for (let n = 0; n < 25; n++) {
    const more = await post("/hooks/bots/jess/mail", "pwh_mail_key", "again")
    expect(more.status).toBe(202)
    await settled(more.json.run_id)
  }
  await drain()
  // Editing it leaves the webhook on, and turning it on starts its schedule.
  expect((await tool("job_update", { job: "j_mail", message: "Read the mail." })).status).toBe(200)
  expect((await post("/hooks/bots/jess/mail", "pwh_mail_key", "x")).status).toBe(202)
  const on = await tool("job_update", { job: "mail", enabled: true })
  expect(on.json.job).toMatchObject({ enabled: true })
  expect(on.json.job.next_run).toBeDefined()
  const off = await tool("job_update", { job: "mail", enabled: false })
  expect(off.json.job).toMatchObject({ enabled: false, webhook: true })
  const run = await post("/hooks/bots/jess/mail", "pwh_mail_key", "x")
  expect(run.status).toBe(202)
  await settled(run.json.run_id)
  await clearJobs()
}, 180_000)

test("a fired one-off is armed again by a new time, and an old chat id still names its job", async () => {
  await insertChat(
    chatRow("j_fired", "fired", { cron: "", once_at: Date.now() - 86400_000, next_run: null }),
  )
  await mirrorOf("j_fired", "fired", false)
  await migrateBotJobs(h.store.db, jobs, () => {})
  expect((await targets.list("jess"))[0]).toMatchObject({ done: true, enabled: true })
  const at = new Date(Date.now() + 3600_000).toISOString()
  const armed = await tool("job_update", { job: "j_fired", once_at: at })
  expect(armed.json.job).toMatchObject({ done: false, enabled: true, next_run: at })
  expect(await jobs.due(Date.parse(at) + 1000)).toHaveLength(1)
  expect((await tool("job_delete", { job: "j_fired" })).status).toBe(200)
  expect(await targets.list("jess")).toEqual([])
  await clearJobs()
}, 180_000)

test("saving a bot job in Jobs keeps its bot", async () => {
  const made = await tool("job_create", {
    name: "gauge",
    message: "Read it.",
    cron: "0 0 1 1 *",
    time_zone: "UTC",
    command: "df -h",
  })
  const id = made.json.job.id as string
  const bot = (await jobs.must(id)).spec.bot
  const update = jobActions({ store: jobs, runner }).find((one) => one.name === "update_job")!
  const save = (args: Record<string, unknown>) =>
    (update.run as (args: unknown) => Promise<unknown>)({ job: id, ...args })
  const code = (await jobs.must(id)).spec.code
  await save({ code, settings: { retries: 2 } })
  await save({ ui: { html: "<p>gauge</p>" } })
  await save({ code, dependencies: {} })
  expect((await jobs.must(id)).spec).toMatchObject({ bot, settings: { retries: 2 } })
  await expect(save({ code: "export default 1" })).rejects.toThrow("fires its bot")
  // And the bot's own change keeps what was set here.
  await tool("job_update", { job: id, message: "Read it again." })
  expect((await jobs.must(id)).spec).toMatchObject({
    settings: { retries: 2 },
    ui: { html: "<p>gauge</p>" },
  })
  await clearJobs()
}, 180_000)

test("an agent writes a job in files, edits it, and a change that does not build leaves it be", async () => {
  const actions = jobActions({ store: jobs, runner })
  const act = async <T = any>(name: string, args: Record<string, unknown>): Promise<T> =>
    (await (actions.find((one) => one.name === name)!.run as (args: unknown) => unknown)(args)) as T
  const main = `import { Effect, Schema } from "effect"
import { Script } from "throne"
import { greet } from "./lib/greet.ts"
export default Script.make("files", {
  output: Schema.Void,
  run: () => Effect.sync(() => console.log("one\\ntwo\\n" + greet("Ada"))),
})
`
  const greet = 'export const greet = (name: string) => "Hello " + name\n'
  const files = { "main.ts": main, "lib/greet.ts": greet }
  // A check answers and keeps nothing.
  const checked = await act("create_job", { name: "files", files, check: true })
  expect(checked).toEqual({ check: { ok: true } })
  await expect(jobs.must("files")).rejects.toThrow("no job files")
  const lost = await act("create_job", { name: "files", code: main, check: true })
  expect(lost.check).toMatchObject({ ok: false, error: expect.stringContaining("./lib/greet.ts") })

  const made = await act("create_job", { name: "files", files })
  expect(made.job).toMatchObject({ revision: 1, build: { ok: true } })
  const said = async () => {
    const { run } = await act("run_job", { job: "files" })
    for (let n = 0; n < 200 && (await jobs.run(run.id))?.ended_at === null; n++) await Bun.sleep(50)
    expect((await jobs.run(run.id))?.status).toBe("succeeded")
    return (await act("read_run_log", { run: "files", tail: 1 })).log
  }
  expect(await said()).toBe("Hello Ada")

  // One edit; the other file stays.
  const edit = { file: "lib/greet.ts", old: "Hello", new: "Bye $&" }
  const edited = await act("update_job", { job: "files", edits: [edit], revision: 1 })
  expect(edited.job).toMatchObject({ revision: 2, spec: { code: main } })
  expect(await said()).toBe("Bye $& Ada")
  // Written against the revision before: someone else's change is not lost.
  await expect(act("update_job", { job: "files", code: main, revision: 1 })).rejects.toThrow(
    "at revision 2, not 1",
  )
  await expect(
    act("update_job", { job: "files", edits: [{ old: "nowhere", new: "" }] }),
  ).rejects.toThrow("0 times, not once")

  // What does not build is answered with why, and is nowhere after.
  const broken = await act("update_job", {
    job: "files",
    files: { "lib/greet.ts": null },
    enabled: false,
  })
  expect(broken.rejected.error).toContain("greet")
  expect(broken.job).toMatchObject({ revision: 2, enabled: true })
  expect(await said()).toBe("Bye $& Ada")

  // Nor does one whose types are wrong, said by its file and line.
  const wrong = { file: "lib/greet.ts", old: "+ name", new: "+ name.length()" }
  const mistyped = await act("update_job", { job: "files", edits: [wrong] })
  expect(mistyped.rejected.error).toContain("lib/greet.ts(1,")
  expect(mistyped.job.revision).toBe(2)

  const restored = await act("restore_job_revision", { job: "files", revision: 1 })
  expect(restored.job.revision).toBe(3)
  expect(await said()).toBe("Hello Ada")
  const { revisions } = await act("list_job_revisions", { job: "files" })
  expect(revisions.map((one: any) => [one.revision, one.ok, one.live])).toEqual([
    [3, true, true],
    [2, true, false],
    [1, true, false],
  ])

  // A name that is taken changes nothing else.
  await act("create_job", { name: "taken" })
  await expect(
    act("update_job", { job: "files", name: "taken", code: "export default 1" }),
  ).rejects.toThrow("already named")
  expect((await jobs.must("files")).revision).toBe(3)
  await jobs.remove("taken")
  await expect(
    act("update_job", { job: "files", files: { lib: "x", "lib/b.ts": "1" } }),
  ).rejects.toThrow("both a file and a folder")

  for (const path of [
    "../out.ts",
    "/etc/x.ts",
    "a/../../b.ts",
    "package.json",
    "node_modules/a.ts",
  ])
    await expect(act("update_job", { job: "files", files: { [path]: "1" } })).rejects.toThrow(path)
  await expect(
    act("update_job", { job: "files", files: { "lib/z.ts": 'import "left-pad"' } }),
  ).rejects.toThrow("no npm packages: left-pad")
  await jobs.remove("files")
}, 180_000)

test("jobs an older release took back are moved again, firing once", async () => {
  const later = Date.now() + 3600_000
  await insertChat(
    chatRow("j_back", "back", { next_run: later, webhook_key_hash: keyHash("pwh_back") }),
  )
  await insertChat(chatRow("j_new", "new", { next_run: later }))
  await mirrorOf("j_back", "back", true)
  await migrateBotJobs(h.store.db, jobs, () => {})
  const moved = await targets.list("jess")
  // The older release: it mirrors onto the Job each chat row names, over its spec and schedule.
  const linked = await h.store.db.all<{ id: string; lasso_job: string }>(
    "SELECT id, lasso_job FROM chat_jobs",
  )
  expect(linked.map((one) => one.lasso_job).toSorted()).toEqual(
    moved.map((one) => one.id).toSorted(),
  )
  for (const row of linked) {
    await jobs.update(row.lasso_job, { spec: { code: mirrorCode(row.id) }, enabled: true })
    await h.store.db.run(
      "DELETE FROM job_triggers WHERE job_id = ? AND kind = 'schedule'",
      row.lasso_job,
    )
    await jobs.addTrigger(row.lasso_job, "schedule", { cron: "0 3 * * *", time_zone: "UTC" })
  }
  await h.store.db.run(
    "UPDATE chat_jobs SET message = 'changed there', next_run = ? WHERE id = 'j_new'",
    later + 60_000,
  )
  expect(await migrateBotJobs(h.store.db, jobs, () => {})).toBe(2)
  expect(await migrateBotJobs(h.store.db, jobs, () => {})).toBe(0)
  const again = await targets.list("jess")
  expect(again.map((one) => one.id)).toEqual(moved.map((one) => one.id))
  expect(again.find((one) => one.name === "new")).toMatchObject({
    message: "changed there",
    next_run: new Date(later + 60_000).toISOString(),
  })
  for (const one of await jobs.list()) {
    const kinds = one.triggers.map((t) => t.kind).toSorted()
    expect(kinds.filter((k) => k === "schedule")).toHaveLength(1)
    expect(kinds.filter((k) => k === "webhook").length).toBeLessThanOrEqual(1)
  }
  expect((await jobs.botWebhook("/hooks/jobs/j_back", "pwh_back"))?.job_id).toBe(
    again.find((one) => one.name === "back")!.id,
  )
  // Deleted here, it does not come back with that release.
  await targets.remove("jess", "new")
  expect(await h.store.db.all("SELECT id FROM chat_jobs")).toEqual([{ id: "j_back" }])
  await clearJobs()
}, 180_000)

test("a chat job that cannot be moved is told and tried again, and the rest move", async () => {
  await insertChat(chatRow("j_bad", "bad", { message: "", created_at: "2000-01-01" }))
  await insertChat(chatRow("j_good", "good"))
  const told: Unmoved[] = []
  const tell = async (one: Unmoved) => void told.push(one)
  expect(await migrateBotJobs(h.store.db, jobs, () => {}, Date.now, tell)).toBe(1)
  expect(told).toMatchObject([{ chat_job: "j_bad", bot: "jess", name: "bad" }])
  expect((await targets.list("jess")).map((one) => one.name)).toEqual(["good"])
  await h.store.db.run("UPDATE chat_jobs SET message = 'fixed' WHERE id = 'j_bad'")
  expect(await migrateBotJobs(h.store.db, jobs, () => {}, Date.now, tell)).toBe(1)
  await clearJobs()
}, 180_000)

test("a one-off waiting for its bot at the move still fires, from its new schedule", async () => {
  const at = Date.now() - 60_000
  await insertChat(chatRow("j_wait", "wait", { cron: "", once_at: at, next_run: at }))
  const mirror = await mirrorOf("j_wait", "wait", true)
  await jobs.beginRun({
    id: "run_waiting",
    job: mirror,
    revision: 1,
    trigger_kind: "schedule",
    input: null,
  })
  await migrateBotJobs(h.store.db, jobs, () => {})
  expect((await jobs.run("run_waiting"))?.status).toBe("cancelled")
  await seen()
  await new JobClock(jobs, runner, () => {}).tick()
  await eventually(async () => (await jobs.runs({ job: mirror.id }))[0]?.status === "succeeded")
  expect((await drain()).map((one) => one.meta.job)).toEqual(["wait"])
  await clearJobs()
}, 180_000)

test("a run by hand begun on a mirror's revision fires the bot job it is now", async () => {
  await insertChat(chatRow("j_hand", "hand"))
  const mirror = await mirrorOf("j_hand", "hand", true)
  await jobs.beginRun({
    id: "run_byhand",
    job: mirror,
    revision: 1,
    trigger_kind: "manual",
    input: null,
  })
  await migrateBotJobs(h.store.db, jobs, () => {})
  await seen()
  expect(await targets.fire("run_byhand", null)).toMatchObject({ fired: "prompt" })
  await jobs.markRun("run_byhand", "succeeded")
  await clearJobs()
}, 180_000)

test("a one-off whose bot is away waits, its run asleep, and fires once the bot is back", async () => {
  await h.store.db.run("UPDATE chat_bots SET channel_seen_at = NULL WHERE id = ?", w.jess.id)
  const id = (
    await tool("job_create", {
      name: "later",
      message: "Now.",
      once_at: new Date(Date.now() + 1500).toISOString(),
      time_zone: "UTC",
    })
  ).json.job.id as string
  await Bun.sleep(1600)
  await new JobClock(jobs, runner, () => {}).tick()
  const [run] = await jobs.runs({ job: id })
  await eventually(async () => (await jobs.run(run!.id))?.status === "waiting")
  await seen()
  // Its next look, 30 seconds on, comes now.
  await h.store.db.run(
    "UPDATE job_run_steps SET wake_at = ? WHERE run_id = ? AND status = 'waiting'",
    Date.now() - 1,
    run!.id,
  )
  await work.runs.wake(run!.id)
  expect((await settled(run!.id)).output).toMatchObject({ fired: "prompt", status: "queued" })
  expect((await jobs.steps(run!.id)).map((one) => one.step)).toEqual([
    "bot job",
    "sleep 30s",
    "bot job#2",
  ])
  expect((await drain()).map((one) => one.meta.job)).toEqual(["later"])
  await clearJobs()
}, 180_000)

test("a watch's run begun by a script before a restart is finished without firing again", async () => {
  await seen()
  const id = (
    await tool("job_create", {
      name: "tide",
      message: "Tide.",
      cron: "0 0 1 1 *",
      time_zone: "UTC",
      command: "tide",
    })
  ).json.job.id as string
  const job = await jobs.must(id)
  const run = "run_cutoff"
  await jobs.beginRun({ id: run, job, revision: 1, trigger_kind: "manual", input: null })
  await jobs.stepStarted(run, "bot job", 1)
  await jobs.stepEnded(run, "bot job", 1, {
    status: "succeeded",
    output: { fired: "watch", watch_run: run },
  })
  await jobs.stepStarted(run, "bot job ended", 1)
  watchResults.push({ exit_code: 0, timed_out: false, output: "high\n", ms: 2 })
  await work.runs.start(run, { job: id, revision: 1, trigger_kind: "manual", input: null })
  const done = await settled(run)
  expect(done.run.status).toBe("succeeded")
  expect(done.output).toMatchObject({ fired: "watch", status: "output", exit: 0 })
  expect((await jobs.steps(run)).filter((one) => one.step === "bot job")).toHaveLength(1)
  expect(await drain()).toHaveLength(1)
  await clearJobs()
}, 180_000)

test("cancelling a watch's run ends it while its command goes on", async () => {
  await seen()
  const id = (
    await tool("job_create", {
      name: "slow",
      message: "Slow.",
      cron: "0 0 1 1 *",
      time_zone: "UTC",
      command: "sleep 60",
    })
  ).json.job.id as string
  holds.watchGate = Promise.withResolvers<void>()
  const run = await runner.startRun(id, { trigger_kind: "manual" })
  await eventually(async () =>
    (await jobs.steps(run.id)).some((one) => one.step === "bot job ended"),
  )
  expect((await runner.cancel(run.id)).status).toBe("cancelled")
  // The watch runs one at a time: the next is not refused.
  const next = await runner.startRun(id, { trigger_kind: "manual" })
  holds.watchGate.resolve()
  holds.watchGate = undefined
  expect((await settled(next.id)).run.status).toBe("succeeded")
  await Bun.sleep(800)
  expect((await jobs.run(run.id))?.status).toBe("cancelled")
  await clearJobs()
}, 180_000)

test("a deleted chat bot takes its jobs with it", async () => {
  await h.store.addBot("gone")
  const id = (await h.store.botByName("gone")).id
  await h.store.jobs.create(
    id,
    { name: "n", message: "m", cron: "0 3 * * *", time_zone: "UTC" },
    "bot",
  )
  expect(await jobs.list()).toHaveLength(1)
  await h.store.deleteBot("gone")
  expect(await jobs.list()).toEqual([])
}, 180_000)

test("the updates' schedule follows the setting", async () => {
  await work.schedule("04:00", "America/Los_Angeles")
  await work.schedule("04:00", "America/Los_Angeles")
  await work.schedule("05:30", "UTC")
  await work.scheduleBriefs("08:00", "15:00", "UTC")
  await work.scheduleBriefs("08:00", "15:00", "America/Los_Angeles")
  await work.scheduleBriefs("08:30", "14:15", "America/Los_Angeles")
})

test("share workflows resume by generation and email without repeating completed steps", async () => {
  for (const job of ["share-setup", "share-publish", "share-invite"] as const) {
    const id = job + "-generation-test"
    await work.share!(job, "input", id)
    await work.share!(job, "input", id)
  }
  expect(shareSteps).toEqual(["share-setupinput", "share-publishinput", "share-inviteinput"])
}, 180_000)

test("DBOS retries an invitation after workerd accepted it and the sink gets one email", async () => {
  const { shares, page, id, fault, mail } = await sharingHarness(work)
  holds.runShare = (job, input) => shares.step(job, input)
  try {
    fault.fail = "invite"
    await shares.save(page, id, { visibility: "people", people: { [email]: "view" } })
    expect((await shares.list(page))[0]?.status).toBe("live")
    expect(fault.attempts).toBe(2)
    expect(await mail()).toHaveLength(1)
  } finally {
    holds.runShare = undefined
  }
}, 180_000)
