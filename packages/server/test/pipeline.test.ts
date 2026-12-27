// What the journeys (e2e/pipelines.ts) cannot place: what a graph may not be,
// two things in the same moment, and time limits.
import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import type { Db } from "@throne/chat-server/pg"
import { botAccess } from "../src/bot-tools.ts"
import { decideItem } from "../src/decisions/rules.ts"
import { badGraph } from "../src/jobs/graph.ts"
import { itemOf, lineId, Pipelines } from "../src/jobs/pipeline.ts"
import { type Graph, pipeline, type PipelineParts } from "../src/jobs/sdk/runtime.ts"
import { JobError, JobStore } from "../src/jobs/store.ts"
import { EventLog } from "../src/log/log.ts"
import { PushDelivery } from "../src/push/deliver.ts"
import { PushStore } from "../src/push/store.ts"
import { memoryStore } from "../src/store.ts"

const graphOf = (wire: (parts: PipelineParts) => void): Graph => pipeline(wire).graph()

describe("a graph", () => {
  const bad = (wire: (parts: PipelineParts) => void) => badGraph(graphOf(wire))
  test("is refused, saying why", () => {
    expect(bad(() => {})).toContain("nothing is wired")
    expect(
      bad(({ input, script }) => input.to(script("a")).to(script("b")).to(script("a"))),
    ).toContain("leads back to itself")
    expect(bad(({ service, script }) => script("a").to(service("s")))).toContain("it only emits")
    expect(bad(({ service, duet }) => duet("Claude").to(service("s")))).toContain(
      "nothing comes out",
    )
    expect(
      bad(({ service, duet }) =>
        service("s").gather({ by: "facts.x", quiet: "1s", most: "5s" }).to(duet("Claude")),
      ),
    ).toContain("gather goes before a script")
    expect(bad(({ service, script }) => service("s").digest(["06:00"]).to(script("a")))).toContain(
      "a digest goes to",
    )
    expect(bad(({ service, duet }) => service("s").digest(["6am"]).to(duet("Claude")))).toContain(
      "HH:MM",
    )
    expect(bad(({ service, output }) => service("s").to(output))).toContain("answers an input")
    expect(
      bad(({ service, duet }) => {
        service("s").to(duet("Claude"))
        service("s").to(duet("Claude"))
      }),
    ).toContain("wired twice")
    expect(
      bad(({ service, duet }) =>
        service("s").decide({ rules: [], otherwise: "log" }).on("deliver").to(duet("Claude")),
      ),
    ).toContain("at least one rule")
  })
  test("one script in two places is one part, unless it is given two ways", () => {
    const graph = graphOf(({ service, script }) => {
      service("a").to(script("x"))
      service("b").to(script("x"))
    })
    expect(graph.nodes.filter((one) => one.id === "script:x")).toHaveLength(1)
    expect(() =>
      graphOf(({ service, script }) => {
        service("a").to(script("x"))
        service("b").to(script("x", { at_once: 2 }))
      }),
    ).toThrow("two ways")
  })
  test("a part has a title of its own, which is no other part", () => {
    const wired = (title: string) =>
      graphOf(({ service, script }) => void service("a", { title }).to(script("x")))
    expect(wired("iMessage").nodes[0]).toEqual({
      id: "service:a",
      kind: "service",
      name: "a",
      title: "iMessage",
    })
    expect(badGraph(wired("iMessage"))).toBeUndefined()
    expect(badGraph(wired(" "))).toContain("title")
  })
  test("a script's answer is an item by its text, or whole", () => {
    expect(itemOf("hi")).toEqual({ text: "hi", value: "hi" })
    expect(itemOf({ id: 7, text: "hi", facts: { vip: true } })).toMatchObject({
      id: "7",
      facts: { vip: true },
    })
    expect(itemOf({ amount: 3 })).toMatchObject({ data: { amount: 3 }, value: { amount: 3 } })
  })
})

describe("a pipeline", () => {
  let db: Db
  /** Whether this throne still runs them. */
  let open: boolean
  let now: number
  let jobs: JobStore
  let push: PushStore
  let sent: string[]
  let starts: Array<{ id: string; input: unknown }>
  let starting: () => Promise<void>
  let raised: string[]
  let pipelines: Pipelines
  let delivery: PushDelivery
  const day = 86_400_000

  beforeEach(async () => {
    db = await memoryStore()
    open = true
    now = Date.parse("2026-12-26T12:00:00Z")
    const clock = () => now
    const log = new EventLog(db, () => [], clock)
    jobs = new JobStore(db, clock)
    push = new PushStore(db, log, { seal: (one) => one, open: (one) => one }, clock)
    sent = []
    starts = []
    raised = []
    starting = async () => {}
    pipelines = new Pipelines({
      db,
      jobs,
      push,
      start: async (job, { id, input, trigger_kind }) => {
        await starting()
        starts.push({ id, input })
        const found = await jobs.must(job)
        return jobs.beginRun({ id, job: found, revision: 1, trigger_kind, input })
      },
      cancel: async (run) => jobs.markRun(run, "cancelled"),
      wake: async () => {},
      ended: async () => {},
      bot: async (name) => name,
      project: async (name) => ({ id: name, name }),
      held: () => open,
      tell: {
        raise: async ({ question }) => raised.push(question),
        open: async () => [],
        withdraw: async () => {},
      },
      now: clock,
    })
    delivery = new PushDelivery(
      push,
      {
        bot: async () => {},
        project: async () => {},
        job: async () => {},
        duet: async (_channel, text) => sent.push(text),
        decide: (item, decision) =>
          decideItem(item, decision, () => Promise.reject(new Error("no model"))),
      },
      () => true,
      clock,
    )
    for (const [name, spec] of [
      ["collect", { code: "x", service: {} }],
      ["facts", { code: "x" }],
      ["keep", { code: "x" }],
    ] as const)
      await jobs.create({ name, spec, owner_kind: "person", owner: "you" })
  })
  afterEach(async () => {
    // What an item asked for just before may still be looking.
    open = false
    starting = async () => {}
    await Bun.sleep(100)
    await db.close()
  })

  const make = async (wire: (parts: PipelineParts) => void) => {
    const had = await jobs.get("p")
    const job =
      had ??
      (await jobs.create({
        name: "p",
        spec: { code: "x", pipeline: true },
        owner_kind: "person",
        owner: "you",
      }))
    await pipelines.install(job, job.revision, await pipelines.place(job, graphOf(wire)))
    return job
  }
  const straight = ({ service, script, duet }: PipelineParts) =>
    void service("collect").to(script("facts")).to(duet("Claude"))
  const collect = async () => (await jobs.must("collect")).id
  const end = (id: string, output: unknown, status: "succeeded" | "failed" = "succeeded") =>
    jobs.markRun(id, status, { output, ...(status === "failed" ? { error: "no" } : {}) })
  const states = async () =>
    (await db.all<{ state: string }>("SELECT state FROM push_deliveries ORDER BY id")).map(
      (one) => one.state,
    )

  test("a script that is turned off or busy keeps what waits for it, however long", async () => {
    await make(straight)
    starting = async () => {
      throw new JobError("facts is turned off", 409)
    }
    await pipelines.emit(await collect(), { id: "a", text: "one" }, "x")
    for (let n = 0; n < 40; n++) {
      now += 11_000
      await pipelines.tick()
    }
    expect(await states()).toEqual(["waiting"])
    starting = async () => {}
    now += 11_000
    await pipelines.tick()
    expect(starts).toHaveLength(1)
    expect(starts[0]!.input).toMatchObject({ id: "a", text: "one" })
  })

  test("a start that was cut off is made again as the same run", async () => {
    await make(straight)
    let stopped = true
    const asked = Promise.withResolvers<void>()
    starting = () => {
      if (!stopped) return Promise.resolve()
      asked.resolve()
      return new Promise(() => {})
    }
    await pipelines.emit(await collect(), "one", "x")
    void pipelines.tick()
    await asked.promise
    const { run } = (await db.get<{ run: string }>("SELECT run FROM push_deliveries"))!
    // Another throne finds it claimed, with no run of that name.
    stopped = false
    const next = new Pipelines((pipelines as unknown as { deps: never }).deps)
    await next.tick()
    expect(starts).toHaveLength(0)
    now += 61_000
    await next.tick()
    expect(starts.map((one) => one.id)).toEqual([run])
  })

  test("held items outlive every limit, and a hold is told once a day", async () => {
    const job = await make(straight)
    await pipelines.hold("p", true)
    await pipelines.emit(await collect(), "one", "x")
    now += 9 * day
    await push.prune()
    await pipelines.check()
    await pipelines.check()
    expect(await states()).toEqual(["waiting"])
    expect(raised).toEqual(["The pipeline p is held, with 1 item waiting"])
    now += day + 1
    await pipelines.check()
    expect(raised).toHaveLength(2)
    // Released, it has its seven days again.
    await pipelines.hold("p", false)
    await push.prune()
    expect(await states()).not.toContain("failed")
    await pipelines.tick()
    expect(await states()).toEqual(["running"])
    expect((await jobs.runs({ job: job.id }))[0]!.status).toBe("running")
  })

  test("held while an item is being sent: that one goes, and what comes after waits", async () => {
    await make(({ service, duet }) => void service("collect").to(duet("Claude")))
    const id = await collect()
    await pipelines.emit(id, "one", "1")
    now += 11_000
    const sending = delivery.tick()
    await pipelines.hold("p", true)
    await sending
    await pipelines.emit(id, "two", "2")
    now += 60_000
    await delivery.tick()
    expect(sent.join()).not.toContain("two")
    await pipelines.hold("p", false)
    await delivery.tick()
    expect(sent.filter((one) => one.includes("one"))).toHaveLength(1)
    expect(sent.filter((one) => one.includes("two"))).toHaveLength(1)
  })

  test("a save and an item in the same moment: the line stays, or the item was never on it", async () => {
    await make(straight)
    const id = await collect()
    for (let n = 0; n < 8; n++) {
      const [saved, taken] = await Promise.allSettled([
        make(({ service, script }) => void service("collect").to(script("keep"))),
        pipelines.emit(id, { id: `n${n}`, text: `n${n}` }, "x"),
      ])
      expect(taken.status).toBe("fulfilled")
      const on = await db.get<{ enabled: number }>(
        `SELECT r.enabled FROM push_deliveries d JOIN push_routes r ON r.id=d.route ORDER BY d.id DESC LIMIT 1`,
      )
      expect(Boolean(on!.enabled), saved.status).toBe(true)
      for (const { id: run } of starts.splice(0)) await end(run, null)
      await db.run("UPDATE push_deliveries SET state='delivered',settled=?", now)
      await make(straight)
    }
  })

  test("what failed goes on once its script is run again, and its run with it", async () => {
    const job = await make(straight)
    await pipelines.emit(await collect(), "one", "x")
    await pipelines.tick()
    await end(starts[0]!.id, null, "failed")
    now += 6000
    await pipelines.tick()
    const journey = async () => (await jobs.runs({ job: job.id }))[0]!
    expect((await journey()).status).toBe("failed")
    const facts = await jobs.must("facts")
    await jobs.beginRun({
      id: "run_again",
      job: facts,
      revision: 1,
      trigger_kind: "retry",
      input: null,
      forked_from: starts[0]!.id,
    })
    await pipelines.tick()
    expect((await journey()).status).toBe("running")
    await end("run_again", "one, better")
    await pipelines.tick()
    now += 11_000
    await delivery.tick()
    await pipelines.tick()
    expect(sent.join()).toContain("one, better")
    expect((await journey()).status).toBe("succeeded")
  })

  test("gathered with others, an item ends when and as they do", async () => {
    const job = await make(
      ({ service, script, duet }) =>
        void service("collect")
          .gather({ by: "facts.chat", quiet: "1s", most: "5s" })
          .to(script("facts"))
          .to(duet("Claude")),
    )
    const id = await collect()
    await pipelines.emit(id, { text: "one", facts: { chat: "a" } }, "1")
    await pipelines.emit(id, { text: "two", facts: { chat: "a" } }, "2")
    now += 1500
    await pipelines.tick()
    expect(starts).toHaveLength(1)
    expect(starts[0]!.input).toHaveLength(2)
    await end(starts[0]!.id, { text: "both" })
    await pipelines.tick()
    const all = async () => (await jobs.runs({ job: job.id })).map((one) => one.status)
    expect(await all()).toEqual(["running", "running"])
    now += 11_000
    await delivery.tick()
    await pipelines.tick()
    await pipelines.tick()
    expect(await all()).toEqual(["succeeded", "succeeded"])
    expect(sent).toHaveLength(1)
  })

  test("a line of another decision model is held until the person lets it go", async () => {
    const job = await make(({ service, duet }) =>
      service("collect")
        .decide({
          model: "jev",
          questions: { noise: { type: "noul", instructions: "Is it noise?" } },
          rules: [{ answers: [{ question: "noise", at_least: 0.5 }], outcome: "log" }],
          otherwise: "deliver",
        })
        .on("deliver")
        .to(duet("Claude")),
    )
    expect(await pipelines.holdDecided(["other"])).toBe(0)
    expect(await pipelines.holdDecided(["jev"])).toBe(1)
    const row = await pipelines.row(job.id)
    expect(row.held_lines).toEqual([
      lineId(job.id, { from: "service:collect", to: "decide:decide" }),
    ])
  })

  test("a line that gathers no more gives on what it had gathered, each by itself", async () => {
    const wired = (gathers: boolean) => (parts: PipelineParts) => {
      const from = parts.service("collect")
      const kept = gathers ? from.gather({ by: "facts.chat", quiet: "1s", most: "5s" }) : from
      kept.to(parts.script("facts"))
    }
    await make(wired(true))
    const id = await collect()
    for (const text of ["one", "two", "three"])
      await pipelines.emit(id, { text, facts: { chat: "a" } }, text)
    await make(wired(false))
    now += 1500
    await pipelines.tick()
    expect(starts.map((one) => (one.input as { text: string }).text).toSorted()).toEqual([
      "one",
      "three",
      "two",
    ])
  })

  test("a long queue on one line holds up no other", async () => {
    await make(({ service, script }) => {
      const from = service("collect")
      from.where({ field: "facts.to", op: "is", value: "facts" }).to(script("facts"))
      from.where({ field: "facts.to", op: "is", value: "keep" }).to(script("keep"))
    })
    const id = await collect()
    for (let n = 0; n < 130; n++)
      await pipelines.emit(id, { text: "x", facts: { to: "facts" } }, `x${n}`)
    await pipelines.emit(id, { text: "last", facts: { to: "keep" } }, "last")
    await pipelines.tick()
    expect(starts.some((one) => (one.input as { text: string }).text === "last")).toBe(true)
    expect(starts).toHaveLength(5)
  }, 60_000)

  test("one of a gathered burst cancelled, the others go on", async () => {
    const job = await make(
      ({ service, script }) =>
        void service("collect")
          .gather({ by: "facts.chat", quiet: "1s", most: "5s" })
          .to(script("facts")),
    )
    const id = await collect()
    await pipelines.emit(id, { text: "one", facts: { chat: "a" } }, "1")
    await pipelines.emit(id, { text: "two", facts: { chat: "a" } }, "2")
    now += 1500
    await pipelines.tick()
    const [second, first] = await jobs.runs({ job: job.id })
    await pipelines.cancel(first!.id, "cancelled")
    expect((await jobs.run(starts[0]!.id))!.ended_at).toBe(null)
    await end(starts[0]!.id, null)
    await pipelines.tick()
    expect((await jobs.run(second!.id))!.status).toBe("succeeded")
  })

  test("off, it takes no events; found again after a month, an item is still not new", async () => {
    const job = await make(
      ({ event, script, duet }) =>
        void event("ask_changed", {}, script("facts")).to(duet("Claude")),
    )
    const happen = (seq: number) =>
      pipelines.happened({ seq, event: "ask_changed", fields: { kind: "raised" }, at: now })
    await jobs.update(job.id, { enabled: false })
    await pipelines.turned(job.id, false)
    await happen(1)
    await jobs.update(job.id, { enabled: true })
    await pipelines.turned(job.id, true)
    await pipelines.tick()
    expect(starts).toHaveLength(0)
    for (let day_ = 0; day_ < 40; day_ += 2) {
      await happen(10 + day_)
      await pipelines.tick()
      await end(starts.at(-1)!.id, [{ id: "same", text: "again" }])
      await pipelines.tick()
      await push.prune()
      now += 2 * day
    }
    expect(await jobs.runs({ job: job.id })).toHaveLength(1)
  })

  test("a script its own trigger started comes in once; one another job called does not", async () => {
    const job = await make(
      ({ started, script, duet }) => void started(script("facts")).to(duet("Claude")),
    )
    const facts = await jobs.must("facts")
    let seq = 0
    const ran = async (id: string, trigger_kind: string, output: unknown, forked_from?: string) => {
      await jobs.beginRun({
        id,
        job: facts,
        revision: 1,
        trigger_kind,
        input: null,
        ...(forked_from ? { forked_from } : {}),
      })
      await end(id, output)
      const event = {
        seq: ++seq,
        event: "run_ended",
        at: now,
        fields: { job_id: facts.id, status: "succeeded", run: id },
      }
      // Told twice, as after a crash.
      await pipelines.happened(event)
      await pipelines.happened(event)
    }
    await ran("run_a", "webhook", "by webhook")
    await ran("run_b", "job", "for another job")
    await ran("run_c", "retry", "again", "run_a")
    await ran("run_d", "retry", "not this", "run_b")
    await ran("run_e", "manual", null)
    await jobs.update(job.id, { enabled: false })
    await pipelines.turned(job.id, false)
    await ran("run_f", "schedule", "while off")
    now += 11_000
    await pipelines.tick()
    await delivery.tick()
    // Off, all of it waits.
    expect(sent).toEqual([])
    await jobs.update(job.id, { enabled: true })
    await pipelines.turned(job.id, true)
    now += 11_000
    await delivery.tick()
    for (const one of ["by webhook", "again", "while off"]) expect(sent.join()).toContain(one)
    expect(sent.join()).not.toMatch(/another job|not this/)
    expect(await jobs.runs({ job: job.id })).toHaveLength(3)
  })

  test("a bot's job can be in a pipeline only as its bot starts it", async () => {
    const bot = { bot: "ops", name: "check", message: "Look", time_zone: "UTC" }
    await jobs.create({
      name: "ops.check",
      spec: { code: "x", bot },
      owner_kind: "bot",
      owner: "ops",
    })
    await make(({ started, script }) => void started(script("ops.check")))
    await expect(
      make(({ every, script }) => void every("1h", script("ops.check"))),
    ).rejects.toThrow("a bot's job")
  })

  test("turned on again, its clocks count from then: what they missed while off is not run", async () => {
    const job = await make(({ every, script }) => void every("1h", script("keep")))
    await jobs.update(job.id, { enabled: false })
    await pipelines.turned(job.id, false)
    now += 5 * 3600_000
    await pipelines.tick()
    await pipelines.rewind(job.id)
    await jobs.update(job.id, { enabled: true })
    await pipelines.tick()
    await pipelines.turned(job.id, true)
    await pipelines.tick()
    await delivery.tick()
    expect(starts).toHaveLength(0)
    now += 3600_000
    await pipelines.tick()
    await delivery.tick()
    expect(starts).toHaveLength(1)
  })

  test("a script after a decision is told what was decided", async () => {
    await make(
      ({ service, script }) =>
        void service("collect")
          .decide({
            rules: [
              { name: "vip", item: [{ field: "facts.vip", op: "exists" }], outcome: "deliver" },
            ],
            otherwise: "log",
          })
          .to(script("keep")),
    )
    const id = await collect()
    await pipelines.emit(id, { text: "one", facts: { vip: true } }, "1")
    await pipelines.emit(id, { text: "two" }, "2")
    await delivery.tick()
    await pipelines.tick()
    // The two start side by side, in either order.
    const told = starts.map((one) => (one.input as { decided: { outcome: string } }).decided)
    expect(told.toSorted((a, b) => a.outcome.localeCompare(b.outcome))).toEqual([
      { outcome: "deliver", rule: "vip" },
      { outcome: "log", rule: null },
    ] as never)
  })

  test("a service no pipeline takes from is told so, so it keeps its place", async () => {
    await expect(pipelines.emit(await collect(), "one", "x")).rejects.toThrow(
      "no pipeline has this service",
    )
  })
})

test("a bot has none of the pipeline tools", () => {
  for (const tool of ["get_pipeline", "hold_pipeline", "release_pipeline", "watch_pipeline"])
    expect(botAccess[tool]).toBe("admin")
})
