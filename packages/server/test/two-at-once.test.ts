import { expect, test } from "bun:test"
import { starterScript } from "../src/jobs/spec.ts"
import { JobStore } from "../src/jobs/store.ts"
import { memoryStore } from "../src/store.ts"

test("a trigger that is turned off as its schedule is changed stays off, on the new one", async () => {
  const db = await memoryStore()
  const seal = { seal: (one: string) => one, open: (one: string) => one }
  const jobs = new JobStore(db, Date.now, seal)
  const job = await jobs.create({
    name: "tides",
    spec: { code: starterScript },
    owner_kind: "person",
    owner: "you",
  })
  const { trigger } = await jobs.addTrigger(job.id, "schedule", { cron: "0 6 * * *" })
  for (const hour of [1, 2, 3, 4, 5]) {
    await jobs.updateTrigger(trigger.id, { enabled: true })
    await Promise.all([
      jobs.updateTrigger(trigger.id, { config: { cron: `0 ${hour} * * *` } }),
      jobs.updateTrigger(trigger.id, { enabled: false }),
    ])
    expect(await jobs.trigger(trigger.id)).toMatchObject({
      enabled: false,
      next_fire: null,
      config: { cron: `0 ${hour} * * *` },
    })
  }
  // A webhook's key is of the kind it has, whoever asked last.
  const { trigger: hook } = await jobs.addTrigger(job.id, "webhook", {})
  await Promise.all([
    jobs.updateTrigger(hook.id, { auth: "github" }),
    jobs.rotateWebhook(hook.id),
    jobs.updateTrigger(hook.id, { enabled: false }),
  ])
  const now = (await jobs.trigger(hook.id))!
  expect([now.auth, now.enabled]).toEqual(["github", false])
  expect(await jobs.hookSecret(hook.id)).toBeTruthy()
})
