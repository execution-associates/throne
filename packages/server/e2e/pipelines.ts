import assert from "node:assert/strict"
import { readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { claudeStandIn } from "./push.ts"
import type { System } from "./system.ts"

interface Line {
  id: string
  from: string
  to: string
  held: boolean
  waiting: number
  running: number
  failed: number
  day: number
}
interface Shown {
  pipeline: { revision: number; on: boolean; watch: boolean; held_at: number | null }
  parts: Array<{
    id: string
    kind: string
    state?: string
    reaches?: Array<{ name: string }>
    next_fire?: number
    last_fired?: number
  }>
  lines: Line[]
}
interface Run {
  id: string
  status: string
  ended_at: number | null
}

/** Hands on each line of a file as it is added, and keeps its place in it only after. */
const collector = (
  file: string,
) => `import { existsSync, readFileSync, writeFileSync } from "node:fs"
export default { fetch: () => new Response("well"), async run({ emit }) {
  const at = process.env.STATE_DIR + "/at"
  for (;;) {
    const lines = existsSync(${JSON.stringify(file)}) ? readFileSync(${JSON.stringify(file)}, "utf8").split("\\n").filter(Boolean) : []
    for (let n = existsSync(at) ? Number(readFileSync(at, "utf8")) : 0; n < lines.length; n++) {
      await emit(JSON.parse(lines[n]))
      writeFileSync(at, String(n + 1))
    }
    await Bun.sleep(50)
  }
} }
`
const secretWord = "marmalade-9241-token"
const privateNote = "NOTES: the person's cousin Odile is ill"

const wiring = (extra = "") => `import { pipeline } from "throne/jobs"
export default pipeline(({ service, script, merge, every, webhook, started, duet }) => {
  const messages = merge(service("collect"), every("10s", script("poll")), webhook("Letters"))
  messages.expect({ within: "10s" }).to(script("keep"))
  const judged = messages
    .gather({ by: "facts.chat", quiet: "2s", most: "20s" })
    .to(script("facts"))
    .decide({
      rules: [{ name: "matters", item: [{ field: "facts.vip", op: "is", value: "true" }], outcome: "deliver" }],
      otherwise: "log",
      context: ${JSON.stringify(privateNote)},
    })
  judged.on("deliver").to(duet("ticket-500"))
${extra}})
`

async function harbor(s: System) {
  const claude = await claudeStandIn(s)
  await s.restart()
  const feed = join(s.home, "feed.jsonl")
  const poll = join(s.home, "poll.json")
  const kept = join(s.home, "kept")
  await writeFile(feed, "")
  await writeFile(poll, "[]")
  await writeFile(kept, "")
  const add = async (...items: object[]) =>
    writeFile(feed, items.map((one) => `${JSON.stringify(one)}\n`).join(""), { flag: "a" })
  const heard = () =>
    claude.got.filter((one) => one.session === "session_duet").map((one) => one.text)
  const times = (word: string) => heard().join("\n").split(word).length - 1
  const shown = () => s.tool<Shown>("get_pipeline", { pipeline: "harbor" })
  const line = async (from: string, to: string) =>
    (await shown()).lines.find((one) => one.from === from && one.to === to)!

  await s.tool("set_secret", { name: "HARBOR_KEY", value: secretWord })
  await s.tool("create_push", { name: "Letters", from: { job: true } })
  await s.tool("create_job", {
    name: "collect",
    code: collector(feed),
    service: { port: "auto" },
    settings: { secrets: ["HARBOR_KEY"] },
  })
  const script = (name: string, code: string, settings?: object) =>
    s.tool("create_job", {
      name,
      code: `import { job } from "throne/jobs"\nimport { readFileSync, appendFileSync, existsSync } from "node:fs"\nimport { Database } from "bun:sqlite"\nexport default job({ async run({ input, step, call, start }) {\n${code}\n} })\n`,
      ...(settings === undefined ? {} : { settings }),
    })
  await script("poll", `return JSON.parse(readFileSync(${JSON.stringify(poll)}, "utf8"))`)
  await script(
    "keep",
    `new Database(${JSON.stringify(join(s.home, "kept.db"))}).run("select 1")
     if (existsSync(${JSON.stringify(join(s.home, "wedge"))})) await Bun.sleep(600_000)
     await step("keep", () => appendFileSync(${JSON.stringify(kept)}, input.text + "\\n"))`,
  )
  await script(
    "facts",
    `return { text: input.map((one) => one.text).join(" / "), from: input[0].from, facts: { vip: String(input.some((one) => one.text.includes("urgent"))) } }`,
  )

  return { claude, feed, poll, kept, add, heard, times, shown, line, script }
}
type Harbor = Awaited<ReturnType<typeof harbor>>
/** What the map said when something failed, which is where it stopped. */
const seen = (one: Harbor, work: () => Promise<void>) =>
  work().catch(async (error: unknown) => {
    const { lines } = await one.shown()
    console.error(lines.map((line) => JSON.stringify(line)).join("\n"), one.heard())
    throw error
  })

/**
 * Scripts and services wired in one file: what comes in follows that wiring
 * and no other, the page draws it, and nothing is lost or sent twice while it
 * is held, changed, crashed, or stuck.
 */
export async function run(s: System) {
  const one = await harbor(s)
  await seen(one, async () => {
    const { claude, poll, kept, add, heard, times, shown, line, script } = one
    // What it names has to be there, and it cannot lead back to itself.
    const refuses = async (code: string, why: RegExp) => {
      await assert.rejects(s.tool("create_job", { name: "harbor", code, pipeline: true }), why)
      assert.ok(
        !(await s.tool<{ jobs: Array<{ name: string }> }>("list_jobs", {})).jobs.some(
          (one) => one.name === "harbor",
        ),
        "what did not wire is not there",
      )
    }
    await refuses(wiring().replace('"facts")', '"fcats")'), /no script named fcats/)
    await refuses(
      `import { pipeline } from "throne/jobs"
     export default pipeline(({ script, input }) => { const a = script("keep"); input.to(a).to(script("facts")).to(a) })`,
      /leads back to itself/,
    )
    await s.tool("create_job", { name: "harbor", code: wiring(), pipeline: true })

    // One chat's burst goes together; what does not matter is only decided.
    await add(
      { id: "a1", text: "heron one", from: "Ada", facts: { chat: "ada" } },
      { id: "a2", text: "heron two urgent", from: "Ada", facts: { chat: "ada" } },
      { id: "b1", text: "osprey", from: "Bo", facts: { chat: "bo" } },
    )
    await s.until(
      async () => times("heron one / heron two urgent") === 1,
      "the burst in Duet",
      45_000,
    )
    assert.ok(!heard().join().includes("osprey"))
    // A schedule's finds come in too, each id once however often it is found.
    await writeFile(poll, JSON.stringify([{ id: "p1", text: "plover urgent" }]))
    await s.until(async () => times("plover urgent") === 1, "what the schedule found", 45_000)
    await s.until(
      async () => (await readFile(kept, "utf8")).split("\n").filter(Boolean).length === 4,
      "each message kept",
    )
    assert.equal(
      await s.until(
        async () => (await line("merge:merge", "script:keep")).day === 4,
        "the line's count",
      ),
      true,
    )

    // One item's way through, as its run has it.
    const { runs } = await s.tool<{ runs: Run[] }>("list_runs", { job: "harbor" })
    const paths = await Promise.all(
      runs.map((one) =>
        s.tool<{ input: { id?: string }; path: Array<{ line: string; outcome?: string }> }>(
          "get_run",
          {
            run: one.id,
          },
        ),
      ),
    )
    const duetLine = (await shown()).lines.find((one) => one.to === "duet:ticket-500")!.id
    assert.ok(paths.find((one) => one.input.id === "a1")!.path.some((one) => one.line === duetLine))
    assert.ok(
      !paths.find((one) => one.input.id === "b1")!.path.some((one) => one.line === duetLine),
    )
    await s.until(
      async () =>
        (await shown()).parts
          .find((one) => one.id === "script:keep")
          ?.reaches?.some((one) => one.name.endsWith("/kept.db")),
      "the database keep opens, on its part",
    )

    // The page draws just what it is wired of, what starts a script said on the script.
    const { page } = s
    const drawing = async () => {
      await page.goto(`${s.base}/jobs/harbor`)
      await page.waitForSelector("pipeline-map[data-ready]")
      return page.$$eval("[data-part]", (all) =>
        all.map((one) => (one as HTMLElement).dataset.part!).toSorted(),
      )
    }
    assert.deepEqual(
      await drawing(),
      (await shown()).parts
        .map((one) => one.id)
        .filter((id) => !id.startsWith("schedule:"))
        .toSorted(),
    )
    await page.click('[data-part="script:keep"]')
    await page.waitForFunction(() =>
      document.querySelector(".pipeline-part")?.textContent?.includes("database kept.db"),
    )
    // And an item's run, its way through.
    await page.goto(`${s.base}/runs/${runs.at(-1)!.id}`)
    await page.waitForSelector("pipeline-map[data-ready]")
    await page.waitForFunction(() => document.querySelectorAll(".pipeline-path li").length >= 4)

    // The wiring changed: items and the drawing change with it, and back.
    await script("shout", `return { text: input.text.toUpperCase(), facts: { vip: "true" } }`)
    await s.tool("update_job", {
      job: "harbor",
      code: wiring(`  messages.to(script("shout")).to(duet("ticket-500"))\n`),
    })
    assert.ok((await shown()).parts.some((one) => one.id === "script:shout"))
    assert.ok((await drawing()).includes("script:shout"), "the page draws the new part")
    await add({ id: "d1", text: "fulmar" })
    await s.until(async () => times("FULMAR") === 1, "the new way", 45_000)
    await s.tool("restore_job_revision", { job: "harbor", revision: 1 })
    assert.ok(!(await shown()).parts.some((one) => one.id === "script:shout"))
    assert.ok(!(await drawing()).includes("script:shout"), "and no more once it is gone")
    await add({ id: "d2", text: "gannet urgent" })
    await s.until(async () => times("gannet urgent") === 1, "the old way", 45_000)
    assert.equal(times("GANNET"), 0)

    // A script others start at its own address keeps it, and what it answers comes in.
    await script("alarm", `return { id: "alarm " + input.n, text: "buzzard " + input.n }`)
    const { webhook } = await s.tool<{ webhook: { path: string; key: string } }>("add_trigger", {
      job: "alarm",
      kind: "webhook",
    })
    await s.tool("update_job", {
      job: "harbor",
      code: wiring(`  started(script("alarm")).to(duet("ticket-500"))\n`),
    })
    for (const n of [1, 1, 2]) {
      const answer = await fetch(`${s.base}${webhook.path}`, {
        method: "POST",
        headers: { authorization: `Bearer ${webhook.key}`, "content-type": "application/json" },
        body: JSON.stringify({ n }),
      })
      assert.equal(answer.status, 202)
    }
    await s.until(async () => times("buzzard 2") === 1, "what the alarm answered", 45_000)
    assert.equal(times("buzzard 1"), 1)
    await s.tool("update_job", { job: "harbor", code: wiring() })

    // Many places items come from are listed, each by what the pipeline calls it, and each pressed for itself.
    await script("tide", "return null")
    await script("gull", "return null")
    await s.tool("update_job", {
      job: "harbor",
      code: wiring(`  judged.on("digest").digest(["06:00"]).to(duet("ticket-500"))\n`)
        .replace('service("collect")', 'service("collect", { title: "Harbor log" })')
        .replace("merge(", 'merge(script("tide"), script("gull"), ')
        .replace('script("tide")', 'started(script("tide"))')
        .replace('script("gull")', 'started(script("gull"))'),
    })
    await page.goto(`${s.base}/jobs/harbor`)
    await page.waitForSelector("pipeline-map[data-ready]")
    assert.deepEqual(
      (
        await page.$$eval(".pipe-row", (all) => all.map((one) => (one as HTMLElement).title))
      ).toSorted(),
      ["Harbor log", "gull", "poll", "tide"],
    )
    assert.ok(
      (await page.$$eval(".pipe-label", (all) => all.map((one) => one.textContent))).includes(
        "deliver, digest",
      ),
    )
    await page.click('[data-part="service:collect"]')
    await page.waitForFunction(() =>
      document.querySelector(".pipeline-part")?.textContent?.includes("Service collect"),
    )
    await s.tool("update_job", { job: "harbor", code: wiring() })

    // A webhook there before feeds it too, and stays while it does.
    await s.tool("test_push", { id: "Letters", body: "avocet urgent" })
    await s.until(async () => times("avocet urgent") === 1, "the webhook's", 45_000)
    await assert.rejects(s.tool("delete_push_source", { id: "Letters" }), /a pipeline starts from/)
    await assert.rejects(s.tool("delete_job", { job: "facts" }), /harbor has it as a part/)

    // Watch only: all of it runs, and nothing is sent, then or later.
    const decided = (await line("decide:decide", "duet:ticket-500")).day
    await s.tool("watch_pipeline", { pipeline: "harbor", on: true })
    await add({ id: "e1", text: "lapwing urgent" })
    await s.until(
      async () => {
        const one = await line("decide:decide", "duet:ticket-500")
        return one.day === decided + 1 && one.waiting === 0
      },
      "the watched item decided",
      45_000,
    )
    await s.tool("watch_pipeline", { pipeline: "harbor", on: false })
    await add({ id: "e2", text: "whimbrel urgent" })
    await s.until(async () => times("whimbrel urgent") === 1, "what came after it", 45_000)
    assert.ok(!heard().join().includes("lapwing"))

    // Duet has it, though its answer went astray: it is looked for there, and not sent again.
    claude.lost = 1
    await add({ id: "h1", text: "redshank urgent" })
    const toDuet = (await line("decide:decide", "duet:ticket-500")).id
    const { deliveries } = await s.until(
      async () => {
        const got = await s.tool<{
          deliveries: Array<{ state: string; received?: boolean; error?: string }>
        }>("list_push_deliveries", { id: toDuet, received: true })
        return claude.lost === 0 && got.deliveries[0]!.state === "delivered" ? got : undefined
      },
      "what Duet had already to be known delivered",
      60_000,
    )
    assert.equal(times("redshank"), 1)
    const sentOnes = deliveries.filter((one) => one.state === "delivered")
    assert.ok(sentOnes.length > 3 && sentOnes.every((one) => one.received === true))

    // The map has names and counts: no words of an item, no secret, nothing the model is told.
    const map = JSON.stringify(await shown())
    for (const word of [secretWord, "Odile", "heron", "Ada", "gannet"])
      assert.ok(!map.includes(word), `${word} is not on the map`)
    await claude.stop()
  })
}

/** Held, crashed, stuck, stopped: each item is still there after, and goes once.  */
export async function controls(s: System) {
  const one = await harbor(s)
  await seen(one, async () => {
    const { claude, kept, add, heard, times, shown, line } = one
    await s.tool("create_job", { name: "harbor", code: wiring(), pipeline: true })
    // Held from its page, through a crash: collecting goes on, nothing leaves, and all of it goes once after.
    await s.page.goto(`${s.base}/jobs/harbor`)
    await s.page.waitForSelector(".pipeline-hold")
    await s.page.click(".pipeline-hold")
    await s.page.waitForFunction(() => document.body.textContent!.includes("Held, 0 waiting"))
    await add({ id: "c1", text: "curlew urgent" }, { id: "c2", text: "dunlin urgent" })
    await s.until(
      async () => (await line("service:collect", "merge:merge")).waiting === 2,
      "two held",
    )
    await s.restart("crash")
    await add({ id: "c3", text: "egret urgent" }, { id: "c1", text: "curlew urgent" })
    await s.until(
      async () => (await line("service:collect", "merge:merge")).waiting === 3,
      "three held after the crash",
      45_000,
    )
    assert.ok(!heard().join().includes("curlew"))
    // A save that would leave them behind is refused, whole.
    const before = await shown()
    await assert.rejects(
      s.tool("update_job", {
        job: "harbor",
        code: wiring().replace('service("collect"), ', ""),
      }),
      /3 items are still on a line from collect/,
    )
    assert.deepEqual((await shown()).pipeline, before.pipeline)
    await s.page.reload()
    await s.page.waitForFunction(() => document.body.textContent!.includes("Held, 3 waiting"))
    await s.page.click(".pipeline-hold")
    await s.until(
      async () => ["curlew", "dunlin", "egret"].every((one) => times(`${one} urgent`) >= 1),
      "what was held",
      75_000,
    )
    assert.deepEqual(
      ["curlew", "dunlin", "egret"].map((one) => times(`${one} urgent`)),
      [1, 1, 1],
    )

    // Healthy and passing nothing on: an alert, taken back once it goes on.
    await writeFile(join(s.home, "wedge"), "")
    await add({ id: "f1", text: "merlin urgent" })
    const alerts = async () =>
      (await s.api<{ asks: Array<{ question: string; state: string }> }>("agent-asks")).asks.filter(
        (one) => one.question.includes("stuck at or before keep in harbor"),
      )
    await s.until(async () => (await alerts()).length === 1, "the stuck alert", 75_000)
    assert.equal(
      (await shown()).parts.find((one) => one.id === "service:collect")!.state,
      "healthy",
    )
    await Bun.$`rm ${join(s.home, "wedge")}`
    for (const one of (await s.tool<{ runs: Run[] }>("list_runs", { job: "keep" })).runs)
      if (one.ended_at === null) {
        await s.tool("cancel_run", { run: one.id })
        await s.until(
          async () => (await line("merge:merge", "script:keep")).failed > 0,
          "the wedged one failed",
        )
        await s.tool("retry_run", { run: one.id })
      }
    await s.until(
      async () => (await readFile(kept, "utf8")).includes("merlin"),
      "it kept after all",
    )
    await s.until(async () => (await alerts()).length === 0, "the alert taken back", 75_000)

    // Stopped and started: what was off already stays off.
    await s.tool("create_job", {
      name: "spare",
      code: collector(join(s.home, "none")),
      service: {},
      enabled: false,
    })
    await s.tool("update_job", {
      job: "harbor",
      code: wiring(`  service("spare").to(script("keep"))\n`),
    })
    const on = async (name: string) =>
      (await s.tool<{ job: { enabled: boolean } }>("get_job", { job: name })).job.enabled
    await s.tool("update_job", { job: "harbor", enabled: false })
    assert.deepEqual([await on("collect"), await on("spare")], [false, false])
    await add({ id: "g1", text: "pochard urgent" })
    const clock = async () => {
      const { next_fire, last_fired } = (await shown()).parts.find((one) =>
        one.id.startsWith("schedule:"),
      )!
      return { next: next_fire!, last: last_fired! }
    }
    await s.until(async () => (await clock()).next < Date.now(), "a time it misses", 20_000)
    const missed = await clock()
    await s.tool("update_job", { job: "harbor", enabled: true })
    assert.deepEqual([await on("collect"), await on("spare")], [true, false])
    // What it missed is not made up for: its next time is from now.
    await Bun.sleep(2500)
    assert.equal((await clock()).last, missed.last)
    await s.until(async () => times("pochard urgent") === 1, "what came while it was off", 45_000)

    await claude.stop()
  })
}

/** A script calls a script, and a pipeline, with throne restarted in the middle; a service calls too. */
export async function calls(s: System) {
  const gate = join(s.home, "gate")
  const code = (body: string) =>
    `import { job } from "throne/jobs"\nimport { existsSync, writeFileSync } from "node:fs"\nexport default job({ async run({ input, call, start }) {\n${body}\n} })\n`
  await s.tool("create_job", { name: "double", code: code("return input * 2") })
  await s.tool("create_job", {
    name: "slow",
    code: code(
      `while (!existsSync(${JSON.stringify(gate)})) await Bun.sleep(50)\nreturn input + 1`,
    ),
  })
  await s.tool("create_job", {
    name: "sums",
    pipeline: true,
    code: `import { pipeline } from "throne/jobs"
export default pipeline(({ script, input, output }) => { input.to(script("double")).to(script("slow")).to(output) })`,
  })
  await s.tool("create_job", {
    name: "asker",
    code: code(
      `const a = await call("double", 5)\nconst b = await call("sums", a)\nawait start("double", 1)\ntry { await call("asker-fails") } catch (error) { return [a, b, String(error)] }`,
    ),
  })
  await s.tool("create_job", { name: "asker-fails", code: code(`throw new Error("no such tern")`) })
  const { run } = await s.tool<{ run: Run }>("run_job", { job: "asker" })
  await s.until(
    async () =>
      (await s.tool<{ runs: Run[] }>("list_runs", { job: "slow" })).runs.some(
        (one) => one.status === "running",
      ),
    "the pipeline's second script to be at work",
  )
  await s.restart()
  await writeFile(gate, "")
  const ended = await s
    .until(
      async () => {
        const got = await s.tool<{ run: Run; output: unknown[] }>("get_run", { run: run.id })
        return got.run.ended_at === null ? undefined : got
      },
      "the asker's answer after a restart",
      45_000,
    )
    .catch(async (error: unknown) => {
      for (const job of ["asker", "sums", "double", "slow"])
        console.error(
          job,
          JSON.stringify((await s.tool<{ runs: Run[] }>("list_runs", { job })).runs),
        )
      throw error
    })
  assert.equal(ended.run.status, "succeeded")
  assert.deepEqual(ended.output.slice(0, 2), [10, 21])
  assert.match(String(ended.output[2]), /asker-fails failed: .*no such tern/)

  const told = join(s.home, "told")
  await s.tool("create_job", {
    name: "server",
    service: { port: "auto" },
    code: `import { writeFileSync } from "node:fs"
export default { fetch: () => new Response("well"), async run({ call }) {
  writeFileSync(${JSON.stringify(told)}, String(await call("sums", 7)))
  await new Promise(() => {})
} }`,
  })
  assert.equal(
    await s.until(async () => readFile(told, "utf8").catch(() => undefined), "a service's call"),
    "15",
  )
  await s.tool("update_job", { job: "server", enabled: false })
}
