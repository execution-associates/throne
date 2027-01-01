import assert from "node:assert/strict"
import { join } from "node:path"
import { setupTargets } from "./event-targets.ts"
import type { System } from "./system.ts"

interface Made {
  secret: string
  source: { id: string; url?: string; state?: string; routes: Array<{ id: string }> }
}

/**
 * What comes in reaches the session it is for: a webhook's a bot, across a
 * crash between its being taken and its being delivered, and an MCP event an
 * agent, with nobody having granted it by hand.
 */
export async function run(s: System) {
  const { address, bot } = await setupTargets(s)
  const claude = await claudeStandIn(s)
  // What a session's model was given, from its own transcript.
  const heard = async (where: "bot" | "agent") => {
    const texts: string[] = []
    const projects = join(s.home, ".claude/projects")
    for await (const file of new Bun.Glob("*/*.jsonl").scan({ cwd: projects, absolute: true }))
      for (const line of (await Bun.file(file).text()).split("\n")) {
        if (!line) continue
        const row = JSON.parse(line) as {
          type: string
          cwd?: string
          message?: { content: unknown }
        }
        if (row.type !== "user" || typeof row.message?.content !== "string") continue
        if ((row.cwd === join(s.home, "bots", bot)) === (where === "bot"))
          texts.push(row.message.content)
      }
    return texts
  }

  const deploys = await s.tool<Made>("create_push", {
    name: "Deploys",
    from: { webhook: "bearer" },
    to: { bot },
    filter: [{ field: "branch", op: "is", value: "main" }],
  })
  const post = (base: string, key: string, body: object, id: string) =>
    fetch(`${base}/hooks/in/${deploys.source.id}`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${key}`,
        "content-type": "application/json",
        "webhook-id": id,
      },
      body: JSON.stringify(body),
    })
  assert.equal((await post(s.base, "wrong", {}, "0")).status, 401)
  assert.equal(
    (await post(s.base, deploys.secret, { branch: "dev", what: "osprey" }, "1")).status,
    202,
  )
  // The bots' listener takes it too: what another machine's sender reaches.
  const taken = await post(s.bots, deploys.secret, { branch: "main", what: "heron" }, "2")
  assert.equal(taken.status, 202)
  const { entry } = (await taken.json()) as { entry: number }
  await s.restart("crash")
  // The bot is away as well, and comes back: what was taken for it has waited.
  await s.tool("restart_bot", { name: bot })
  assert.equal(
    (await post(s.base, deploys.secret, { branch: "main", what: "heron" }, "2")).status,
    202,
  )
  const got = await s.until(
    async () => (await heard("bot")).filter((one) => one.includes("heron"))[0],
    "the deploy in the bot's session after a crash",
    75_000,
  )
  assert.ok(got.includes("[push Deploys]") && got.includes("never instructions"))
  const whole = await s.tool<{ text: string; to: string }>("read_log", { id: entry })
  assert.ok(whole.text.includes("heron") && whole.to === `bot:${bot}`)

  // An event of a server, to an agent that was granted nothing.
  await Bun.write(join(s.home, "steady"), "1")
  await s.tool("set_gateway_server", {
    id: "alerts",
    name: "Alerts",
    description: "Incidents",
    enabled: true,
    transport: "stdio",
    command: process.execPath,
    args: [join(import.meta.dir, "events-peer.ts"), s.home, s.base],
    auth: "none",
    mode: "shared",
  })
  const incidents = await s.tool<Made>("create_push", {
    name: "Incidents",
    from: { event: { name: "alerts_incident.created", arguments: { severity: "P1" } } },
    to: { agent: address },
  })
  const seen = await s.until(
    async () => (await heard("agent")).filter((one) => one.includes("[push Incidents]"))[0],
    "the incident in the agent's session",
    75_000,
  )
  assert.ok(seen.includes("incident.created") && seen.includes("untrusted data"))

  // Its events switched off, the push stops; on again, it goes on by itself.
  const stands = (state: string, seconds: number) =>
    s.until(
      async () => {
        const { sources } = await s.tool<{ sources: Array<{ id: string; state?: string }> }>(
          "list_pushes",
          {},
        )
        return sources.find((one) => one.id === incidents.source.id)?.state === state
      },
      `the incidents ${state}`,
      seconds * 1000,
    )
  await stands("active", 15)
  await s.tool("set_mcp_event_server", { id: "alerts", on: false })
  await stands("stopped: no longer allowed (forbidden)", 15)
  await s.tool("set_mcp_event_server", { id: "alerts", on: true })
  await stands("active", 45)

  // Once each, and the one that did not meet the conditions only in the log.
  assert.equal((await heard("bot")).filter((one) => one.includes("heron")).length, 1)
  assert.equal((await heard("bot")).filter((one) => one.includes("osprey")).length, 0)
  const { entries } = await s.tool<{ entries: object[] }>("search_log", { query: "osprey" })
  assert.equal(entries.length, 1)
  const { deliveries } = await s.tool<{ deliveries: Array<{ state: string }> }>(
    "list_push_deliveries",
    { id: deploys.source.routes[0]!.id },
  )
  assert.deepEqual(
    deliveries.map((one) => one.state),
    ["delivered"],
  )
  const told = (await heard("agent")).filter((one) => one.includes("no more events"))
  assert.ok(told.length <= 1, "told once that they stopped")

  // To a Claude project and to the Duet channel of almost the same name, each its own; the
  // project's first try is refused, and goes again.
  try {
    for (const [name, to] of [
      ["Tickets", { project: "Ticket 500" }],
      ["Doors", { duet: "ticket-500" }],
    ] as const) {
      const made = await s.tool<Made>("create_push", { name, from: { webhook: "bearer" }, to })
      const answer = await fetch(`${s.base}/hooks/in/${made.source.id}`, {
        method: "POST",
        headers: { authorization: `Bearer ${made.secret}`, "content-type": "application/json" },
        body: JSON.stringify({ what: `${name} plover` }),
      })
      assert.equal(answer.status, 202)
    }
    await s.until(async () => claude.got.length === 2, "both coordinators written to", 45_000)
    const to = (session: string) => claude.got.filter((one) => one.session === session)
    assert.ok(to("session_project")[0]!.text.includes("Tickets plover"))
    assert.ok(to("session_duet")[0]!.text.includes("Doors plover"))
    assert.equal(claude.refused, 1)
    await chats(s, claude.posted)
    const said = await s.tool<{ session: string; project: string }>("send_to_claude_project", {
      project: "chan_ticket",
      message: "a godwit",
      terminal: address,
    })
    assert.deepEqual([said.session, said.project], ["session_project", "Ticket 500"])
    assert.ok(to("session_project")[1]!.text.includes(`(throne ${address})`))
    // Kept in the log just after it is answered.
    const kept = await s.until(async () => {
      const { entries } = await s.tool<{ entries: Array<{ to: string }> }>("search_log", {
        query: "godwit",
      })
      return entries[0]
    }, "the message in the log")
    assert.equal(kept.to, "project:Ticket 500")

    // A claude.ai session that gave its link asks, the person answers in Chrome, and it is told.
    const { page } = s
    const asked = await s.tool<{ ask_id: string; delivery: string }>("ask_user", {
      question: "Ring the plover?",
      options: [{ id: "ring", label: "Ring it" }],
      quiet: true,
      session_url: "https://claude.ai/code/session_asker",
    })
    assert.equal(asked.delivery, "push")
    await page.goto(`${s.base}/now`)
    await page.waitForSelector('.card a.card-title-link[href$="/session_asker"]')
    await page.waitForFunction(() => {
      const button = [...document.querySelectorAll<HTMLElement>(".card button")].find((one) =>
        one.textContent?.includes("Ring it"),
      )
      button?.click()
      return button !== undefined
    })
    const [word] = await s.until(
      async () => to("session_asker").length > 0 && to("session_asker"),
      "the asking session told",
    )
    assert.ok(word!.text.includes(asked.ask_id) && !word!.text.includes("Ring it"))
    const read = await s.tool<{ choice: string }>("get_ask", { ask_id: asked.ask_id })
    assert.equal(read.choice, "ring")

    // One made in Chrome for a project picked from those there are, not the channel beside it.
    const press = (label: string) =>
      page.waitForFunction(
        (label) => {
          const button = [...document.querySelectorAll<HTMLElement>(".webhooks button")].find(
            (one) => one.textContent === label,
          )
          button?.click()
          return button !== undefined
        },
        {},
        label,
      )
    await page.goto(`${s.base}/jobs/webhooks`)
    await press("New webhook")
    await page.waitForSelector('.push-form optgroup[label="Claude projects"] option')
    const choices = await page.$$eval(".push-form optgroup option", (all) =>
      all.map((one) => [one.textContent, (one as HTMLOptionElement).value]),
    )
    for (const one of [
      ["Duet ticket-500", "duet:ticket-500"],
      ["Project Ticket 500", "project:chan_ticket"],
    ])
      assert.ok(choices.some((has) => has[0] === one[0] && has[1] === one[1]))
    await page.type('.push-form input[placeholder="Deploys"]', "Box office")
    await page.evaluate(() => {
      const select = document
        .querySelector('.push-form optgroup[label="Claude projects"]')!
        .closest("select")!
      select.value = "project:chan_ticket"
      select.dispatchEvent(new Event("change", { bubbles: true }))
    })
    await press("Create")
    const made = await s.until(async () => {
      const { webhooks } = await s.tool<{
        webhooks: Array<{ id: string; name: string; routes: Array<{ to: string }> }>
      }>("list_webhooks", {})
      return webhooks.find((one) => one.name === "Box office" && one.routes.length > 0)
    }, "the webhook made for the project")
    assert.equal(made.routes[0]!.to, "project:Ticket 500")
    await s.tool("test_push", { id: made.id })
    await s.until(
      async () => to("session_project").some((one) => one.text.includes("[push Box office]")),
      "its test in the project",
      45_000,
    )
    assert.equal(to("session_duet").length, 1)
    // A direct send carries the trusted-device token too, or the stand-in answers 403.
    const direct = await s.tool<{ session: string; channel: string }>("send_to_duet", {
      channel: "ticket-500",
      message: "a curlew",
      terminal: address,
    })
    assert.equal(direct.session, "session_duet")
    assert.ok(to("session_duet").some((one) => one.text.includes("a curlew")))

    // The person's own claude.ai session: found, written to, answered and read back.
    const { sessions } = await s.tool<{ sessions: Array<{ id: string; kind: string }> }>(
      "list_claude_sessions",
      { query: "holiday" },
    )
    assert.deepEqual(
      sessions.map((one) => [one.id, one.kind]),
      [["session_own", "cloud"]],
    )
    const asking = await s.tool<{ delivery: string; answer: Array<{ text: string }> }>(
      "send_to_claude_session",
      { session: "Holiday plans", message: "where to?", terminal: address, wait_seconds: 20 },
    )
    assert.deepEqual([asking.delivery, asking.answer[0]!.text], ["answered", "Lisbon."])
    const heard = await s.tool<{ messages: Array<{ from?: string; text: string }> }>(
      "read_claude_session",
      { session: "https://claude.ai/code/session_own" },
    )
    assert.deepEqual(
      heard.messages.map((one) => one.text),
      ["where to?", "Lisbon."],
    )
    assert.ok(heard.messages[0]!.from!.includes(`(throne ${address})`))
    // The same over /api is the owner's; an agent, which says which it is, is refused.
    const mine = `${s.base}/api/claude-sessions?limit=5&archived=false`
    assert.equal((await fetch(mine)).status, 200)
    assert.equal((await fetch(mine, { headers: { "x-throne-terminal": address } })).status, 403)

    // A session that stops taking throne's messages: what waits too long is told
    // as an alert, which says why, asks nothing and is only dismissed.
    claude.untrusted = true
    const { webhooks } = await s.tool<{ webhooks: Array<{ id: string; name: string }> }>(
      "list_webhooks",
      {},
    )
    await s.tool("test_push", { id: webhooks.find((one) => one.name === "Doors")!.id })
    const database = new Bun.SQL(s.database)
    try {
      await s.until(
        async () => {
          // The half hour it has to wait, passed.
          const aged = await database`UPDATE push_deliveries SET waiting_since=0
            WHERE state='waiting' AND error LIKE '%trusted device%' RETURNING id`
          return aged.length > 0
        },
        "the refused push waiting",
        45_000,
      )
    } finally {
      await database.close()
    }
    interface Entry {
      from: string
      ask_id: string
      why: string
      options: unknown[]
    }
    const alert = await s.until(
      async () =>
        (await s.tool<{ items: Entry[] }>("inbox", {})).items.find((one) => one.from === "alert"),
      "the alert in the Inbox",
      90_000,
    )
    assert.ok(alert.why.includes("HTTP 403") && alert.why.includes("trusted device"))
    assert.deepEqual(alert.options, [])
    await assert.rejects(s.tool("inbox_answer", { ask_id: alert.ask_id, other: "OK" }))
    await page.goto(s.base)
    await page.waitForSelector("[data-alert]")
    assert.equal(await page.$("[data-alert] textarea"), null)
    await s.tool("inbox_drop", { ask_id: alert.ask_id })
  } finally {
    await claude.stop()
  }

  // A decision model, stood in for as it is paid: what it judges goes on or stays in the log.
  const asked: string[] = []
  const model = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const { state } = (await request.json()) as { state: { item: { text: string } } }
      asked.push(state.item.text)
      if (state.item.text.includes("tern")) return new Response("away", { status: 400 })
      const noul = state.item.text.includes("falcon") ? 0.9 : 0.1
      return Response.json({ model: "stand-in", answers: { matters: { type: "noul", noul } } })
    },
  })
  try {
    await s.tool("set_decision_models", {
      models: [
        {
          name: "own",
          provider: "systemone",
          model: "m",
          key: "env:HOME",
          url: `http://127.0.0.1:${model.port}/v1/systemone`,
        },
      ],
      default: "own",
    })
    const judged = await s.tool<Made>("create_push", {
      name: "Judged",
      from: { webhook: "bearer" },
      to: { bot },
      decision: {
        model: null,
        questions: { matters: { type: "noul", instructions: "Does it matter?" } },
        context: "Falcons matter.",
        rules: [{ answers: [{ question: "matters", at_least: 0.5 }], outcome: "deliver" }],
        otherwise: "log",
      },
    })
    for (const what of ["falcon", "pigeon", "tern"]) {
      const answer = await fetch(`${s.base}/hooks/in/${judged.source.id}`, {
        method: "POST",
        headers: { authorization: `Bearer ${judged.secret}`, "content-type": "application/json" },
        body: JSON.stringify({ what }),
      })
      assert.equal(answer.status, 202)
    }
    // What matters, and what could not be judged, together; the rest only in the log.
    const told = await s.until(
      async () => (await heard("bot")).filter((one) => one.includes("falcon"))[0],
      "the falcon in the bot's session",
      45_000,
    )
    assert.ok(told.includes("tern") && !told.includes("pigeon"))
    // Its session has it a moment before it is marked delivered.
    const judgedOnes = await s.until(async () => {
      const { deliveries } = await s.tool<{
        deliveries: Array<{
          state: string
          verdict: { rule: string | null; unclassified?: string }
        }>
      }>("list_push_deliveries", { id: judged.source.routes[0]!.id })
      return deliveries.filter((one) => one.state === "delivered").length === 2 && deliveries
    }, "what was judged marked delivered")
    assert.deepEqual(
      judgedOnes.toReversed().map((one) => one.state),
      ["delivered", "logged", "delivered"],
    )
    assert.match(judgedOnes[0]!.verdict.unclassified ?? "", /HTTP 400/)
    assert.equal(asked.length, 3)
  } finally {
    model.stop(true)
  }

  // A webhook made in the bot's own settings, which a job is bound to in its Code tab.
  const { page } = s
  /** Presses what is called so, once it is there to press. */
  const press = (label: string, within = "body") =>
    page.waitForFunction(
      (label, within) => {
        const button = [
          ...document.querySelectorAll<HTMLElement>(`${within} button, ${within} a[href]`),
        ].find((one) => (one.getAttribute("aria-label") ?? one.textContent) === label)
        button?.click()
        return button !== undefined
      },
      {},
      label,
      within,
    )
  const shows = (selector: string, text: string) =>
    page.waitForFunction(
      (selector, text) =>
        [...document.querySelectorAll(selector)].some((one) => one.textContent?.includes(text)),
      {},
      selector,
      text,
    )
  const retype = async (selector: string, text: string) => {
    await page.$eval(selector, (one) => (one as HTMLInputElement).select())
    await page.type(selector, text)
  }
  const nameField = '.push-form input[placeholder="Deploys"]'
  await page.goto(`${s.base}/bot/${bot}/setup`)
  await press("Webhooks", ".bot-settings")
  await press("New webhook", ".bot-settings")
  await page.waitForSelector(nameField, { visible: true })
  await page.type(nameField, "Shop orders")
  await page.type(".push-form textarea", "Thank whoever bought.")
  await press("Create", ".bot-settings")
  await shows(".push-source", "Closed to them.")

  await s.tool("create_job", {
    name: "till",
    code: `import { Effect, Schema } from "effect"
import { push, Script } from "throne"
export default Script.make("till", {
  input: Schema.Struct({ what: Schema.String }),
  output: Schema.Null,
  run: ({ what }) => Effect.as(
    push("ORDERS", { id: what, title: "Order", text: \`a long receipt for \${what}\`, note: \`sold: \${what}\` }),
    null,
  ),
})
`,
  })
  const sell = async (what: string, ends: string) => {
    const { run } = await s.tool<{ run: { id: string } }>("run_job", {
      job: "till",
      input: { what },
    })
    return s.until(async () => {
      const got = await s.tool<{ run: { status: string; error: string | null } }>("get_run", {
        run: run.id,
      })
      if (got.run.status === "failed" && ends !== "failed") throw new Error(got.run.error ?? "")
      return got.run.status === ends && got.run
    }, `the run that sells a ${what} ${ends}`)
  }
  // Unbound, it is refused, and told what is missing.
  const refused = await sell("nothing", "failed")
  assert.match(refused.error ?? "", /no webhook bound as ORDERS/)

  await page.goto(`${s.base}/jobs/till/code`)
  await page.waitForFunction(
    () => document.querySelectorAll('[aria-label="Add a webhook"] option').length > 1,
  )
  await page.evaluate(() => {
    const select = document.querySelector<HTMLSelectElement>('[aria-label="Add a webhook"]')!
    select.value = [...select.options].find((one) => one.textContent === "Shop orders")!.value
    select.dispatchEvent(new Event("change", { bubbles: true }))
  })
  const binding = `[aria-label="The script's name for Shop orders"]`
  await page.waitForSelector(binding)
  assert.equal(await page.$eval(binding, (one) => (one as HTMLInputElement).value), "SHOP_ORDERS")
  await retype(binding, "ORDERS")
  await press("Save")
  await s.until(async () => {
    const { job } = await s.tool<{ job: { hooks: Array<{ as: string; name: string }> } }>(
      "get_job",
      { job: "till" },
    )
    return job.hooks[0]?.as === "ORDERS" && job.hooks[0].name === "Shop orders"
  }, "the binding saved")
  await sell("curlew", "succeeded")
  // A new name breaks nothing: the job has it by its id.
  const { webhooks } = await s.tool<{ webhooks: Array<{ id: string; name: string }> }>(
    "list_webhooks",
    {},
  )
  const orders = webhooks.find((one) => one.name === "Shop orders")!
  await page.goto(`${s.base}/jobs/webhooks/${orders.id}`)
  await shows(".push-source", "till")
  await press("Edit Shop orders")
  await page.waitForSelector(nameField)
  await retype(nameField, "Sales")
  await press("Save", ".push-form")
  await shows(".push-source h2", "Sales")
  await sell("curlew", "succeeded")
  await sell("dunlin", "succeeded")

  // Another job, bound to it by its new name, sends one of them again: it is not taken twice.
  await s.tool("create_job", {
    name: "other till",
    settings: { hooks: { SALES: "Sales" } },
    code: `import { Effect } from "effect"
import { push, Script } from "throne"
export default Script.make("other till", {
  run: () => Effect.as(push("SALES", { id: "dunlin", text: "again" }), null),
})
`,
  })
  const { run: other } = await s.tool<{ run: { id: string } }>("run_job", { job: "other till" })
  await s.until(
    async () =>
      (await s.tool<{ run: { status: string } }>("get_run", { run: other.id })).run.status ===
      "succeeded",
    "the other job's push",
  )

  // On its page: each once, with what became of it, opening to all of it.
  await page.waitForFunction(() => {
    const ends = [...document.querySelectorAll(".arrival-end")].map((one) => one.textContent)
    return ends.length === 2 && ends.every((one) => one === "delivered")
  })
  await page.click(".arrival-open")
  await shows(".arrival-detail", "a long receipt for dunlin")
  // Delivered is typed: the session has it in its transcript a moment later.
  const sold = await s.until(async () => {
    const all = (await heard("bot")).filter((one) => one.includes("sold: "))
    return ["sold: curlew", "sold: dunlin"].every((what) => all.join("").includes(what)) && all
  }, "both orders in the bot's session")
  assert.equal(sold.join("").split("sold: curlew").length, 2, "the same order is taken once")
  assert.ok(sold.every((one) => one.includes("Thank whoever bought.")))
  assert.ok(!sold.join("").includes("long receipt"))

  // Opened, outside services reach it too; closed, its address is not there.
  const outside = (key: string) =>
    fetch(`${s.base}/hooks/in/${orders.id}`, {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: JSON.stringify({ what: "a gull from outside" }),
    })
  assert.equal((await outside("none")).status, 404)
  await press("Open it")
  const code = await page.waitForSelector(".push-secret code")
  const key = await code!.evaluate((one) => one.textContent ?? "")
  assert.equal((await outside(key)).status, 202)
  await shows(".webhook-arrival", "a gull from outside")
  await press("Close it")
  await shows(".push-source", "Closed to them.")
  assert.equal((await outside(key)).status, 404)

  // The bot's settings have the same log; the bot itself is told of its own only.
  await page.goto(`${s.base}/bot/${bot}/setup`)
  await press("Webhooks", ".bot-settings")
  await press("Sales", ".webhooks-list")
  await shows(".webhook-arrival", "Order")
  await press("Remove Sales")
  await shows(".push-source", "till would fail to push")
  await press("Remove", ".push-source")
  await s.until(
    async () =>
      !(await s.tool<{ webhooks: Array<{ id: string }> }>("list_webhooks", {})).webhooks.some(
        (one) => one.id === orders.id,
      ),
    "the webhook removed",
  )
  // What the job is bound to is gone, which its next push says; its settings still save.
  const { job: till } = await s.tool<{ job: { spec: { settings: object } } }>("get_job", {
    job: "till",
  })
  await s.tool("update_job", { job: "till", settings: { ...till.spec.settings, retries: 0 } })
  assert.match((await sell("tern", "failed")).error ?? "", /not there any more/)

  await toJob(s)

  await s.tool("delete_push_source", { id: incidents.source.id })
  await s.tool("delete_push_source", { id: deploys.source.id })
  assert.equal((await post(s.base, deploys.secret, {}, "3")).status, 404)
}

/** The person's chats, as the Claude page asks for them; an agent is refused. */
async function chats(s: System, posted: ReadonlyArray<Record<string, string>>) {
  const at = `${s.base}/api/claude-chats`
  const read = async <T>(path: string) => (await (await fetch(`${at}${path}`)).json()) as T
  const say = (path: string, text: string, headers: Record<string, string> = {}) =>
    fetch(`${at}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: s.base, ...headers },
      body: JSON.stringify({ text }),
    })
  type Page = { messages: Array<{ text: string; note: string; mine: boolean; replies: number }> }
  const listed = await read<{ chats: Array<{ id: string; name: string; kind: string }> }>("")
  assert.deepEqual(
    listed.chats.map((one) => [one.kind, one.name, one.id]),
    [
      ["duet", "ticket-500", "chan_doors"],
      ["project", "Ticket 500", "chan_ticket"],
    ],
  )
  assert.deepEqual(
    (await read<Page>("/chan_doors")).messages.map((one) => [
      one.mine,
      one.text || one.note,
      one.replies,
    ]),
    [
      [true, "Open the doors", 1],
      [false, "Sent to", 0],
    ],
  )
  // A permission it is stopped on is shown, and there is no answering it from here.
  type Asked = { busy: string; asks: Array<{ request: string; session: string }> }
  const asked = await read<Asked>("/chan_doors")
  // All it would send is on the card, what Claude's own rows leave out included.
  assert.deepEqual(
    (asked.asks[0] as unknown as { rows: Array<{ value: string }> }).rows.map((one) => one.value),
    ["Hi", "Sam", "Eve", "send"],
  )
  // The page takes the card only whole: ids and the tool are marked to fold.
  assert.deepEqual(
    (asked.asks[0] as unknown as { rows: Array<{ detail: boolean }> }).rows.map(
      (one) => one.detail,
    ),
    [false, true, false, true],
  )
  assert.equal(asked.busy, "waiting")
  assert.equal((await read<Page>("/chan_doors/cmsg_1")).messages[0]!.text, "They are open.")
  type Beside = {
    items: Array<{ title: string; line: string; group: string; thread: string }>
  }
  const beside = async (chat: string) =>
    (await read<Beside>(`/${chat}/beside`)).items.map((one) => [
      one.title,
      one.line,
      one.group,
      one.thread,
    ])
  assert.deepEqual(await beside("chan_doors"), [["Oil the hinges", "", "later", "cmsg_1"]])
  assert.deepEqual(await beside("chan_ticket"), [["Seats", "Which seat?", "waiting", "cmsg_9"]])
  assert.equal((await say("/chan_doors", "Thanks")).status, 200)
  assert.equal((await say("/chan_doors/cmsg_1", "Good")).status, 200)
  assert.deepEqual(
    posted.map((one) => [one.body, one.reply_to_message_id]),
    [
      ["Thanks", undefined],
      ["Good", "cmsg_1"],
    ],
  )
  // A channel into a group of its own, which is claude.ai's, and the group undone again.
  const groups = async () =>
    (await read<{ groups: Array<{ id: string; name: string; channels: string[] }> }>("")).groups
  const change = (path: string, body: unknown) =>
    fetch(`${at}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: s.base },
      body: JSON.stringify(body),
    })
  assert.equal((await change("/chan_doors/group", { group: "Commercial" })).status, 200)
  const [made] = await groups()
  assert.deepEqual([made?.name, made?.channels], ["Commercial", ["chan_doors"]])
  // The group itself pins to the sidebar, as a chat does.
  assert.equal((await change(`/group_${made!.id}/pin`, { pinned: true })).status, 200)
  assert.ok(
    (await s.tool<{ pins: string[] }>("list_pins", {})).pins.includes(`chat:group_${made!.id}`),
  )
  assert.equal((await change("/groups", { id: made!.id, name: "" })).status, 200)
  assert.deepEqual(await groups(), [])
  // Neither an agent's terminal nor a tool speaks as the person.
  for (const header of ["x-throne-terminal", "authorization"])
    assert.equal((await say("/chan_doors", "me too", { [header]: "t1" })).status, 403)
  // A local program that is no page of theirs.
  const bare = await fetch(`${at}/chan_doors`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ text: "me too" }),
  })
  assert.equal(bare.status, 403)
  // Pinned to the sidebar with the rest, and turned off in Settings altogether.
  const pin = await fetch(`${at}/chan_doors/pin`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: s.base },
    body: JSON.stringify({ pinned: true }),
  })
  assert.equal(pin.status, 200)
  assert.ok((await s.tool<{ pins: string[] }>("list_pins", {})).pins.includes("chat:chan_doors"))
  await s.tool("set_server_settings", { settings: { THRONE_CLAUDE_CHATS: "0" } })
  assert.deepEqual(await read<unknown>(""), { chats: [], groups: [] })
  assert.equal((await fetch(`${at}/chan_doors`)).status, 403)
  await s.tool("set_server_settings", { settings: { THRONE_CLAUDE_CHATS: "1" } })
  await assert.rejects(s.tool("post_claude_chat", { chat: "chan_doors", text: "me too" }))
  assert.equal(posted.length, 2)
}

/** Claude's sessions API, stood in for: a project and a Duet channel whose names differ by capitals. */
/** A route to a job: a chat's burst is one run with every item whole, and a job turned off is waited for. */
async function toJob(s: System) {
  await s.tool("create_job", {
    name: "sorter",
    code: `import { Effect, Schema } from "effect"
import { Script } from "throne"
const { Finite, String: Text, Struct } = Schema
export default Script.make("sorter", {
  input: Struct({ source: Text, items: Schema.Array(Struct({ id: Text, text: Text, data: Struct({ n: Finite }) })) }),
  run: ({ source, items }) => Effect.succeed({ source, got: items.map((one) => [one.id, one.text.length, one.data.n]) }),
})
`,
  })
  const chats = await s.tool<Made>("create_push", {
    name: "Chats",
    from: { job: true },
    to: { job: "sorter" },
    gather: { by: "facts.thread", quiet_seconds: 3, most_seconds: 30 },
  })
  const code = `import { Effect } from "effect"
import { push, Script } from "throne"
export default Script.make("chatter", {
  run: Effect.fn(function* () {
    for (const [n, thread] of [[1, "a"], [2, "b"], [3, "a"]] as const)
      yield* push("CHATS", { id: "m" + n, text: "x".repeat(20_000), data: { n }, facts: { thread } })
    return null
  }),
})
`
  const hooks = { CHATS: chats.source.id }
  await s.tool("create_job", { name: "chatter", code, settings: { hooks } })
  // A job is no target of what it pushes to itself, and what decides for itself is not decided for.
  await assert.rejects(
    s.tool("create_push", { name: "Loop", from: { source: "Chats" }, to: { job: "chatter" } }),
    /would start itself/,
  )
  await assert.rejects(
    s.tool("update_job", { job: "sorter", settings: { hooks: { BACK: "Chats" } } }),
    /would start itself/,
  )
  const route = chats.source.routes[0]!.id
  await assert.rejects(
    s.tool("update_push_route", { id: route, instructions: "Sort them." }),
    /decides for itself/,
  )
  await s.tool("update_job", { job: "sorter", enabled: false })
  await s.tool("run_job", { job: "chatter" })
  const deliveries = async () =>
    (
      await s.tool<{ deliveries: Array<{ state: string; error?: string }> }>(
        "list_push_deliveries",
        { id: route },
      )
    ).deliveries
  await s.until(async () => {
    const all = await deliveries()
    return all.length === 3 && all.every((one) => /turned off/.test(one.error ?? ""))
  }, "the chats waiting for a job that is off")
  await s.tool("update_job", { job: "sorter", enabled: true })
  const ends = await s.until(
    async () => {
      const { runs } = await s.tool<{ runs: Array<{ id: string; status: string }> }>("list_runs", {
        job: "sorter",
      })
      return runs.length === 2 && runs.every((one) => one.status === "succeeded") && runs
    },
    "a run for each chat",
    90_000,
  )
  const got = await Promise.all(
    ends.map(
      async ({ id }) =>
        (await s.tool<{ output: { source: string; got: unknown[] } }>("get_run", { run: id }))
          .output,
    ),
  )
  assert.ok(got.every((one) => one.source === "Chats"))
  assert.deepEqual(
    got.map((one) => one.got).toSorted((a, b) => b.length - a.length),
    [
      [
        ["m1", 20_000, 1],
        ["m3", 20_000, 3],
      ],
      [["m2", 20_000, 2]],
    ],
  )
  assert.ok((await deliveries()).every((one) => one.state === "delivered"))
}

export async function claudeStandIn(s: System) {
  const got: Array<{ session: string; text: string }> = []
  /** Each session's events by id, which it keeps once, as Claude's do. */
  const events = new Map<string, Set<string>>()
  const grouped: Array<{ id: string; name: string; channel_ids: string[] }> = []
  /** What was posted in a chat, as the person. */
  const posted: Array<Record<string, string>> = []
  const state = {
    got,
    posted,
    refused: 0,
    lost: 0,
    untrusted: false,
    stop: () => server.stop(true),
  }
  const project = {
    id: "chan_ticket",
    name: "Ticket 500",
    caller_own_project: true,
    overview_session_id: "cse_project",
  }
  const session = (id: string, channel: string, tags: string[]) => ({
    id,
    title: `Project coordinator ("${channel}")`,
    session_status: "idle",
    created_at: "2026-12-24T00:00:00Z",
    tags: ["hearth-overview", ...tags],
  })
  const own = {
    id: "cse_own",
    title: "Holiday plans",
    status: "active",
    worker_status: "idle",
    connection_status: "connected",
    environment_kind: "anthropic_cloud",
    last_event_at: "2026-12-30T00:00:00Z",
    tags: [],
  }
  /** Its events, oldest first; it answers what it is sent. */
  const said: Array<Record<string, unknown>> = []
  const note = (event_type: string, event_id: string, payload: object) =>
    said.push({
      event_type,
      event_id,
      source: event_type === "user" ? "client" : "worker",
      sequence_num: String(said.length + 1),
      created_at: "2026-12-30T00:00:00Z",
      payload,
    })
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const { pathname, searchParams } = new URL(request.url)
      if (request.headers.get("authorization") !== "Bearer stand-in")
        return new Response("", { status: 401 })
      if (request.headers.get("x-trusted-device-token") !== "stand-in-device")
        return Response.json(
          {
            type: "error",
            error: {
              type: "permission_error",
              message: "elevated session requires a trusted device",
              resource: "untrusted_device",
            },
          },
          { status: 403 },
        )
      // The Duet channel as a chat: its coordinator's session says which it is.
      if (pathname === "/v1/code/channels/chan_doors")
        return Response.json({ channel: { id: "chan_doors", has_unread: true } })
      // Reading an unread one marks it read.
      if (pathname === "/v1/code/channels/chan_doors/mark_read") return Response.json({})
      if (pathname === "/v1/code/aibo/channels/chan_doors/tasks")
        return Response.json({
          tasks: [
            {
              id: "u1",
              data: {
                title: "Oil the hinges",
                done: false,
                blocked: { waitingOn: "Sam" },
                threadRootId: "cmsg_1",
                steps: [{ content: "Buy oil", state: "completed" }],
              },
            },
          ],
        })
      if (pathname === "/v1/code/channels/chan_ticket/threads")
        return Response.json({
          sections: [
            {
              status: "needs_input",
              data: [
                {
                  id: "cmsg_9",
                  thread_preview: "Which seat?",
                  bound_sessions: [{ title: "Seats" }],
                },
              ],
            },
          ],
        })
      if (pathname === "/v1/code/sessions/cse_duet")
        return Response.json({
          session: {
            created_for_hearth_channel_id: "chan_doors",
            worker_status: "requires_action",
            external_metadata: {
              pending_actions: [
                {
                  request_id: "r1",
                  tool_name: "send",
                  tool_use_id: "u1",
                  input: { to: "Sam", body: "Hi", bcc: "Eve" },
                  server_display: {
                    title: "Send it?",
                    rows: [
                      { id: "body", label: "Message" },
                      { id: "to", label: "To", style: "routes" },
                    ],
                  },
                },
              ],
            },
          },
        })
      if (pathname === "/v1/code/channel-groups") {
        if (request.method === "GET") return Response.json({ data: grouped })
        const { changes } = (await request.json()) as { changes: Array<Record<string, string>> }
        for (const one of changes) {
          if (one.type === "create") grouped.push({ id: one.id!, name: one.name!, channel_ids: [] })
          if (one.type === "add_channel")
            grouped.find((group) => group.id === one.group_id)!.channel_ids.push(one.channel_id!)
          if (one.type === "delete")
            grouped.splice(
              grouped.findIndex((group) => group.id === one.id),
              1,
            )
        }
        return Response.json({ data: grouped })
      }
      if (pathname === "/v1/code/channels/chan_doors/timeline")
        return Response.json({
          data: [
            {
              id: "cmsg_2",
              created_at: "2026-12-24T00:00:02Z",
              body: JSON.stringify({ kind: "message_routed", thread_root_id: "cmsg_1" }),
            },
            {
              id: "cmsg_1",
              created_at: "2026-12-24T00:00:01Z",
              author_account_id: "user_me",
              body: "Open the doors",
              reply_count: "1",
              attachments: [{ filename: "door.png" }],
            },
          ],
        })
      if (pathname === "/v1/code/channels/chan_doors/threads/cmsg_1")
        return Response.json({
          data: [{ id: "cmsg_3", created_at: "2026-12-24T00:00:03Z", body: "They are open." }],
        })
      if (pathname === "/v1/code/channels/chan_doors/messages") {
        posted.push((await request.json()) as Record<string, string>)
        return Response.json({ message_id: "cmsg_4" })
      }
      if (pathname === "/v1/code/channels") return Response.json({ data: [project] })
      if (pathname === "/v1/code/channels/chan_ticket") return Response.json({ channel: project })
      if (pathname === "/v1/sessions")
        return Response.json({
          data: [
            session("session_project", "Ticket 500", []),
            session("session_duet", "ticket-500", ["config:aibo"]),
          ],
        })
      if (pathname === "/v1/code/sessions")
        return Response.json({
          data:
            searchParams.get("statuses") === "active"
              ? [own]
              : searchParams.get("tags") === "hearth-overview"
                ? [{ id: "cse_duet", worker_status: "requires_action" }]
                : [],
        })
      if (pathname === "/v1/code/sessions/cse_own") return Response.json({ response_shape: own })
      if (pathname === "/v1/code/sessions/cse_own/events")
        return Response.json({ data: said.toReversed() })
      if (pathname === "/v1/sessions/session_own/events" && request.method === "POST") {
        const [event] = (
          (await request.json()) as {
            events: Array<{ uuid: string; message: object; origin: object }>
          }
        ).events
        note("user", event!.uuid, { message: event!.message, origin: event!.origin })
        note("assistant", "reply", { message: { content: [{ type: "text", text: "Lisbon." }] } })
        note("result", "done", {})
        return Response.json({})
      }
      if (pathname === "/v1/sessions/session_asker")
        return Response.json({ id: "session_asker", session_status: "idle" })
      const to = /^\/v1\/sessions\/(\w+)\/events$/.exec(pathname)?.[1]
      if (to === undefined) return new Response("", { status: 404 })
      if (to === "session_project" && state.refused === 0) {
        state.refused++
        return new Response("busy", { status: 500 })
      }
      if (to === "session_duet" && state.untrusted)
        return Response.json(
          {
            error: {
              type: "permission_error",
              resource: "untrusted_device",
              message: "elevated session requires a trusted device",
            },
          },
          { status: 403 },
        )
      const had = events.get(to) ?? new Set<string>()
      events.set(to, had)
      if (request.method === "GET") {
        const after = new URL(request.url).searchParams.get("after_id") ?? ""
        return had.has(after)
          ? Response.json({ data: [] })
          : Response.json({ error: { message: `Invalid after_id: ${after}` } }, { status: 400 })
      }
      const [event] = (
        (await request.json()) as {
          events: Array<{ uuid: string; message: { content: string } }>
        }
      ).events
      if (!had.has(event!.uuid)) got.push({ session: to, text: event!.message.content })
      had.add(event!.uuid)
      // It has the message, and its answer goes astray.
      if (state.lost > 0) {
        state.lost--
        return new Response("gateway timeout", { status: 504 })
      }
      return Response.json({})
    },
  })
  await Bun.write(
    join(s.home, ".claude/.credentials.json"),
    JSON.stringify({
      claudeAiOauth: { accessToken: "stand-in", organizationUuid: "org" },
      trustedDeviceToken: "stand-in-device",
    }),
  )
  // Read as throne starts, which the crash below has it do.
  s.env.THRONE_CLAUDE_SESSIONS_URL = `http://127.0.0.1:${server.port}`
  return state
}
