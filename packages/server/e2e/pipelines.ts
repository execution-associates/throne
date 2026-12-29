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

/** What each part takes and gives: one file, which every one of them has. */
const parts = `import { Schema } from "effect"
import { Script, Service } from "throne"
const { Finite, NullOr, optionalKey, String: Text, Struct } = Schema
export const Message = Struct({
  id: optionalKey(Text), text: Text, from: optionalKey(Text),
  facts: optionalKey(Struct({ chat: optionalKey(Text) })),
})
const Judged = Struct({ text: Text, from: optionalKey(Text), facts: Struct({ vip: Text }) })
export const collect = Service.define("collect", { emits: Message })
export const spare = Service.define("spare", { emits: Message })
export const poll = Script.define("poll", { output: Schema.Array(Message) })
export const keep = Script.define("keep", { input: Message, output: Schema.Null })
export const facts = Script.define("facts", { input: Schema.Array(Message), output: Judged })
export const shout = Script.define("shout", { input: Message, output: Judged })
export const alarm = Script.define("alarm", { input: Struct({ n: Finite }), output: Message })
export const tide = Script.define("tide", { output: NullOr(Message) })
export const gull = Script.define("gull", { output: NullOr(Message) })
`

/** Hands on each line of a file as it is added, and keeps its place in it only after. */
const collector = (name: "collect" | "spare", file: string) => ({
  "parts.ts": parts,
  "main.ts": `import { Effect, Schema } from "effect"
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { ${name} as own, Message } from "./parts.ts"
const read = Schema.decodeUnknownSync(Schema.fromJsonString(Message))
export default own.handler(
  (emit) => Effect.gen(function* () {
    const at = process.env.STATE_DIR + "/at"
    for (;;) {
      const lines = existsSync(${JSON.stringify(file)}) ? readFileSync(${JSON.stringify(file)}, "utf8").split("\\n").filter(Boolean) : []
      for (let n = existsSync(at) ? Number(readFileSync(at, "utf8")) : 0; n < lines.length; n++) {
        yield* emit(read(lines[n]))
        writeFileSync(at, String(n + 1))
      }
      yield* Effect.sleep(50)
    }
  }),
  { fetch: () => new Response("well") },
)
`,
})
const secretWord = "marmalade-9241-token"
const privateNote = "NOTES: the person's cousin Odile is ill"

/** The pipeline: `from` more places items come from, `more` more lines. */
const wiring = ({
  collect = "Pipeline.from(collect), ",
  from = "",
  more = "",
}: { collect?: string; from?: string; more?: string } = {}) => ({
  "parts.ts": parts,
  "main.ts": `import { Pipeline } from "throne"
import { alarm, collect, facts, gull, keep, Message, poll, shout, spare, tide } from "./parts.ts"
const duet = Pipeline.duet("ticket-500")
const messages = Pipeline.merge("merge", [
  ${from}${collect}Pipeline.every("10 seconds", poll), Pipeline.webhook("Letters", Message),
])
const judged = messages
  .gather({ by: "facts.chat", quiet: "2 seconds", most: "20 seconds" })
  .to(facts)
  .decide("decide", {
    rules: [{ name: "matters", item: [{ field: "facts.vip", op: "is", value: "true" }], outcome: "deliver" }],
    otherwise: "log",
    context: ${JSON.stringify(privateNote)},
  })
export default Pipeline.make("harbor", [
  messages.expect({ within: "10 seconds" }).to(keep),
  judged.on("deliver").to(duet),
  ${more}
])
`,
})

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
    files: collector("collect", feed),
    service: { port: "auto" },
    settings: { secrets: ["HARBOR_KEY"] },
  })
  /** A part's own script: `does` is its generator's, given `input`. */
  const script = (name: string, does: string) =>
    s.tool("create_job", {
      name,
      files: {
        "parts.ts": parts,
        "main.ts": `import { Effect } from "effect"
import { readFileSync, appendFileSync, existsSync } from "node:fs"
import { Database } from "bun:sqlite"
import { Step } from "throne"
import { ${name} as own } from "./parts.ts"
export default own.handler(Effect.fn(function* (input) {
${does}
}))
`,
      },
    })
  await script("poll", `return JSON.parse(readFileSync(${JSON.stringify(poll)}, "utf8"))`)
  await script(
    "keep",
    `new Database(${JSON.stringify(join(s.home, "kept.db"))}).run("select 1")
     if (existsSync(${JSON.stringify(join(s.home, "wedge"))})) yield* Effect.sleep("10 minutes")
     yield* Step.run("keep", Effect.sync(() => appendFileSync(${JSON.stringify(kept)}, input.text + "\\n")))
     return null`,
  )
  await script(
    "facts",
    `return { text: input.map((one) => one.text).join(" / "), from: input[0]?.from, facts: { vip: String(input.some((one) => one.text.includes("urgent"))) } }`,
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
    const refuses = async (files: Record<string, string>, why: RegExp) => {
      await assert.rejects(s.tool("create_job", { name: "harbor", files, pipeline: true }), why)
      assert.ok(
        !(await s.tool<{ jobs: Array<{ name: string }> }>("list_jobs", {})).jobs.some(
          (one) => one.name === "harbor",
        ),
        "what did not wire is not there",
      )
    }
    const named = (was: string, is: string) => {
      assert.ok(parts.includes(was))
      return { ...wiring(), "parts.ts": parts.replace(was, is) }
    }
    await refuses(named('"facts", {', '"fcats", {'), /no script named fcats/)
    // Nor can it have a part otherwise than the part itself is.
    await refuses(
      named('"facts", { input: Schema.Array(Message)', '"facts", { input: Schema.Any'),
      /facts input is another here/,
    )
    await refuses(
      {
        "main.ts": `import { Schema } from "effect"
import { Pipeline, Script } from "throne"
const any = (name: string) => Script.define(name, {})
export default Pipeline.define("harbor", { input: Schema.Json, output: Schema.Json }).wire(({ input }) => [
  input.to(any("keep")).to(any("facts")).to(any("keep")),
])`,
      },
      /leads back to itself/,
    )
    await s.tool("create_job", { name: "harbor", files: wiring(), pipeline: true })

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
      files: wiring({ more: "messages.to(shout).to(duet)," }),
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
      files: wiring({ more: "Pipeline.started(alarm).to(duet)," }),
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
    await s.tool("update_job", { job: "harbor", files: wiring() })

    // Many places items come from are listed, each by what the pipeline calls it, and each pressed for itself.
    await script("tide", "return null")
    await script("gull", "return null")
    await s.tool("add_trigger", { job: "tide", kind: "schedule", config: { every_seconds: 3600 } })
    await s.tool("update_job", {
      job: "harbor",
      files: wiring({
        from: "Pipeline.started(tide), Pipeline.started(gull), ",
        collect: 'Pipeline.from(collect, { title: "Harbor log" }), ',
        more: 'judged.on("digest").digest(["06:00"]).to(duet),',
      }),
    })
    await page.goto(`${s.base}/jobs/harbor`)
    await page.waitForSelector("pipeline-map[data-ready]")
    assert.deepEqual(
      (
        await page.$$eval(".pipe-row", (all) => all.map((one) => (one as HTMLElement).title))
      ).toSorted(),
      ["Harbor log", "gull", "poll", "tide"],
    )
    // A script says what starts it; a service has its dot.
    assert.deepEqual(
      (
        await page.$$eval(".pipe-row", (all) =>
          all.map((one) => {
            const mark = one.querySelector<HTMLElement>("[data-starts]")
            return [(one as HTMLElement).title, mark?.dataset.starts ?? "dot", mark?.title ?? ""]
          }),
        )
      ).toSorted(),
      [
        ["Harbor log", "dot", ""],
        ["gull", "trigger", "By hand"],
        ["poll", "clock", "Every 10 seconds"],
        ["tide", "clock", "Every hour"],
      ],
    )
    // The map draws its lines' words a render after its boxes.
    await page.waitForFunction(() =>
      [...document.querySelectorAll(".pipe-label")].some(
        (one) => one.textContent === "deliver, digest",
      ),
    )
    await page.click('[data-part="service:collect"]')
    await page.waitForFunction(() =>
      document.querySelector(".pipeline-part")?.textContent?.includes("Service collect"),
    )
    await s.tool("update_job", { job: "harbor", files: wiring() })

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
    const captures = join(import.meta.dir, "../../../.dev/e2e")
    await s.tool("create_job", { name: "harbor", files: wiring(), pipeline: true })
    // Held, through a crash: collecting goes on, nothing leaves, and all of it goes once after.
    await s.page.goto(`${s.base}/jobs/harbor`)
    await s.page.waitForSelector(".pipeline-panel")
    // The page offers no hold and no watch only: a tool begins them, and the page ends them.
    const gone = (hook: string) =>
      s.page.waitForFunction(
        (at) => document.querySelector(".pipeline-panel") && !document.querySelector(at),
        {},
        `.${hook}`,
      )
    await gone("pipeline-watch")
    await gone("pipeline-hold")
    // Each button says what pressing it does, under the pointer and on keyboard focus, and to a screen reader.
    const says = async (hook: string, label: string, words: RegExp, by: "pointer" | "keyboard") => {
      await s.page.waitForFunction(
        (at, text) => {
          const button = document.querySelector<HTMLButtonElement>(at)
          return button?.textContent === text && !button.disabled
        },
        {},
        `.${hook}`,
        label,
      )
      await s.page.mouse.move(0, 0)
      await s.page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
      await s.page.waitForFunction(() => !document.querySelector(".tip-popup[data-open]"))
      if (by === "pointer") await s.page.hover(`.${hook}`)
      else {
        // A key first, so the focus is a keyboard's.
        await s.page.keyboard.press("Shift")
        await s.page.focus(`.${hook}`)
      }
      const open = `.tip-anchor:has(.${hook}) .tip-popup[data-open]`
      await s.page.waitForSelector(open, { visible: true })
      const tip = await s.page.$eval(open, (el) => ({
        id: el.id,
        role: el.getAttribute("role"),
        text: el.textContent ?? "",
      }))
      assert.match(tip.text, words)
      assert.equal(tip.role, "tooltip")
      assert.equal(
        await s.page.$eval(`.${hook}`, (el) => el.getAttribute("aria-describedby")),
        tip.id,
      )
    }
    await s.tool("watch_pipeline", { pipeline: "harbor", on: true })
    await says("pipeline-watch", "Send for real", /from now on.*is not sent/, "pointer")
    await s.page.screenshot({ path: `${captures}/pipeline-watch-tip.png` })
    await says("pipeline-watch", "Send for real", /from now on.*is not sent/, "keyboard")
    await s.page.click(".pipeline-watch")
    await gone("pipeline-watch")
    assert.equal((await shown()).pipeline.watch, false)
    // One line held: only it has a Release beside it, in what is said of the part it goes to.
    const toKeep = await line("merge:merge", "script:keep")
    await s.page.click('[data-part="script:keep"]')
    await s.page.waitForSelector(".pipeline-part")
    await gone("pipeline-hold-line")
    await s.tool("hold_pipeline", { pipeline: "harbor", line: toKeep.id })
    await says("pipeline-hold", "Release", /once each, oldest first/, "pointer")
    await s.page.waitForSelector(".pipeline-hold-line")
    // Released by tool under the pointer, its tooltip does not come back with it.
    await s.tool("release_pipeline", { pipeline: "harbor", line: toKeep.id })
    await gone("pipeline-hold")
    await s.page.mouse.move(0, 0)
    await s.tool("hold_pipeline", { pipeline: "harbor", line: toKeep.id })
    await s.page.waitForSelector(".pipeline-hold")
    assert.equal(await s.page.$(".tip-popup[data-open]"), null)
    await s.page.click(".pipeline-hold-line")
    await gone("pipeline-hold-line")
    await gone("pipeline-hold")
    assert.equal((await line("merge:merge", "script:keep")).held, false)
    await s.tool("hold_pipeline", { pipeline: "harbor" })
    await says("pipeline-hold", "Release", /once each, oldest first/, "pointer")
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
        files: wiring({ collect: "" }),
      }),
      /3 items are still on a line from collect/,
    )
    assert.deepEqual((await shown()).pipeline, before.pipeline)
    await s.page.reload()
    await s.page.waitForFunction(() => document.body.textContent!.includes("Held, 3 waiting"))
    await s.page.click(".pipeline-hold")
    await gone("pipeline-hold")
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
      files: collector("spare", join(s.home, "none")),
      service: {},
      enabled: false,
    })
    await s.tool("update_job", {
      job: "harbor",
      files: wiring({ more: "Pipeline.from(spare).to(keep)," }),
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

/** What the calls below share; `between` is what double answers and slow takes. */
const sums = (between: "Finite" | "String") => `import { Schema } from "effect"
import { Pipeline, Script } from "throne"
const { Finite, ${between}: Between } = Schema
export const double = Script.define("double", { input: Finite, output: Between })
export const slow = Script.define("slow", { input: Between, output: Finite })
export const sums = Pipeline.define("sums", { input: Finite, output: Finite })
export const fails = Script.define("asker-fails", {})
`

/**
 * A script calls a script, and a pipeline, with throne restarted, then killed,
 * in the middle: what it did before is answered it as it was. A service calls
 * too. What one takes or gives changes only together with all that have it.
 */
export async function calls(s: System) {
  const gate = join(s.home, "gate")
  const last = join(s.home, "last-gate")
  const did = join(s.home, "did")
  await writeFile(did, "")
  const files = (main: string, between: "Finite" | "String" = "Finite") => ({
    "parts.ts": sums(between),
    "main.ts": `import { Effect, Schema } from "effect"
import { appendFileSync, existsSync } from "node:fs"
import { Script, Service, Step } from "throne"
import { double, fails, slow, sums } from "./parts.ts"
const open = (gate: string) => Effect.gen(function* () { while (!existsSync(gate)) yield* Effect.sleep(50) })
${main}
`,
  })
  const slowly = (answer: string) => `export default slow.handler(Effect.fn(function* (input) {
  yield* open(${JSON.stringify(gate)})
  return ${answer}
}))`
  const wired = `export default sums.wire(({ input, answer }) => [input.to(double).to(slow).to(answer)])`
  const twice = "export default double.handler((n) => Effect.succeed(n * 2))"
  await s.tool("create_job", { name: "double", files: files(twice) })
  await s.tool("create_job", { name: "slow", files: files(slowly("input + 1")) })
  await s.tool("create_job", { name: "sums", pipeline: true, files: files(wired) })
  await s.tool("create_job", {
    name: "asker-fails",
    files: files(`export default fails.handler(() => Effect.die(new Error("no such tern")))`),
  })
  await s.tool("create_job", {
    name: "asker",
    files:
      files(`class Away extends Schema.TaggedError<Away>()("Away", { host: Schema.String, tries: Schema.Finite }) {}
const did = (word: string) => Effect.sync(() => { appendFileSync(${JSON.stringify(did)}, word + "\\n"); return word })
export default Script.make("asker", { run: Effect.fn(function* () {
  let tries = 0
  const how = yield* Step.run("reach", { error: Away, retries: 4, backoff: "10 millis", retryWhen: (e) => e.tries < 2 },
    Effect.suspend(() => { tries++; return Effect.andThen(did("try"), Effect.fail(new Away({ host: "crm", tries }))) }),
  ).pipe(Effect.catchTag("Away", (e) => Effect.succeed([e.host, e.tries, e instanceof Away])))
  // Side by side under the same names, the first written the last to end.
  const sides = yield* Effect.all([
    Effect.andThen(Step.run("side", Effect.delay(did("a1"), 300)), Step.run("after", did("a2"))),
    Effect.andThen(Step.run("side", did("b1")), Step.run("after", did("b2"))),
  ], { concurrency: 2 })
  const each = yield* Step.forEach(["x", "y", "z"], (name, n) => Step.run("each", Effect.delay(did(name), (3 - n) * 60)), { concurrency: 3 })
  const at = yield* Step.run("when", { success: Schema.DateFromString }, Effect.succeed(new Date(0)))
  const a = yield* double.call(5)
  const b = yield* sums.call(a)
  yield* double.start(1)
  const failed = yield* fails.call(null).pipe(Effect.as("it did not"), Effect.catchTag("CallError", (e) => Effect.succeed(e.message)))
  yield* Step.run("gate", open(${JSON.stringify(last)}))
  return { how, sides, each, at: at.getTime(), a, b, failed }
}) })`),
  })
  interface Got {
    run: Run & { step: string | null; error: string | null }
    output: unknown
  }
  const end = (id: string, what: string) =>
    s.until(
      async () => {
        const got = await s.tool<Got>("get_run", { run: id })
        return got.run.ended_at === null ? undefined : got
      },
      what,
      45_000,
    )
  const { run } = await s.tool<{ run: Run }>("run_job", { job: "asker" })
  await s.until(
    async () =>
      (await s.tool<{ runs: Run[] }>("list_runs", { job: "slow" })).runs.some(
        (one) => one.status === "running",
      ),
    "the pipeline's second script to be at work",
    30_000,
  )
  await s.restart()
  await writeFile(gate, "")
  await s.until(
    async () => (await s.tool<Got>("get_run", { run: run.id })).run.step === "gate",
    "the asker to go on after a restart",
    45_000,
  )
  await s.restart("crash")
  await writeFile(last, "")
  const ended = await end(run.id, "the asker's answer after a crash").catch(
    async (error: unknown) => {
      for (const job of ["asker", "sums", "double", "slow"])
        console.error(
          job,
          JSON.stringify((await s.tool<{ runs: Run[] }>("list_runs", { job })).runs),
        )
      throw error
    },
  )
  assert.equal(ended.run.status, "succeeded", ended.run.error ?? "")
  const { failed, ...answers } = ended.output as { failed: string }
  assert.deepEqual(answers, {
    how: ["crm", 2, true],
    sides: ["a2", "b2"],
    each: ["x", "y", "z"],
    at: 0,
    a: 10,
    b: 21,
  })
  assert.match(failed, /asker-fails failed: .*no such tern/)
  // Each was done once, whatever was replayed after it.
  assert.deepEqual((await readFile(did, "utf8")).trim().split("\n").toSorted(), [
    "a1",
    "a2",
    "b1",
    "b2",
    "try",
    "try",
    "x",
    "y",
    "z",
  ])

  // What it is given is held to its contract, in words.
  const ask = async (job: string, input: unknown) =>
    end((await s.tool<{ run: Run }>("run_job", { job, input })).run.id, `${job}'s end`)
  assert.match((await ask("double", "five")).run.error ?? "", /Expected number/)

  // One end of a line changed alone would break it, and so would some of it: nothing is saved.
  const revisions = async () =>
    Promise.all(
      ["double", "slow", "sums"].map(
        async (job) =>
          (await s.tool<{ job: { revision: number } }>("get_job", { job })).job.revision,
      ),
    )
  const texts = 'export default double.handler((n) => Effect.succeed("n" + n * 2))'
  const change = {
    double: files(texts, "String"),
    slow: files(slowly("Number(input.slice(1)) + 1"), "String"),
    sums: files(wired, "String"),
  }
  type Saved = { rejected?: { error: string }; saved?: Array<{ name: string; revision: number }> }
  const alone = await s.tool<Saved>("update_job", { job: "double", files: change.double })
  assert.match(alone.rejected?.error ?? "", /sums has double as a part.*output.*save_jobs/)
  const save = (jobs: Record<string, Record<string, string>>) =>
    s.tool<Saved>("save_jobs", {
      jobs: Object.entries(jobs).map(([job, files]) => ({ job, files })),
    })
  await assert.rejects(
    save({ double: change.double, sums: change.sums }),
    /slow input is another here/,
  )
  const mistyped = await save({ ...change, slow: files(slowly("input + 1"), "String") })
  assert.match(mistyped.rejected?.error ?? "", /^slow: its types: main\.ts\(\d+,\d+\)/)
  assert.deepEqual(await revisions(), [1, 1, 1])
  assert.equal((await ask("sums", 5)).output, 11)
  const all = await save(change)
  assert.deepEqual(all.saved?.map((one) => one.name).toSorted(), ["double", "slow", "sums"])
  assert.deepEqual(await revisions(), [2, 2, 2])
  assert.equal((await ask("double", 5)).output, "n10")
  assert.equal((await ask("sums", 5)).output, 11)

  const told = join(s.home, "told")
  await s.tool("create_job", {
    name: "server",
    service: { port: "auto" },
    files: files(
      `export default Service.make("server", {
  run: Effect.gen(function* () {
    appendFileSync(${JSON.stringify(told)}, String(yield* sums.call(7)))
    yield* Effect.never
  }),
  fetch: () => new Response("well"),
})`,
      "String",
    ),
  })
  assert.equal(
    await s.until(async () => readFile(told, "utf8").catch(() => undefined), "a service's call"),
    "15",
  )
  await s.tool("update_job", { job: "server", enabled: false })
}
