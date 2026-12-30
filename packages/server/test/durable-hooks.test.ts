// A webhook's delivery and its run, in the database and on DBOS: a sender hears that it was taken only
// once its run is there, and what has no run can be sent again.
import { expect, test } from "bun:test"
import { createHmac } from "node:crypto"
import { HookLimiter, type HookDeps, serveJobHook } from "../src/jobs/hook.ts"
import { JobStore } from "../src/jobs/store.ts"
import { h, jobs, runner, settled, useDurable } from "./durable-fixture.ts"

useDurable()

const hooked = async (name: string, settings = {}) => {
  const job = await jobs.create({
    name,
    spec: {
      code: `import { Effect } from "effect"\nimport { Script } from "throne"\nexport default Script.make("${name}", { run: (input) => Effect.succeed(input) })`,
      settings,
    },
    owner_kind: "person",
    owner: "you",
  })
  await runner.build(job.id, job.revision)
  const store = new JobStore(h.store.db, Date.now, { seal: (one) => one, open: (one) => one })
  const { trigger, key } = await store.addTrigger(job.id, "webhook", {}, "github")
  const send = async (delivery: string, body = `{"n":1}`, deps: Partial<HookDeps> = {}) => {
    const answer = await serveJobHook(
      new Request("http://throne/", {
        method: "POST",
        headers: {
          "x-github-delivery": delivery,
          "x-hub-signature-256": `sha256=${createHmac("sha256", key!).update(body).digest("hex")}`,
        },
        body,
      }),
      trigger.id,
      { store, runner, limiter: new HookLimiter(), readyMs: 10, ...deps },
    )
    return { status: answer.status, body: (await answer.json()) as any }
  }
  const runs = async () =>
    await h.store.db.all<{ id: string; status: string }>(
      "SELECT id, status FROM job_runs WHERE job_id=? ORDER BY n",
      job.id,
    )
  const noted = async () =>
    (
      await h.store.db.all<{ delivery: string }>(
        "SELECT delivery FROM job_hook_deliveries WHERE trigger_id=? ORDER BY delivery",
        trigger.id,
      )
    ).map((one) => one.delivery)
  return { job, trigger, send, runs, noted }
}

test("a delivery is noted with its run, once, however many tries come at the same time", async () => {
  const { send, runs, noted } = await hooked("once")
  // Throne is only starting: nothing is noted, so the next try is no replay.
  const starting = { runner: { ...runner, ready: async () => false } as never }
  expect((await send("a", undefined, starting)).status).toBe(503)
  expect([await noted(), await runs()]).toEqual([[], []])
  const all = await Promise.all(Array.from({ length: 6 }, () => send("a")))
  expect(all.map((one) => one.status).toSorted()).toEqual([202, 409, 409, 409, 409, 409])
  expect(await noted()).toEqual(["a"])
  expect(await runs()).toHaveLength(1)
  await settled((await runs())[0]!.id)
}, 60_000)

test("a job that is busy takes no delivery, and forgets none that it took", async () => {
  const { job, trigger, send, runs, noted } = await hooked("alone", { one_at_a_time: true })
  await jobs.beginRun({
    id: "run_alone",
    job,
    revision: 1,
    trigger_kind: "manual",
    input: null,
    claims: { trigger: trigger.id, ids: ["before"], keepMs: 60_000 },
  })
  expect(await send("b")).toMatchObject({
    status: 409,
    body: { error: expect.stringContaining("one at a time") },
  })
  expect(await send("before")).toMatchObject({
    status: 409,
    body: { error: expect.stringContaining("a replay") },
  })
  expect(await noted()).toEqual(["before"])
  await jobs.markRun("run_alone", "cancelled")
  expect((await send("b")).status).toBe(202)
  await settled((await runs())[1]!.id)
}, 60_000)

test("one whose run could not be launched can be sent again", async () => {
  const { send, runs, noted } = await hooked("launch")
  const { control } = runner
  runner.control = { ...control!, start: async () => Promise.reject(new Error("no")) }
  await expect(send("c")).rejects.toThrow("no")
  runner.control = control!
  expect(await noted()).toEqual([])
  expect((await send("c")).status).toBe(202)
  expect((await runs()).map((one) => one.status)[0]).toBe("failed")
  await settled((await runs())[1]!.id)
}, 60_000)

test("one whose run throne did not come to launch is launched as it starts", async () => {
  const { job, trigger, send } = await hooked("left")
  await jobs.beginRun({
    id: "run_left",
    job,
    revision: 1,
    trigger_id: trigger.id,
    trigger_kind: "webhook",
    input: { n: 7 },
    claims: { trigger: trigger.id, ids: ["d"], keepMs: 60_000 },
  })
  // Its sender hears that it was taken, and so it is.
  expect((await send("d")).status).toBe(409)
  await runner.launchLeft(Date.now() + 1)
  expect(await settled("run_left")).toMatchObject({
    run: { status: "succeeded" },
    output: { n: 7 },
  })
  await runner.launchLeft(Date.now() + 1)
  expect((await jobs.run("run_left"))!.status).toBe("succeeded")
}, 60_000)
