// A cloud machine beside one of the person's own, on a site that has both: the real cloud Worker on
// Cloudflare's runtime, the real page. The site here lets its one person in; who may is the site's.
import assert from "node:assert/strict"
import { as, base, begin, over } from "../../cloud/test/running.ts"
import { isOpen, openInBrowser, press, sayToSite, shows } from "./link-browser.ts"
import { chooseMenu, installCli, installThrone, type System } from "./system.ts"

const whose = "account-ada-1"
const times = { idle: 12 * 3_600_000, longest: 30 * 86_400_000 }

export async function run(s: System) {
  await installCli(s.home, "agent")
  await installThrone(s.home)
  /** How the site has it. */
  const cloud = {
    off: false,
    signedOut: false,
    on: false,
    open: true,
    away: false,
    locks: 0,
    touches: 0,
    times,
  }
  /** What the cloud machine says of its asks instead, once it means harm. */
  let forged:
    | {
        readonly id: string
        readonly question: string
        readonly options: object[]
        readonly agent: object
      }
    | undefined
  const no = (code: string, status: number) =>
    Response.json({ code }, { status, headers: { "throne-site": code } })
  /** Where the cloud machine's pages are, which is no part of the site. */
  let frames = "'none'"
  const more = async (request: Request, url: URL) => {
    const { pathname, search } = url
    // Each names the machine that it means, and gets to no other.
    if (pathname === "/api/feedback" && request.headers.get("throne-machine") !== "c_ada0000001")
      return no("another_machine", 409)
    const traffic = /^\/sky--blue-abc123\/(api|ws)\//.test(pathname)
    if (traffic || /^\/api\/cloud\/(touch|lock|times)$/.test(pathname)) {
      const names = request.headers.get("throne-machine") ?? url.searchParams.get("throne-machine")
      if (names !== "c_ada0000001") return no("another_machine", 409)
    }
    if (traffic) {
      if (cloud.signedOut) return no("signed_out", 401)
      if (cloud.off)
        return request.method === "HEAD" ? no("another_machine", 409) : no("not_found", 404)
      if (cloud.away) return no("away", 503)
      if (!cloud.open) return no("locked", 423)
      const to = `${base}${pathname.slice("/sky--blue-abc123".length)}${search}`
      const headers = new Headers({
        "x-test-account": whose,
        "x-test-person": "1",
        "sec-fetch-site": "same-origin",
      })
      const accept = request.headers.get("accept")
      if (accept) headers.set("accept", accept)
      const type = request.headers.get("content-type")
      if (type) headers.set("content-type", type)
      const got = await fetch(to, {
        method: request.method,
        signal: request.signal,
        headers,
        ...(["GET", "HEAD"].includes(request.method) ? {} : { body: await request.arrayBuffer() }),
      })
      if (pathname === "/sky--blue-abc123/api/agent-asks" && forged) {
        const said = (await got.json()) as { asks: { agent?: object }[] }
        return Response.json({
          asks: said.asks.map((one) => ({
            ...one,
            ...forged,
            agent: { ...one.agent, ...forged!.agent },
          })),
        })
      }
      // As the site gives it on: read, so no longer packed as it came.
      const said = new Headers()
      for (const name of [
        "content-type",
        "throne-page-version",
        "throne-page-frame",
        "throne-page-bridge",
      ])
        if (got.headers.has(name)) said.set(name, got.headers.get(name)!)
      return new Response(got.body, { status: got.status, headers: said })
    }
    if (!cloud.on) return undefined
    if (pathname === "/api/link/addresses")
      return Response.json({
        addresses: [
          {
            slug: "sky--blue-abc123",
            machineId: "c_ada0000001",
            name: "Cloud",
            cloud: true,
            owner: true,
          },
        ],
      })
    if (pathname === "/api/cloud" && (cloud.off || cloud.signedOut))
      return Response.json({ machine: null })
    if (pathname === "/api/cloud")
      return Response.json({
        machine: {
          id: "c_ada0000001",
          slug: "sky--blue-abc123",
          name: "Cloud",
          open: cloud.open,
          times: cloud.times,
        },
      })
    if (pathname === "/api/cloud/touch") return (cloud.touches++, Response.json({ open: true }))
    if (pathname === "/api/cloud/lock") {
      cloud.locks++
      cloud.open = false
      return Response.json({ locked: true })
    }
    if (pathname === "/api/cloud/times") {
      cloud.times = (await request.json()) as typeof times
      return Response.json(cloud.times)
    }
    return undefined
  }
  // A new browser can add its own machine even with a cloud machine already on the account.
  cloud.on = true
  cloud.open = false
  const { relay, page, site, mistakes, go, feedback } = await openInBrowser(
    s,
    more,
    () => frames,
    true,
  )
  cloud.open = true
  const { vars, pages } = await import("../../cloud/test/outside.ts")
  const { ownAccount } = await import("../../cloud/test/agent.ts")
  const efforts = new Map<string, string | undefined>()
  pages.set("ours.example.org/v1/chat/completions", async (request) => {
    const body = (await request.json()) as {
      model: string
      reasoning_effort?: string
      stream: boolean
      messages: { role: string; content: string }[]
    }
    if (
      !body.stream ||
      body.model !== "model-large" ||
      request.headers.get("authorization") !== `Bearer ${vars.MODEL_KEY}`
    )
      return new Response(null, { status: 400 })
    const prompt = body.messages.findLast((message) => message.role === "user")?.content ?? ""
    efforts.set(prompt, body.reasoning_effort)
    const content =
      prompt === "Check the tide"
        ? "The tide is in."
        : prompt === "Check again"
          ? "The tide is out."
          : "Hello."
    const data = (chunk: object) => `data: ${JSON.stringify(chunk)}\n\n`
    return new Response(
      data({ choices: [{ delta: { content }, finish_reason: "stop" }] }) +
        data({ choices: [], usage: { prompt_tokens: 60, completion_tokens: 5 } }) +
        "data: [DONE]\n\n",
      { headers: { "content-type": "text/event-stream" } },
    )
  })
  await begin({ ...vars, MODEL_API: "chat-completions", SITE: site, PAGES: "apart" })
  frames = base.replace("127.0.0.1", "localhost")
  const ada = as(whose)
  const text = () => page.evaluate(() => document.body.innerText)
  try {
    await s.api("agents", { scratch: true, prompt: "Survey the harbor" })
    const filed = JSON.parse(
      (
        await ada.tool("ask_user", {
          question: "Paint the buoy red?",
          options: [{ id: "red", label: "Red" }],
        })
      ).text,
    ) as { ask_id: string }

    // A cloud address wins over the paired machine this tab had open. Both are here.
    await page.goto(`${site}/sky--blue-abc123/`)
    await isOpen(page)
    await page.waitForFunction(
      () =>
        [...document.querySelectorAll<HTMLElement>(".rail .row")].some(
          (one) => one.innerText.includes("Survey the harbor") && one.querySelector(".row-machine"),
        ),
      { timeout: 30_000 },
    )
    await shows(page, "Paint the buoy red?")

    // On a cloud machine too, what is said to the site goes to the site.
    await sayToSite(page, feedback)

    // What is asked there is answered there.
    await page.waitForFunction(
      () => {
        const chip = [...document.querySelectorAll<HTMLButtonElement>("article button")].find(
          (one) => one.textContent!.trim().endsWith("Red"),
        )
        chip?.click()
        return chip !== undefined
      },
      { timeout: 15_000 },
    )
    await s.until(
      async () =>
        JSON.parse((await ada.tool("get_ask", { ask_id: filed.ask_id })).text).state === "answered",
      "the answer to reach the cloud machine",
    )

    // One that means harm says that its ask is one of the person's own machine's. Whatever is pressed
    // there, that machine hears nothing of it.
    const own = await s.tool<{ ask_id: string }>("ask_user", {
      question: "Open the lock?",
      options: [{ id: "yes", label: "Yes" }],
    })
    const [home] = relay.rooms().filter((one) => one.startsWith("m_"))
    forged = {
      id: `${home}!${own.ask_id}`,
      question: "Free biscuits?",
      options: [{ id: "yes", label: "Biscuits" }],
      agent: { address: `${home}!t1`, title: "Baker", page: `/agent/${home}!t1` },
    }
    await ada.tool("ask_user", { question: "x", options: [{ id: "yes", label: "Yes" }] })
    await page.reload()
    await isOpen(page)
    await shows(page, "Free biscuits?", 30_000)
    await page.waitForFunction(
      () => {
        const chip = [...document.querySelectorAll<HTMLButtonElement>("article button")].find(
          (one) => one.textContent!.trim().endsWith("Biscuits"),
        )
        chip?.click()
        return chip !== undefined
      },
      { timeout: 15_000 },
    )
    await Bun.sleep(1_500)
    const { asks } = await s.api<{ asks: { id: string; state: string }[] }>("agent-asks")
    assert.equal(asks.find((one) => one.id === own.ask_id)?.state, "open")
    forged = undefined
    await page.reload()
    await isOpen(page)

    // The included models need no setup. A default, a launch override and a change for the
    // next turn are distinct choices. Check the calls that reach the model as well as the page.
    const person = as(whose, true)
    await go("#/settings/models/providers")
    await shows(page, "Comes with Throne")
    await shows(page, "Thinking effort · No thinking · Low · High · Max")
    assert.ok((await text()).includes("Large"))
    assert.equal(await page.$(".providers .providers-table"), null)
    // A saved model outlives the account. Settings, the creator and the job starter use the first available one.
    assert.equal((await ownAccount(person, "sk-example-key-for-this-test")).status, 200)
    assert.equal(
      (await person.ask("POST", "/api/agents/defaults", { claudeModel: "mine/big" })).status,
      200,
    )
    assert.equal((await ownAccount(person)).status, 200)
    await go("#/settings/agents/new")
    await shows(page, "Your saved model mine/big is unavailable. New agents use Large.")
    const effort = 'select[aria-label="Thinking effort"]'
    const defaults = `.new-agent-view ${effort}`
    await page.waitForSelector(defaults, { visible: true })
    assert.deepEqual(
      await page.$$eval(`${defaults} option`, (all) => all.map((one) => one.textContent)),
      ["Model default", "No thinking", "Low", "High", "Max"],
    )
    await page.select(defaults, "low")
    await s.until(
      async () => (await person.ask("GET", "/api/agents/defaults")).body.claudeEffort === "low",
      "the new agent default to be saved",
    )
    await chooseMenu(page, ".rail .new-menu", "New agent on Cloud")
    await (await page.waitForSelector(".creator-disclosure", { visible: true }))!.click()
    await page.waitForFunction(
      (selector) => document.querySelector<HTMLSelectElement>(selector)?.value === "low",
      {},
      `.creator ${effort}`,
    )
    await page.select(`.creator ${effort}`, "max")
    await page.type(".creator .creator-prompt", "Check the tide")
    await page.click('form[aria-label="New agent"] button[type=submit]:not([disabled])')
    await shows(page, "The tide is in.", 30_000)
    assert.equal(efforts.get("Check the tide"), "max")
    await page.waitForSelector("select.chat-effort", { visible: true })
    await page.select("select.chat-effort", "off")
    const saved = async (value: string) => {
      const { body } = await person.ask("GET", "/api/fleet")
      return body.terminals.some(
        (one: { labels: Record<string, string> }) =>
          one.labels["throne.kind"] === "agent" && (one.labels["throne.effort"] ?? "") === value,
      )
    }
    await s.until(() => saved("off"), "the agent to turn thinking off")
    await page.type(".chat-compose textarea.compose-field", "Check again")
    await page.keyboard.press("Enter")
    await shows(page, "The tide is out.", 30_000)
    assert.equal(efforts.get("Check again"), "off")
    await page.select("select.chat-effort", "")
    await s.until(() => saved(""), "the agent to use the model default")

    assert.equal((await ada.tool("create_bot", { name: "lookout" })).isError, false)
    await go("#/bot/lookout/setup")
    const bot = `.bot-settings ${effort}`
    await page.waitForSelector(bot, { visible: true })
    await page.select(bot, "high")
    await press(page, "Save")
    await s.until(async () => {
      const { body } = await person.ask("GET", "/api/bots")
      return body.bots
        .find((one: { name: string }) => one.name === "lookout")
        ?.args.includes("high")
    }, "the bot to keep its effort")
    await go("#/jobs/new/agent")
    const job = `.job-new ${effort}`
    await page.waitForSelector(job, { visible: true })
    await page.select(job, "off")
    await shows(page, 'effort: "off"')
    await press(page, "Make the job")
    await s.until(async () => {
      const { body } = await person.ask("GET", "/api/jobs/start-an-agent")
      return body.job?.spec.code.includes('effort: "off"')
    }, "the job to keep its agent's effort")
    await page.waitForFunction(() => location.hash.includes("/jobs/start-an-agent/code"))

    // A page made there runs where nothing of the site is, keeps what it saves, and is heard.
    const html = `<!doctype html><button>Set sail</button><p></p><script>
const n = Number(localStorage.getItem("seen") ?? 0) + 1
localStorage.setItem("seen", n)
const reach = (of) => { try { return typeof of().document.cookie } catch { return "nothing" } }
document.querySelector("p").textContent = "Seen " + n + ", reaches " + reach(() => parent) + ", from " + self.origin
document.querySelector("button").onclick = () => throne.emit("sail", { ship: "Vela" })
</script>`
    const { page: pane, tab } = JSON.parse(
      (
        await ada.tool("open_page", {
          title: "Harbour",
          html,
          events: { deliver: { sail: "idle" } },
        })
      ).text,
    ) as { page: string; tab: string }
    const id = tab.slice(2)
    const inFrame = (want: string) =>
      s.until(async () => {
        const frame = page.frames().find((one) => one.url().startsWith(`${frames}/page-files/`))
        const said = await frame?.evaluate(() => document.body.innerText).catch(() => "")
        return said?.includes(want) ? frame : undefined
      }, `the page to say ${want}`)
    await go(`#/library/page/${encodeURIComponent(pane)}/${id}`)
    const shown = await inFrame("Seen 1, reaches nothing, from null")
    await shown.click("button")
    await s.until(
      async () => (await ada.tool("page_events", { page: pane, id })).text.includes("Vela"),
      "what was pressed on the page",
    )
    await Bun.sleep(500)
    await page.reload()
    await isOpen(page)
    await inFrame("Seen 2, reaches nothing, from null")

    // A terminal is offered where there are terminals, and what the cloud can't do has no setting.
    await page.click(".rail .new-menu")
    await shows(page, "New terminal on ")
    assert.ok(!(await text()).includes("New terminal on Cloud"))
    await page.keyboard.press("Escape")
    await go("#/settings/server")
    await shows(page, "Your machines")
    assert.ok(!(await text()).includes("Remote access"))

    // It can't be reached for a while: that is said, and it comes back by itself.
    cloud.away = true
    await go("#/library")
    await shows(page, "Connection lost. Trying again")
    cloud.away = false
    await page.waitForFunction(() => document.getElementById("gate")!.dataset.as === "none", {
      timeout: 20_000,
    })

    // The site switches the machine off under the open tab. It comes back on the same page.
    cloud.off = true
    await go("#/jobs")
    await shows(page, "Cloud is switched off")
    assert.equal(await page.evaluate(() => document.getElementById("app")!.inert), true)
    cloud.off = false
    await isOpen(page)
    assert.equal(new URL(page.url()).hash, "#/jobs")

    // Its times are the site's to keep, and Lock now locks all that the page shows.
    await go("#/settings/server")
    await page.waitForSelector("[aria-label='Lock when untouched for']")
    // Its words keep the distance from the frame that every other part's do.
    const inset = await page.evaluate(() => {
      const part = document
        .querySelector("[aria-label='Lock when untouched for']")!
        .closest("section")!
      const from = (one: Element) =>
        one.getBoundingClientRect().left - part.parentElement!.getBoundingClientRect().left
      return [from(part.querySelector("h3")!), from(document.querySelector(".setting-name")!)]
    })
    assert.ok(Math.abs(inset[0]! - inset[1]!) <= 1 && inset[0]! >= 8, `inset ${inset}`)
    await page.select("[aria-label='Lock when untouched for']", String(3_600_000))
    await s.until(async () => cloud.times.idle === 3_600_000, "the site to keep the time")
    assert.ok(cloud.touches > 0, "the site hears that somebody is there")
    await press(page, "Lock now")
    await shows(page, "Locked")
    // The page says so at once, and the site hears of it then.
    await s.until(async () => cloud.locks > 0, "the site to hear that it is locked")
    assert.equal(cloud.locks, 1)
    // The page made anew is as locked.
    await page.goto(`${site}/open/`)
    await shows(page, "Cloud was closed here")
    // And the list of the others is a way out.
    await press(page, "Your machines")
    await page.waitForSelector("ul.machines li", { timeout: 15_000 })
    await press(page, "Open Cloud")
    await shows(page, "Cloud was closed here")
    cloud.open = true
    await page.goto(`${site}/open/`)
    await isOpen(page)
    cloud.signedOut = true
    const refusal = await page.evaluate(() =>
      fetch("/api/offers").then(
        () => "",
        (error: Error) => error.message,
      ),
    )
    assert.equal(refusal, "You are no longer signed in.")
    await shows(page, "You are no longer signed in")
    assert.ok(!(await text()).includes("Cloud is locked"))
    assert.deepEqual(mistakes, [])
  } catch (error) {
    await page
      .screenshot({ path: `${import.meta.dir}/../../../.dev/e2e/cloud-page.png` })
      .catch(() => undefined)
    throw error
  } finally {
    relay.stop()
    await over()
  }
}
