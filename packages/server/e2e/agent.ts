import assert from "node:assert/strict"
import { mkdir, readdir, readFile, readlink, rm, writeFile } from "node:fs/promises"
import { voice } from "./voice.ts"
import { expect } from "bun:test"
import { mcpHeaders, modernParams, type Parked } from "@throne/protocol"
import type { AgentAskView } from "../src/agent-asks.ts"
import {
  askEvent,
  askEvents,
  chooseMenu,
  installCli,
  installThrone,
  throne,
  type System,
} from "./system.ts"

export async function run(s: System) {
  await installCli(s.home, "agent")
  await installThrone(s.home)
  // Before throne first lists the repositories: it keeps that list a while.
  await makeRepositories(s)
  const { page, base } = s
  const shown = (text: string) =>
    page.waitForFunction((needle) => document.body.innerText.includes(needle), {}, text)
  async function press(selector: string) {
    await page.waitForSelector(selector, { visible: true })
    await page.focus(selector)
    await page.keyboard.press("Enter")
  }
  async function send(text: string) {
    await page.waitForSelector("textarea[data-chat-draft]", { visible: true })
    await page.type("textarea[data-chat-draft]", text)
    await press(".compose-send:not([disabled])")
  }

  // Discover and enumerate the real action table before calling it, without a session.
  for (const method of ["server/discover", "tools/list"]) {
    const params = modernParams({}, { name: "throne-e2e", version: "1" })
    const response = await fetch(`${base}/mcp`, {
      method: "POST",
      headers: mcpHeaders(method, params),
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    })
    assert.equal(response.status, 200)
    assert.equal(response.headers.has("Mcp-Session-Id"), false)
    const { result } = await response.json()
    if (method === "server/discover") assert.deepEqual(result.supportedVersions, ["2026-07-28"])
    else expect(result.tools).toContainEqual(expect.objectContaining({ name: "create_job" }))
  }
  // A job that starts on every change of an agent's ask, and answers what it was given.
  await s.tool("create_job", {
    name: "ask watcher",
    code: `import { Effect } from "effect"\nimport { Script } from "throne"\nexport default Script.make("ask watcher", { run: Effect.succeed })\n`,
  })
  await s.tool("add_trigger", {
    job: "ask watcher",
    kind: "event",
    config: { event: "ask_changed", match: { source: "agent" } },
  })

  await page.goto(`${base}/agents`)
  await press('button[aria-label="New agent"]')
  // A prompt that names no repository starts a Scratch agent, in a new folder.
  const create = 'form[aria-label="New agent"] button[type="submit"]:not([disabled])'
  await page.waitForSelector(create, { visible: true })
  await page.type('textarea[aria-label="Prompt (optional)"]', "Survey the harbor")
  await page.waitForSelector(create)
  // Ctrl+Enter creates from the prompt, which has keys of its own for "@".
  await page.keyboard.down("Control")
  await page.keyboard.press("Enter")
  await page.keyboard.up("Control")
  await page.waitForFunction(() => location.pathname.startsWith("/agent/"))
  await shown("Echo Survey the harbor")
  const address = new URL(page.url()).pathname.split("/")[2]!
  assert.match(address, /^t[0-9a-z]+$/)
  const mic = `${base}/api/mic?t=${address}`
  assert.equal((await fetch(mic)).status, 403)
  assert.equal(
    (await fetch(mic.replace(base, s.bots), { headers: { "x-throne-mic": "1" } })).status,
    404,
  )
  await voice(s, address)
  await send("Report the weather")
  await shown("Echo Report the weather")
  // A wide column in an answer's table leaves the narrow one beside it its whole words.
  await send("TABLE")
  await page.waitForSelector(".chat-stream .prose-table td")
  const cellLines = await page.$$eval(
    ".chat-stream .prose-table :is(th, td):first-child",
    (cells) =>
      cells.map((cell) => {
        const words = document.createRange()
        words.selectNodeContents(cell)
        return new Set([...words.getClientRects()].map((box) => box.top)).size
      }),
  )
  assert.deepEqual(cellLines, [1, 1])

  // What another mod draws at Claude Code's prompt, as the throne mod mirrors it, stands
  // by the Chat's composer: its picture and its words, gone when the mod puts it away.
  const [registered] = await readdir(`${s.home}/.claude/sessions`)
  const petOwner = JSON.parse(
    await readFile(`${s.home}/.claude/sessions/${registered}`, "utf8"),
  ) as { sessionId: string }
  const pet = (tree: unknown) =>
    s.api("mod-panes", {
      session: petOwner.sessionId,
      plugin: "pet",
      requestId: "prompt:BesidePrompt",
      title: "pet",
      slot: "prompt",
      tree,
    })
  const png =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII="
  await pet({
    type: "Box",
    props: { alignItems: "center" },
    children: [
      { type: "Text", props: {}, children: ["Pebble is watching"] },
      {
        type: "Image",
        props: { key: "clip", source: { png }, columns: 8, rows: 4, alt: "Pebble" },
      },
    ],
  })
  await shown("Pebble is watching")
  await page.waitForFunction(() => {
    const picture = document.querySelector<HTMLImageElement>('.prompt-slots img[alt="Pebble"]')
    return picture !== null && picture.naturalWidth > 0 && picture.clientHeight > 0
  })
  // Its animation plays there: each picture the mod swaps in, in the same image.
  const next =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="
  const mirrored = await s.api<{ watched: boolean }>("mod-frames", {
    session: petOwner.sessionId,
    plugin: "pet",
    requestId: "prompt:BesidePrompt",
    key: "clip",
    png: next,
  })
  assert.equal(mirrored.watched, true)
  await page.waitForFunction(
    (png) => document.querySelector<HTMLImageElement>(".prompt-slots img")?.src.endsWith(png),
    {},
    next,
  )
  // The composer offers the session's own commands, a plugin's among them.
  await s.api("mod-commands", {
    session: petOwner.sessionId,
    commands: [{ name: "pet", description: "Pick a companion", source: "plugin" }],
  })
  await page.type("textarea[data-chat-draft]", "/pe")
  await page.waitForSelector('xpath///button[@role="option" and contains(.,"/pet")]')
  await page.click('xpath///button[@role="option" and contains(.,"/pet")]')
  await page.type("textarea[data-chat-draft]", "list")
  await press(".compose-send:not([disabled])")
  // Its whole answer is in sight, and the reply before it is not folded away.
  await shown("2  Fern")
  await shown("Echo Report the weather")
  assert.equal((await page.$$(".chat-command")).length, 2)
  assert.equal(await page.$(".chat-rollup"), null)
  await pet(null)
  await page.waitForFunction(() => !document.body.innerText.includes("Pebble is watching"))

  // "@" offers what a message can name, filtered as it is typed. The box shows names;
  // the session gets Claude Code's own agent mention for a model and a link for the rest.
  await s.tool("set_subagent", { name: "tide-reader", model: "harbor/tide-1" })
  const field = "textarea[data-chat-draft]"
  const { core } = await s.api<{ core: string }>("fleet")
  const drafted = () => page.$eval(field, (node) => (node as HTMLTextAreaElement).value)
  await page.type(field, "Have @tide")
  await page.waitForSelector('.mention-item[aria-selected="true"]::-p-text(tide-reader)')
  await page.keyboard.press("Enter")
  await page.waitForFunction(() => !document.querySelector(".mention-list"))
  assert.equal(await drafted(), "Have @tide-reader ")
  // The chip lies on the field's own words: both wrap and measure alike.
  await page.waitForSelector(".compose-chips .mention::-p-text(tide-reader)")
  // One Backspace at its end takes the whole mention; put away, the list leaves Enter alone.
  await page.keyboard.press("Backspace")
  await page.keyboard.press("Backspace")
  await page.waitForFunction(
    (at) => document.querySelector<HTMLTextAreaElement>(at)!.value === "Have ",
    {},
    field,
  )
  await page.keyboard.type("@tide")
  await page.waitForSelector(".mention-item")
  await page.keyboard.press("Tab")
  await page.keyboard.type(`review it on @${core}`)
  await page.click(`xpath///button[@role="option" and contains(.,"This machine")]`)
  await page.waitForFunction(() => !document.querySelector(".mention-list"))
  assert.equal(await drafted(), `Have @tide-reader review it on @${core} `)
  await press(".compose-send:not([disabled])")
  await page.waitForSelector(".chat-user .mention::-p-text(tide-reader)")
  await page.waitForSelector(`.chat-user .mention::-p-text(${core})`)
  await shown(`Echo Have @agent-throne:tide-reader review it on ${core}`)
  await s.tool("delete_subagent", { name: "tide-reader" })

  // The link a tool gives is at the public host name, and its path is this agent's page.
  const publicName = (value: string) =>
    s.api("server-settings/access", { settings: { THRONE_PUBLIC_HOSTNAME: value } }, "PUT")
  await publicName("throne.example.test")
  const { url } = await s.tool<{ url: string }>("get_agent", { agent: address })
  assert.equal(url, `https://throne.example.test/agent/${address}`)
  await page.goto(`${base}/agents`)
  await page.goto(base + new URL(url).pathname)
  await shown("Echo Report the weather")
  await publicName("")

  // On a phone the message box's one line is level with its Attach, a mention in it or not, as at a desk.
  const desktop = page.viewport()
  await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true })
  await shown("Echo Report the weather")
  const level = (tall: number) =>
    page.waitForFunction(
      (at, tall) => {
        const words = document.querySelector(at)!
        const attach = document.querySelector(".compose-box .attach")!.getBoundingClientRect()
        const style = getComputedStyle(words)
        const line =
          words.getBoundingClientRect().top +
          parseFloat(style.paddingTop) +
          parseFloat(style.lineHeight) / 2
        return attach.height === tall && Math.abs(line - (attach.top + attach.height / 2)) < 0.6
      },
      {},
      field,
      tall,
    )
  await level(36)
  await page.type(field, `@${core}`)
  await page.waitForSelector(".mention-item")
  await page.keyboard.press("Enter")
  await page.waitForSelector(".compose-chips .mention")
  await level(36)
  await page.keyboard.press("Backspace")
  await page.keyboard.press("Backspace")
  await page.waitForFunction(
    (at) => document.querySelector<HTMLTextAreaElement>(at)!.value === "",
    {},
    field,
  )
  await page.setViewport(desktop)
  await shown("Echo Report the weather")
  await level(28)

  // The folded sidebar reaches an agent and a place through its icons' menus:
  // under the pointer, and from the keyboard.
  await page.goto(`${base}/now`)
  await press(".rail-toggle")
  await page.waitForSelector(".rail-strip")
  // The fold is throne's: a page read afresh comes up folded.
  await s.until(
    async () => (await s.api<{ railFolded?: boolean }>("ui-state")).railFolded,
    "the fold kept",
  )
  await page.reload()
  await page.waitForSelector(".rail-strip")
  await page.hover('.strip-menu[data-section="agents"]')
  // A row's eye peeks from the menu, which stays open with the peek to its right.
  const eye = `.strip-menu-popup .row-peek[href="/agent/${address}"]`
  await page.waitForSelector(eye, { visible: true })
  await page.hover(eye)
  await page.waitForSelector(".peek .peek-body", { visible: true })
  await Bun.sleep(600)
  const [menuRight, peekLeft] = await page.evaluate(() => [
    document.querySelector(".strip-menu-popup")!.getBoundingClientRect().right,
    document.querySelector(".peek")!.getBoundingClientRect().left,
  ])
  assert.ok(peekLeft! >= menuRight!, `the peek (${peekLeft}) is beside the menu (${menuRight})`)
  // Into the peek: the menu it came from stays, and the way back to its eyes with it.
  await page.hover(".peek .peek-title")
  await Bun.sleep(600)
  await page.waitForSelector(eye, { visible: true })
  await page.hover(eye)
  await page.mouse.move(1000, 5)
  await page.waitForFunction(() => !document.querySelector(".peek"))
  await page.hover('.strip-menu[data-section="agents"]')
  const row = await page.waitForSelector(`.menu a[href="/agent/${address}"]`, { visible: true })
  await row!.click()
  await page.waitForFunction((at) => location.pathname === at, {}, `/agent/${address}`)
  await page.focus('.strip-menu[data-section="places"]')
  await page.keyboard.press("Enter")
  await page.waitForSelector('.menu a[href="/library"][data-highlighted]', { visible: true })
  await page.keyboard.press("Enter")
  await page.waitForFunction(() => location.pathname === "/library")
  await press(".rail-toggle")
  await page.waitForSelector(".rail .jump")
  await press(".rail .jump")
  await page.waitForSelector(".palette-field", { visible: true })
  await page.keyboard.press("Escape")
  await page.goto(`${base}/agent/${address}`)
  await shown("Echo Report the weather")

  // A permission prompt in the agent's terminal is an ask in the Inbox.
  async function permit(command: string) {
    await send(`PERMIT: ${command}`)
    return s.until(async () => {
      const { asks } = await s.api<{ asks: AgentAskView[] }>("agent-asks")
      return asks.find(
        (one) => one.agent.address === address && one.question === `Allow Bash: ${command}?`,
      )
    }, "the permission prompt's ask")
  }
  // Allowed from the Inbox: throne presses Yes in the terminal.
  const allowed = await permit("rm -rf harbor-cache")
  expect(allowed).toMatchObject({
    agent: { source: "hook" },
    options: [{ id: "allow" }, { id: "deny" }],
  })
  await press('button.inbox-button[aria-label*="need you"]')
  await page.waitForSelector(".inbox-slide button::-p-text(Yes, allow once)")
  await page.keyboard.press("y")
  await page.waitForSelector(".inbox-empty")
  await press(".inbox-close")
  await shown("Allowed rm -rf harbor-cache")
  // Still asked once throne restarts under it, and denied from the Inbox: throne presses No.
  const kept = await permit("rm -rf harbor-tmp")
  await s.restart()
  await page.goto(`${base}/agent/${address}`)
  await Bun.sleep(4000)
  const { asks: after } = await s.api<{ asks: AgentAskView[] }>("agent-asks")
  assert.deepEqual(
    after.filter((one) => one.agent.address === address).map((one) => one.id),
    [kept.id],
  )
  await press('button.inbox-button[aria-label*="need you"]')
  await page.waitForSelector(".inbox-slide button::-p-text(Yes, allow once)")
  await page.keyboard.press("d")
  await page.waitForSelector(".inbox-empty")
  await press(".inbox-close")
  await shown("Denied rm -rf harbor-tmp")
  // Answered in the terminal: the ask leaves the Inbox.
  const declined = await permit("rm -rf harbor-logs")
  await Bun.$`hc keys ${address} 2`.env(s.env).quiet()
  await shown("Denied rm -rf harbor-logs")
  await s.until(async () => {
    const { asks } = await s.api<{ asks: AgentAskView[] }>("agent-asks?state=closed")
    return asks.find((one) => one.id === declined.id && one.state === "withdrawn")
  }, "the prompt's ask withdrawn once the terminal answered it")
  const { asks: still } = await s.api<{ asks: AgentAskView[] }>("agent-asks")
  assert.equal(
    still.some((one) => one.agent.address === address),
    false,
  )

  // `ASK:` files with `throne-ask`, `THRONE ASK:` with `throne ask`.
  async function ask(question: string, prefix = "ASK") {
    await send(`${prefix}: ${question}`)
    return s.until(async () => {
      const { asks } = await s.api<{ asks: AgentAskView[] }>("agent-asks")
      return asks.find((one) => one.question === question && one.agent.address === address)
    }, "question from this agent")
  }
  async function answer(key: "y" | "d") {
    await press('button.inbox-button[aria-label*="need you"]')
    await page.waitForSelector(".inbox-slide button::-p-text(Alpha)")
    await page.keyboard.press(key)
    await page.waitForSelector(".inbox-empty")
    await press(".inbox-close")
  }

  // The first answer must arrive on the PTY. A waiting Monitor consumes its
  // answer instead of also pushing it, so exercise that with a separate ask.
  const pushed = await ask("Which deployment lane should I use?")
  // Minimized in the Chat, it is still so after a reload, on throne's word; expanded, it is whole again.
  const offered = (shown: boolean) =>
    page.waitForFunction(
      (want) => {
        const card = document.querySelector<HTMLElement>(".chat-ask")
        return card !== null && card.innerText.includes("Alpha") === want
      },
      {},
      shown,
    )
  const minimized = async () =>
    (await s.api<{ minimizedAsks?: Record<string, boolean> }>("ui-state")).minimizedAsks?.[
      pushed.id
    ] === true
  // The pane beside shows the ask in the Chat's place until it shows its Files.
  await press('button[role="tab"][title^="Files"]')
  // Its Files close and stay closed over a reload; + brings them back, after the Asks.
  await press('.pane-tab-close[aria-label="Close Files"]')
  await page.waitForSelector('.pane-tablist > [data-tab="files"]', { hidden: true })
  await s.until(
    async () =>
      Object.values(
        (await s.api<{ panes?: Record<string, { filesClosed?: boolean }> }>("ui-state")).panes ??
          {},
      ).some((pane) => pane.filesClosed === true),
    "throne keeping the Files closed",
  )
  await page.reload()
  await page.waitForSelector('.pane-add[aria-label="New tab"]', { visible: true })
  assert.equal(await page.$('.pane-tablist > [data-tab="files"]'), null)
  await press(".pane-add")
  await press('xpath///*[@role="menuitem"][normalize-space()="Files"]')
  await page.waitForSelector('.pane-tablist > [data-tab="asks"] + [data-tab="files"]', {
    visible: true,
  })
  await offered(true)
  await press('.chat-ask .ask-minimize[aria-expanded="true"]')
  await offered(false)
  await s.until(minimized, "throne keeping the ask minimized")
  await page.reload()
  await offered(false)
  await press('.chat-ask .ask-minimize[aria-expanded="false"]')
  await offered(true)
  await s.until(async () => !(await minimized()), "throne keeping the ask expanded")
  await press('button[role="tab"][title*="open ask"]')
  await answer("y")
  const receipt = `Acknowledged: [throne inbox] ${pushed.id} answered alpha Alpha`
  await shown(receipt)
  const { asks } = await s.api<{ asks: AgentAskView[] }>("agent-asks?state=closed")
  assert.equal(asks.find((one) => one.id === pushed.id)?.answer?.choice, "alpha")
  // `throne-ask-wait`, the link's name, prints the same line for a settled ask.
  const waited = await throne(s, ["throne-ask-wait", pushed.id])
  assert.equal(waited.code, 0)
  assert.equal(waited.out, `${pushed.id} answered alpha Alpha\n`)

  // A pull: `throne ask wait` prints the line once the person answers, and exits.
  const pulled = await ask("Which lane should I reserve?", "THRONE ASK")
  const waitUrl = `${base}/api/agent-asks/${pulled.id}/wait`
  assert.equal((await fetch(`${waitUrl}?timeout=0`)).status, 204)
  const [delivered] = await Promise.all([
    throne(s, ["throne", "ask", "wait", pulled.id]),
    answer("d"),
  ])
  assert.equal(delivered.code, 0)
  assert.equal(delivered.out, `${pulled.id} answered beta Beta\n`)
  // The agent reads it as it stands, as its own terminal.
  const status = await throne(s, ["throne", "ask", "get", pulled.id], { HC_TERMINAL_ID: address })
  expect(JSON.parse(status.out)).toMatchObject({ state: "answered", choice: "beta", text: "Beta" })
  const others = await throne(s, ["throne-ask", "get", pulled.id], { HC_TERMINAL_ID: "t0" })
  assert.equal(others.code, 1)
  expect(JSON.parse(others.out)).toEqual({ error: "you have no ask with that id" })

  // `throne mcp`: this throne's own tools as a command line, its answers JSON.
  const tools = await throne(s, ["throne", "mcp", "--compact"])
  assert.equal(tools.code, 0, tools.err)
  expect(JSON.parse(tools.out)).toEqual(expect.arrayContaining(["create-job", "list-runs"]))
  const help = await throne(s, ["throne", "mcp", "get-job", "--help"])
  expect(help.out).toContain("--job str (required)")
  const job = await throne(s, [
    "throne",
    "mcp",
    "--url",
    `${base}/mcp`,
    "get-job",
    "--job",
    "ask watcher",
  ])
  assert.equal(job.code, 0, job.err)
  expect(JSON.parse(job.out)).toMatchObject({ job: { name: "ask watcher" } })
  const missing = await throne(s, ["throne", "mcp", "get-job", "--job", "no such job"])
  assert.equal(missing.code, 1)
  expect(missing.err).toContain("throne mcp:")

  // omp's radio labels can include the entire explanation, not just a title.
  const label = `Use the native workspace. ${"Keep shared mail and calendar together. ".repeat(5)}Include booking.`
  const headers = { "x-throne-terminal": address, "content-type": "application/json" }
  const mine = `${base}/api/agent-asks/mine`
  const filed = await fetch(mine, {
    method: "POST",
    headers,
    body: JSON.stringify({
      source: "hook",
      question: "Which scope?",
      options: [
        { id: "o0", label },
        { id: "o1", label: "Mail only" },
      ],
    }),
  })
  assert.equal(filed.status, 201)
  const { ask_id } = (await filed.json()) as { ask_id: string }
  await press('button.inbox-button[aria-label*="need you"]')
  await page.waitForSelector(".inbox-slide button::-p-text(Mail only)", { visible: true })
  await page.waitForSelector(".inbox-slide button::-p-text(Include booking.)", { visible: true })
  await page.keyboard.press("y")
  await page.waitForSelector(".inbox-empty")
  await press(".inbox-close")
  await askEvent(s.home, ask_id, "answered")
  const result = await fetch(`${mine}/${ask_id}`, { headers: { "x-throne-terminal": address } })
  expect(await result.json()).toMatchObject({ state: "answered", choice: "o0", text: label })

  // A dialog of several questions (omp's form, Claude Code's AskUserQuestion)
  // is one card: a choice is held, not sent, and one Submit sends every
  // answer once each question has one.
  const fileQuestion = async (index: number, question: string, options: object[]) => {
    const made = await fetch(mine, {
      method: "POST",
      headers,
      body: JSON.stringify({
        source: "hook",
        question,
        options,
        allow_other: true,
        dedupe_key: `omp:${index}:call-dialog`,
        group: { key: "omp:call-dialog", index, size: 2 },
      }),
    })
    assert.equal(made.status, 201)
    return ((await made.json()) as { ask_id: string }).ask_id
  }
  // The first is long: on Now its card stays within 60% of the screen, so it
  // never pushes what follows out of sight.
  const long = `Which vaults should throne sync?${" Every vault has its own owner.".repeat(100)}`
  const vaults = await fileQuestion(0, long, [
    { id: "o0", label: "titan + Agents" },
    { id: "o1", label: "titan only" },
  ])
  const writes = await fileQuestion(1, "When a secret changes, what happens in 1Password?", [
    { id: "o0", label: "Write to 1Password" },
    { id: "o1", label: "Write, but ask first" },
  ])
  const stateOf = async (id: string) =>
    ((await (await fetch(`${mine}/${id}`, { headers })).json()) as { state: string }).state
  const now = await page.browser().newPage()
  // An address throne has no page for, as an old bookmark may be, opens Now.
  await now.goto(new URL("/plan/tasks", page.url()).href)
  await now.waitForFunction(() => location.pathname === "/now")
  await now.waitForSelector(".cards-slide button::-p-text(Write, but ask first)")
  assert.ok(
    await now.$eval(
      ".cards-viewport",
      (el) => el.getBoundingClientRect().height <= innerHeight * 0.6,
    ),
  )
  await now.close()
  // The Inbox takes the focus a frame after it opens. With frames held back, as
  // on a loaded machine, a field focused before that frame keeps it: what is
  // being typed does not move to another button.
  await page.evaluate(() => {
    const frame = window.requestAnimationFrame.bind(window)
    Object.assign(window, { frame })
    window.requestAnimationFrame = (run) =>
      frame(() => setTimeout(() => run(performance.now()), 500))
  })
  await press('button.inbox-button[aria-label*="need you"]')
  await page.waitForSelector(".inbox-slide button::-p-text(Write, but ask first)", {
    visible: true,
  })
  const words = `.inbox-slide [data-group-ask="${writes}"] textarea`
  await page.focus(words)
  await page.evaluate(
    () =>
      new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
  )
  assert.equal(await page.$eval(words, (el) => el === document.activeElement), true)
  await page.evaluate(() => {
    window.requestAnimationFrame = (
      window as unknown as { frame: typeof requestAnimationFrame }
    ).frame
  })
  await page.focus(".inbox-close")
  // Both questions on one card, so one slide.
  assert.equal(await page.$$eval(".inbox-slide", (all) => all.length), 1)
  // The card's number keys pick for its first question still without an answer.
  await page.keyboard.press("2")
  // The choice is held (pressed), and Submit waits for the other question.
  await page.waitForFunction(() =>
    [...document.querySelectorAll('.inbox-slide button[aria-pressed="true"]')].some((one) =>
      one.textContent?.includes("titan only"),
    ),
  )
  assert.equal(await page.$eval(".inbox-slide button.ask-submit", (b) => b.disabled), true)
  // The first answer alone reaches nobody.
  assert.equal(await stateOf(vaults), "open")
  await page.type(`.inbox-slide [data-group-ask="${writes}"] textarea`, "only the Agents vault")
  await page.waitForSelector(".inbox-slide button.ask-submit:not([disabled])")
  await page.$eval(".inbox-slide button.ask-submit", (b) => b.click())
  await page.waitForSelector(".inbox-empty")
  await press(".inbox-close")
  // The cards go as Submit is pressed; throne has the answers a request later.
  await s.until(async () => (await stateOf(vaults)) === "answered", "the dialog's answers")
  expect(await (await fetch(`${mine}/${vaults}`, { headers })).json()).toMatchObject({
    state: "answered",
    choice: "o1",
    text: "titan only",
  })
  expect(await (await fetch(`${mine}/${writes}`, { headers })).json()).toMatchObject({
    state: "answered",
    choice: null,
    text: "only the Agents vault",
  })

  // Filed through the person's connector, a call names no terminal, only the
  // session the mod adds: the ask still opens beside the agent running it, and
  // an answer given there is typed into its terminal.
  const sessions = `${s.home}/.claude/sessions`
  const [record, ...extra] = await readdir(sessions)
  assert.deepEqual(extra, [])
  const { sessionId } = JSON.parse(await readFile(`${sessions}/${record}`, "utf8"))
  const connected = await s.tool<{ ask_id: string; delivery: string }>("ask_user", {
    question: "Which pier should I build?",
    options: [{ id: "north", label: "North pier" }],
    session: { id: sessionId, title: "Claude Code in harbor" },
  })
  assert.equal(connected.delivery, "push")
  const beside = `[data-pane-ask="${connected.ask_id}"]`
  await press(`${beside} .card-choices button`)
  await shown(`Acknowledged: [throne inbox] ${connected.ask_id} answered north North pier`)

  // A service asks on the agent's behalf (mailcal's approval): the agent sees
  // it waiting, the sweep for gone agents leaves it, and the answer is typed
  // into the agent's terminal.
  const service = {
    "content-type": "application/json",
    "x-throne-session": "mailcal-service",
    "x-throne-title": "mailcal",
    "x-throne-for-terminal": address,
  }
  const sent = await fetch(mine, {
    method: "POST",
    headers: service,
    body: JSON.stringify({
      question: "Send the harbor email?",
      options: [{ id: "send", label: "Send" }],
    }),
  })
  assert.equal(sent.status, 201)
  const approval = ((await sent.json()) as { ask_id: string }).ask_id
  const waiting = await fetch(`${mine}?state=open`, { headers: { "x-throne-terminal": address } })
  expect(await waiting.json()).toMatchObject({
    asks: [{ ask_id: approval, filed_by: "mailcal" }],
  })
  await press(`[data-pane-ask="${approval}"] .card-choices button`)
  await shown(`Acknowledged: [throne inbox] ${approval} answered send Send`)

  // The person dismisses another without answering.
  const dropped = await ask("Should I repaint the harbor shed?")
  await press('button.inbox-button[aria-label*="need you"]')
  await page.waitForSelector(".inbox-slide button::-p-text(Alpha)", { visible: true })
  // A newer ask goes in ahead of it, and the card being read stays on screen: x dismisses that one.
  const onScreen = (words: string, counter: string) =>
    page.waitForFunction(
      (words, counter) => {
        const strip = document.querySelector(".inbox-slide")!.getBoundingClientRect()
        const card = document.querySelector('.inbox-slide [role="group"]:not([inert])')
        return (
          document.querySelector(".inbox-counter")?.textContent === counter &&
          card?.textContent?.includes(words) === true &&
          Math.abs(card.getBoundingClientRect().left - strip.left) < 2
        )
      },
      {},
      words,
      counter,
    )
  await onScreen("repaint the harbor shed", "1 of 1")
  const newer = await fetch(mine, {
    method: "POST",
    headers: service,
    body: JSON.stringify({ question: "Grease the harbor crane?" }),
  })
  assert.equal(newer.status, 201)
  const { ask_id: newest } = (await newer.json()) as { ask_id: string }
  await onScreen("repaint the harbor shed", "2 of 2")
  const { items } = await s.tool<{ items: Array<{ ask_id?: string }> }>("inbox", {})
  assert.deepEqual(
    items.map((one) => one.ask_id),
    [newest, dropped.id],
  )
  // Opened afresh, it starts at the newest.
  await press(".inbox-close")
  await press('button.inbox-button[aria-label*="need you"]')
  await onScreen("Grease the harbor crane", "1 of 2")
  await page.keyboard.press("ArrowRight")
  await onScreen("repaint the harbor shed", "2 of 2")
  await page.keyboard.press("x")
  await onScreen("Grease the harbor crane", "1 of 1")
  await page.keyboard.press("x")
  await page.waitForSelector(".inbox-empty")
  await press(".inbox-close")

  // Each change is a line in the ask event log, as the person made it.
  const asker = { agent: address, title: pushed.agent.title }
  const options = [
    { id: "alpha", label: "Alpha" },
    { id: "beta", label: "Beta" },
  ]
  expect(await askEvent(s.home, pushed.id, "raised")).toMatchObject({
    event_id: expect.stringMatching(new RegExp(`^${pushed.id}\\.r1\\.raised\\.\\d+$`)),
    source: "agent",
    asker,
    question: "Which deployment lane should I use?",
    options,
    allow_other: true,
    state: "open",
    revision: 1,
  })
  expect(await askEvent(s.home, pushed.id, "answered")).toMatchObject({
    source: "agent",
    state: "answered",
    answer: { choice: "alpha", label: "Alpha" },
    settled_by: "person",
  })
  expect(await askEvent(s.home, pulled.id, "answered")).toMatchObject({
    answer: { choice: "beta", label: "Beta" },
    settled_by: "person",
  })
  expect(await askEvent(s.home, dropped.id, "dismissed")).toMatchObject({
    source: "agent",
    asker,
    question: "Should I repaint the harbor shed?",
    state: "dismissed",
    settled_by: "person",
  })

  // Each change also started the ask watcher once, with the change as its input.
  type Seen = {
    ask_id: string
    kind: string
    source: string
    ask: { question: string; answer?: unknown }
  }
  // What is asked meanwhile is another change: both are counted until they agree.
  let lines = await askEvents(s.home)
  const watched = await s.until(async () => {
    const { runs } = await s.tool<{ runs: Array<{ id: string; status: string }> }>("list_runs", {
      job: "ask watcher",
    })
    lines = await askEvents(s.home)
    if (runs.length !== lines.length || runs.some((one) => one.status !== "succeeded"))
      return undefined
    return Promise.all(
      runs.map(async (one) => (await s.tool<{ output: Seen }>("get_run", { run: one.id })).output),
    )
  }, "a watcher run for every ask change")
  assert.equal(watched.length, lines.length)
  assert.equal(new Set(lines.map((one) => one.event_id)).size, lines.length)
  const change = (id: string, kind: string) =>
    watched.find((one) => one.ask_id === id && one.kind === kind)
  expect(change(pushed.id, "raised")).toMatchObject({
    source: "agent",
    ask: { question: "Which deployment lane should I use?" },
  })
  expect(change(pushed.id, "answered")?.ask.answer).toEqual({ choice: "alpha", label: "Alpha" })
  expect(change(dropped.id, "dismissed")).toMatchObject({ source: "agent" })

  // Closed with ctrl+c and started again by hand in the shell it leaves, the
  // session has throne's mod (and so ask_user) again.
  await Bun.$`hc keys ${address} ctrl+c`.env(s.env).quiet()
  const running = (program: string, where = address) =>
    s.until(async () => {
      const { terminals } = await s.api<{
        terminals: Array<{ address: string; program: string; status: unknown }>
      }>("fleet")
      const one = terminals.find((each) => each.address === where)
      return one?.program === program && (program === "bash") === (one.status === null)
    }, `${program} in the agent's terminal`)
  await running("bash")
  await Bun.$`hc send ${address} ${"claude -c --model sonnet"}`.env(s.env).quiet()
  await running("claude")
  // Leaving Claude for the shell can keep this page in Terminal after resume.
  await press('.mode-toggle button[aria-label="Chat"]')
  await send("Which mod?")
  await shown("Mod --plugin-dir=")

  // An agent on a profile leaves a shell where `claude` is on that profile still, and any
  // other program (omp reads ANTHROPIC_BASE_URL too) is not.
  await s.tool("set_profile", {
    name: "elsewhere",
    baseUrl: "http://127.0.0.1:9/elsewhere",
    model: "example-model",
    env: { ANTHROPIC_API_KEY: "example-key" },
  })
  const profiled = await s.tool<{ address: string }>("create_agent", {
    scratch: true,
    profile: "elsewhere",
    prompt: "Which endpoint?",
  })
  const says = (text: string) =>
    s.until(
      async () =>
        (await Bun.$`hc read ${profiled.address}`.env(s.env).quiet().text()).includes(text) ||
        undefined,
      `${text} in the terminal of the agent on a profile`,
    )
  await says("Endpoint http://127.0.0.1:9/elsewhere for example-model")
  await Bun.$`hc keys ${profiled.address} ctrl+c`.env(s.env).quiet()
  await running("bash", profiled.address)
  await Bun.$`hc send ${profiled.address} ${'echo "others get ${ANTHROPIC_BASE_URL-Anthropic} ${ANTHROPIC_API_KEY-keyless}"'}`
    .env(s.env)
    .quiet()
  await says("others get Anthropic keyless")
  await Bun.$`hc send ${profiled.address} ${"clear; claude 'Which endpoint?'"}`.env(s.env).quiet()
  await running("claude", profiled.address)
  await says("Endpoint http://127.0.0.1:9/elsewhere for example-model")
  await s.tool("delete_agent", { agent: profiled.address })
  await s.tool("delete_profile", { name: "elsewhere" })

  // open_page refuses what isn't there, a file or a folder, and keeps no tab for it.
  const sketch = `${s.home}/sketch`
  const site = `${sketch}/site`
  const openPage = (path: string) =>
    s.tool<{ warning?: string }>("open_page", { path, terminal: address })
  for (const path of [`${sketch}/report.html`, site])
    await assert.rejects(openPage(path), /no file or folder/)
  const visible = ".pane-page:not(.hidden)"
  assert.equal(await page.$(".page-frame"), null)
  const drawn = (text: string) =>
    s.until(async () => {
      const frame = await (await page.$(`${visible} iframe.page-frame`))?.contentFrame()
      return frame
        ?.evaluate((needle) => document.body.innerText.includes(needle), text)
        .catch(() => false)
    }, `${text} in the page's frame`)
  await mkdir(site, { recursive: true })
  await writeFile(`${site}/index.html`, "<h1>Harbor sketch</h1>")
  assert.equal((await openPage(site)).warning, undefined)
  await drawn("Harbor sketch")
  // A rebuild takes the folder away for a moment: the tab comes back by itself,
  // and opening it meanwhile says nothing is there.
  await rm(site, { recursive: true })
  await page.waitForSelector(`${visible} .page-missing`, { visible: true })
  assert.match((await openPage(site)).warning ?? "", /nothing is at/)
  await mkdir(site)
  await writeFile(`${site}/index.html`, "<h1>Harbor rebuilt</h1>")
  await drawn("Harbor rebuilt")

  // A single file's page loads what sits beside it, by relative path: markup,
  // a stylesheet and its url(), a script, and the images that script swaps in.
  const dot = (fill: string) =>
    `<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><rect width="8" height="8" fill="${fill}"/></svg>`
  await mkdir(`${sketch}/art work`, { recursive: true })
  await writeFile(`${sketch}/art work/idle one.svg`, dot("red"))
  await writeFile(`${sketch}/art work/react.svg`, dot("blue"))
  await writeFile(`${sketch}/art work/look.css`, "body { background: url('react.svg#a') }")
  await writeFile(
    `${sketch}/buddy.js`,
    `const image = document.querySelector("img")
    const background = new Image()
    background.src = getComputedStyle(document.body).backgroundImage.slice(5, -2)
    image.decode().then(() => background.decode()).then(() => {
      document.querySelector("h1").textContent = "Buddy ready"
      image.src = "art%20work/react.svg?frame=2"
      return image.decode()
    }).then(() => { document.querySelector("h1").textContent = "Buddy reacted " + image.naturalWidth })`,
  )
  await writeFile(
    `${sketch}/tide buddy.html`,
    `<!doctype html><link rel="stylesheet" href="art%20work/look.css"><h1>Buddy</h1><img src="art work/idle one.svg"><script src="buddy.js?v=1" defer></script>`,
  )
  await openPage(`${sketch}/tide buddy.html`)
  await drawn("Buddy reacted 8")

  // A page's text can be read in a light and a dark throne, whether or not it
  // names a color scheme: the frame's pixels hold both dark and light ones.
  const contrast = async () => {
    const frame = await page.$(`${visible} iframe.page-frame`)
    if (!frame) return 0
    const png = await frame.screenshot({ encoding: "base64" })
    return page.evaluate(async (data) => {
      const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0))
      const image = await createImageBitmap(new Blob([bytes], { type: "image/png" }))
      const context = new OffscreenCanvas(image.width, image.height).getContext("2d")!
      context.drawImage(image, 0, 0)
      const pixels = context.getImageData(0, 0, image.width, image.height).data
      let low = 255
      let high = 0
      for (let i = 0; i < pixels.length; i += 4) {
        const light = (pixels[i]! + pixels[i + 1]! + pixels[i + 2]!) / 3
        low = Math.min(low, light)
        high = Math.max(high, light)
      }
      return high - low
    }, png)
  }
  const styles = {
    either: "<style>:root { color-scheme: light dark }</style>",
    unnamed: "",
  }
  for (const [name, style] of Object.entries(styles)) {
    await writeFile(`${sketch}/${name}.html`, `<!doctype html>${style}<h1>Tide ${name}</h1>`)
    await openPage(`${sketch}/${name}.html`)
    for (const scheme of ["dark", "light"]) {
      await page.emulateMediaFeatures([{ name: "prefers-color-scheme", value: scheme }])
      await page.waitForFunction(
        (one) => document.documentElement.style.colorScheme.includes(one),
        {},
        scheme,
      )
      await drawn(`Tide ${name}`)
      // The frame stays in throne's scheme: a page's own dark theme is not forced light.
      const framed = `${visible} iframe.page-frame`
      // A light theme says `only light`, so a browser that darkens pages leaves it be.
      assert.ok(
        (await page.$eval(framed, (one) => getComputedStyle(one).colorScheme)).includes(scheme),
      )
      await s.until(async () => (await contrast()) > 128, `readable ${name} page in ${scheme}`)
    }
  }
  await page.emulateMediaFeatures([])

  // Put away, the pane's button has a number for open asks alone: the pages'
  // tabs still there are none.
  const toggle = async () =>
    page.$eval(".pane-toggle", (one) => [one.getAttribute("aria-label"), one.textContent?.trim()])
  await press(".pane-toggle[aria-pressed=true]")
  await page.waitForSelector(".pane-toggle[aria-pressed=false]")
  assert.deepEqual(await toggle(), ["Show the pane", ""])
  await ask("Should I dredge the channel?")
  await page.waitForSelector('.pane-toggle[aria-label="Show the pane, 1 open ask"]')
  assert.deepEqual(await toggle(), ["Show the pane, 1 open ask", "1"])
  await answer("y")
  await page.waitForSelector('.pane-toggle[aria-label="Show the pane"]')
  assert.deepEqual(await toggle(), ["Show the pane", ""])

  // Archived, it leaves nothing serving: not a server out of its terminal's
  // session, not its sandbox, not the tailnet routes to them. Another's stay.
  // isb and tailscale are stood in for: the journey has no incus and no tailnet.
  const folder = (
    await s.api<{ terminals: Array<{ address: string; cwd: string }> }>("fleet")
  ).terminals.find((one) => one.address === address)!.cwd
  const server = Bun.spawn(
    [
      "setsid",
      process.execPath,
      "-e",
      "console.log(Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response('tide') }).port)",
    ],
    { cwd: folder, env: { ...s.env, HC_TERMINAL_ID: address }, stdout: "pipe" },
  )
  const printed = await server.stdout.getReader().read()
  const port = Number(new TextDecoder().decode(printed.value))
  assert.equal(await (await fetch(`http://127.0.0.1:${port}`)).text(), "tide")
  const box = (name: string, source: string, listen: number) => ({
    name,
    status: "Running",
    devices: {
      src: { type: "disk", source },
      web: { type: "proxy", bind: "host", listen: `tcp:127.0.0.1:${listen}` },
    },
  })
  const sandboxes = [box("harbor-dev", folder, 24001), box("other-dev", `${folder}-2`, 24002)]
  const ports = [port, 24001, 24002]
  const serve = {
    TCP: Object.fromEntries(ports.map((one) => [one, { HTTPS: true }])),
    Web: Object.fromEntries(
      ports.map((one) => [
        `titan.example.ts.net:${one}`,
        { Handlers: { "/": { Proxy: `http://127.0.0.1:${one}` } } },
      ]),
    ),
  }
  const calls = `${s.home}/dev-server-calls`
  for (const [name, reads, answer] of [
    ["isb", "ls --json", sandboxes],
    ["tailscale", "serve status --json", serve],
  ] as const) {
    await writeFile(`${s.home}/${name}.json`, JSON.stringify(answer))
    await writeFile(
      `${s.home}/bin/${name}`,
      `#!/bin/sh\nif [ "$*" = "${reads}" ]; then cat "${s.home}/${name}.json"; else echo "${name} $*" >> "${calls}"; fi\n`,
      { mode: 0o755 },
    )
  }

  await chooseMenu(page, ".header-menu", "Archive")
  await server.exited
  await s.until(
    async () => (await readFile(calls, "utf8").catch(() => "")).includes("isb"),
    "the archived agent's sandbox stopped",
  )
  assert.deepEqual((await readFile(calls, "utf8")).trim().split("\n").toSorted(), [
    "isb -q stop harbor-dev",
    ...[`tailscale serve --https=${port} off`, "tailscale serve --https=24001 off"].toSorted(),
  ])
  const parked = await s.until(async () => {
    const archived = await s.api<{ parked: Parked[] }>("parked")
    return archived.parked.find((one) => one.address === address && one.session)
  }, "original session in Done")
  await page.goto(`${base}/parked/${parked.id}`)
  await shown(receipt)
  await press(".parked-resume")
  await page.waitForFunction(() => location.pathname.startsWith("/agent/"))
  assert.notEqual(new URL(page.url()).pathname.split("/")[2], address)
  await shown(receipt)
  await send("Continue")
  await shown("Remembered Survey the harbor. Received Continue")

  // Deleted, it is not in Done, but its old link still has its conversation and Resume.
  const again = new URL(page.url()).pathname.split("/")[2]!
  await s.tool("delete_agent", { agent: again })
  assert.ok(
    !(await s.api<{ parked: Parked[] }>("parked")).parked.some((one) => one.address === again),
  )
  await page.goto(`${base}/agent/${again}`)
  await page.waitForFunction(() => location.pathname.startsWith("/parked/"))
  await shown(receipt)
  await press(".parked-resume")
  await page.waitForFunction(() => location.pathname.startsWith("/agent/"))
  await shown("Remembered Survey the harbor. Received Continue")

  // Or from a question it asked, by a right click under Done. Deleted as the page's own Delete does.
  await send("ASK: Should I paint the buoy?")
  await page.waitForSelector('button.inbox-button[aria-label*="need you"]')
  await answer("y")
  const painter = new URL(page.url()).pathname.split("/")[2]!
  await s.api("terminals/close", { terminal: painter, folder: "delete" })
  await page.goto(base)
  await chooseMenu(
    page,
    'xpath///nav//*[contains(@class,"row-ask-done") and contains(.,"paint the buoy")]',
    "Resume agent",
    "right",
  )
  await page.waitForFunction(() => location.pathname.startsWith("/agent/"))
  await shown("Remembered Survey the harbor. Received Continue")

  // An already-running omp without the review hook reports only its blocked
  // status. The Inbox reads the plan from that process's open session.
  await writeFile(
    `${s.home}/bin/omp`,
    `#!/bin/sh\nexec "${process.execPath}" "${import.meta.dir}/omp-review.ts" "$@"\n`,
    { mode: 0o755 },
  )
  const review = await s.tool<{ address: string }>("create_agent", {
    scratch: true,
    title: "Harbor review",
    harness: "omp",
    prompt: "Plan the crossing",
  })
  const card = await s.until(async () => {
    const { asks } = await s.api<{ asks: AgentAskView[] }>("agent-asks")
    return asks.find((one) => one.agent.address === review.address)
  }, "legacy omp review in the Inbox")
  expect(card).toMatchObject({
    question: "Approve omp's plan?",
    agent: { terminal_only: true },
    blocking: true,
  })
  await press('button.inbox-button[aria-label*="need you"]')
  await page.waitForSelector(".inbox-slide ::-p-text(Cross the harbor at high tide)", {
    visible: true,
  })
  await press(".inbox-close")
  await page.goto(`${base}/agent/${review.address}`)
  await shown("Cross the harbor at high tide")
  await Bun.$`hc keys ${review.address} Enter`.env(s.env).quiet()
  await s.until(async () => {
    const { asks } = await s.api<{ asks: AgentAskView[] }>("agent-asks?state=closed")
    return asks.find((one) => one.id === card.id && one.state === "withdrawn")
  }, "review closed in the terminal")
  await shown("Crossing at high tide")
  await page.waitForSelector('.chat-context-use[aria-label="Context: 250k of 272k tokens, 92%"]', {
    visible: true,
  })
  // The ring's tip has the exact figures.
  await page.hover(".chat-context-use")
  await page.waitForFunction(() =>
    /^Context · 92% full[\d,]+ of 272,000 tokens$/.test(
      document.querySelector(".tip-popup[data-open]")?.textContent ?? "",
    ),
  )
  const transcript = `terminals/${review.address}/transcript`
  // 201 lines: the final backward page ends just before the approval.
  const latest = await s.api<{ older: string }>(`${transcript}?tail=1`)
  const first = await s.api<{ older: string }>(`${transcript}?before=${latest.older}`)
  const earlier = await s.api<{ records: unknown[]; session: string; cursor: string }>(
    `${transcript}?before=${first.older}`,
  )
  expect(earlier.session).toBe("review")
  expect(earlier.cursor).toBe(first.older)
  expect(earlier.records).toContainEqual(expect.objectContaining({ type: "user" }))
  const unrelated = await s.api<{ records: unknown[] }>(`${transcript}?before=unrelated:10`)
  expect(unrelated.records).toEqual([])
  // A fresh visit cannot rely on the planning session still being in UI state.
  await page.reload()
  await shown("Crossing at high tide")
  await page.waitForSelector(".chat-start, .chat-earlier")
  await page.evaluate(() =>
    document.querySelector<HTMLButtonElement>(".chat-load-earlier")?.click(),
  )
  await page.waitForSelector(".chat-start")
  const conversation = await page.$eval(".chat-scroll", (node) => node.textContent ?? "")
  expect(conversation).toMatch(/Start of conversation.*Plan the crossing.*Crossing at high tide/s)
  expect(conversation).not.toContain("Internal instructions")

  // A click in omp's prompt moves its cursor, though omp takes no mouse.
  await press('.mode-toggle button[aria-label="Terminal"]')
  const promptRow = (text: string) =>
    page.waitForFunction(
      (expected) =>
        Array.from(document.querySelectorAll(".xterm-rows > div")).find((one) =>
          one.textContent?.includes(expected),
        ),
      {},
      text,
    )
  await promptRow("╰─")
  await page.focus(".xterm-helper-textarea")
  await page.keyboard.type("hello brave world")
  const line = await (await promptRow("hello brave world")).asElement()!.boundingBox()
  // The text's right edge is the cursor, 20 cells in.
  const cell = await page.$eval(".xterm-screen", (node) => {
    const cursor = node.querySelector(".xterm-cursor")!.getBoundingClientRect()
    return (cursor.left - node.getBoundingClientRect().left) / 20
  })
  await page.mouse.click(line!.x + cell * 9.5, line!.y + line!.height / 2)
  await page.keyboard.type("X")
  await promptRow("hello Xbrave world")
  await page.mouse.click(line!.x + cell * 40, line!.y + line!.height / 2)
  await page.keyboard.type("!")
  await promptRow("hello Xbrave world!")
  // On another row too.
  await page.mouse.click(line!.x + cell * 9.5, line!.y - line!.height / 2)
  await s.until(
    () =>
      page
        .$eval(".xterm-screen", (node) => {
          const cursor = node.querySelector(".xterm-cursor")!.getBoundingClientRect()
          return Math.round(cursor.left - node.getBoundingClientRect().left)
        })
        .then((left) => Math.round(left / cell) === 9),
    "the cursor on the clicked cell of the row above",
  )
  await page.keyboard.type("X")
  await promptRow("first Xrow")

  await repositories(s)
}

/** Two repositories of one name, beside the app. */
async function makeRepositories(s: System) {
  const git = async (cwd: string, ...argv: Array<string>) => {
    const child = Bun.spawn(
      ["git", "-c", "user.name=e2e", "-c", "user.email=e2e@example.invalid", ...argv],
      { cwd, stdout: "ignore", stderr: "inherit" },
    )
    assert.equal(await child.exited, 0)
  }
  for (const name of ["lib", "old/lib"]) {
    const at = `${s.home}/projects/${name}`
    await mkdir(at, { recursive: true })
    await git(at, "init", "-q")
    await git(at, "commit", "-q", "--allow-empty", "-m", "start")
  }
}

/** A worktree starts from what the remote has, and its agent's page says how far behind it falls. */
async function startsFresh(s: System) {
  const { page, base } = s
  const git = async (cwd: string, ...argv: Array<string>) => {
    const child = Bun.spawn(
      ["git", "-c", "user.name=e2e", "-c", "user.email=e2e@example.invalid", ...argv],
      { cwd, stdout: "pipe", stderr: "inherit" },
    )
    const out = await new Response(child.stdout).text()
    assert.equal(await child.exited, 0)
    return out.trim()
  }
  const origin = `${s.home}/origins/fresh`
  const clone = `${s.home}/projects/fresh`
  const commit = (message: string) => git(origin, "commit", "-q", "--allow-empty", "-m", message)
  await mkdir(origin, { recursive: true })
  await git(origin, "init", "-q", "-b", "main")
  await commit("one")
  await git(s.home, "clone", "-q", origin, clone)
  const local = await git(clone, "rev-parse", "main")
  await commit("two")
  const made = await s.tool<{ address: string; checkout: string }>("create_agent", {
    project: clone,
    prompt: "Start fresh",
  })
  assert.equal(
    await git(made.checkout, "rev-parse", "HEAD"),
    await git(origin, "rev-parse", "main"),
  )
  assert.equal(await git(clone, "rev-parse", "main"), local)
  await commit("three")
  await page.goto(`${base}/agent/${made.address}`)
  await page.waitForFunction(() => document.body.innerText.includes("1 behind origin/main"), {
    timeout: 60_000,
  })
  const branch = await git(made.checkout, "branch", "--show-current")
  await s.tool("delete_agent", { agent: made.address })
  assert.equal(await git(clone, "branch", "--list", branch), "")
}

/** New agent, by the repositories its prompt names: where it works, and what comes with it. */
async function repositories(s: System) {
  const { page, base } = s
  const prompt = 'textarea[aria-label="Prompt (optional)"]'
  // By xpath: puppeteer reads a slash in ::-p-text() as no text at all, which any row has.
  const library =
    'xpath///button[contains(@class,"mention-item") and .//span[normalize-space()="old/lib"]]'
  const written = () => page.$eval(prompt, (node) => (node as HTMLTextAreaElement).value)
  await page.goto(`${base}/agents`)
  await page.waitForSelector('button[aria-label="New agent"]', { visible: true })
  await page.click('button[aria-label="New agent"]')
  await page.waitForSelector(prompt, { visible: true })
  await page.type(prompt, "Port the retry from @lib")
  await page.waitForSelector(library)
  // A row cut short tells all of it on hover.
  await page.hover(library)
  await page.waitForFunction(() =>
    [...document.querySelectorAll<HTMLElement>(".tip-popup")].some(
      (tip) => tip.checkVisibility() && tip.innerText.endsWith("/projects/old/lib"),
    ),
  )
  // Escape puts the list away and leaves the form; the bare name is then asked about.
  await page.keyboard.press("Escape")
  await page.waitForFunction(() => !document.querySelector(".creator .mention-list"))
  await page.waitForSelector(
    'xpath///*[contains(@class,"creator-loose") and contains(.,"2 repositories")]',
  )
  await page.click('xpath///div[contains(@class,"creator-loose")]//button[contains(.,"/old/lib")]')
  await page.waitForSelector(
    'xpath///*[contains(@class,"compose-chips")]//*[contains(concat(" ",@class," ")," mention ") and contains(.,"old/lib")]',
  )
  await page.keyboard.type("into @ap")
  await page.waitForSelector('.creator .mention-item[aria-selected="true"]::-p-text(app)')
  await page.keyboard.press("Enter")
  await page.waitForFunction(() => !document.querySelector(".creator .mention-list"))
  assert.equal(await written(), "Port the retry from @old/lib into @app ")
  // A pasted picture reads "[Image 1]", Backspace takes it whole, and the agent is sent its path.
  const paste = () =>
    page.$eval(prompt, (node) => {
      const data = new DataTransfer()
      data.items.add(new File([new Uint8Array([1])], "shot.png", { type: "image/png" }))
      node.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true }))
    })
  await paste()
  await page.waitForSelector(".creator-image")
  assert.equal(await written(), "Port the retry from @old/lib into @app [Image\u00a01]")
  await page.waitForSelector(".compose-chips .mention-face > .glyph-image", { visible: true })
  await page.keyboard.press("Backspace")
  await page.waitForFunction(() => !document.querySelector(".creator-image"))
  assert.equal(await written(), "Port the retry from @old/lib into @app ")
  await paste()
  await page.waitForSelector(".creator-image")
  assert.equal(await written(), "Port the retry from @old/lib into @app [Image\u00a02]")
  // Put away and opened again, the draft has it still.
  await page.keyboard.press("Escape")
  await page.waitForFunction(() => !document.querySelector(".creator"))
  await page.click('button[aria-label="New agent"]')
  await page.waitForSelector(".creator-image")
  assert.equal(await written(), "Port the retry from @old/lib into @app [Image\u00a01]")
  // The chips lie on the field's own words: the same box, wrapped the same.
  const boxes = await page.evaluate(() =>
    [".creator-words textarea", ".creator-words .compose-chips"].map((one) => {
      const node = document.querySelector<HTMLElement>(one)!
      const style = getComputedStyle(node)
      const { x, y, width } = node.getBoundingClientRect()
      return [
        x,
        y,
        width,
        style.font,
        style.wordSpacing,
        style.paddingLeft,
        style.paddingTop,
        style.borderLeftWidth,
      ]
    }),
  )
  assert.deepEqual(boxes[1], boxes[0])
  // A chip is given its air by its own edges: the words keep an ordinary space.
  assert.equal(boxes[0]![4], "0px")
  // Two repositories: it works in a new folder that links to its own worktree of each.
  // No decision model or naming endpoint is set up here, and Create needs neither.
  await page.waitForFunction(() =>
    document
      .querySelector<HTMLElement>(".creator-summary")
      ?.innerText.includes("a new folder, with a worktree each of old/lib and app"),
  )
  await page.click('form[aria-label="New agent"] button[type="submit"]:not([disabled])')
  await page.waitForFunction(() => location.pathname.startsWith("/agent/"))
  const address = new URL(page.url()).pathname.split("/")[2]!
  const made = async (repo: string) =>
    (await readdir(`${s.home}/checkouts/${repo}`).catch(() => [])) as Array<string>
  const [name] = await made("lib")
  assert.ok(name)
  assert.deepEqual([await made("app"), await made("lib")], [[name], [name]])
  const folder = `${s.home}/scratch/${name}`
  assert.deepEqual((await readdir(folder)).toSorted(), ["app", "lib"])
  assert.equal(await readlink(`${folder}/lib`), `${s.home}/checkouts/lib/${name}`)
  await page.waitForFunction(
    (text) => document.body.innerText.includes(text),
    {},
    `./lib: ${s.home}/checkouts/lib/${name}, a worktree of ${s.home}/projects/old/lib`,
  )
  await page.waitForFunction(() =>
    /uploads\/dropped-files\/[\w-]+shot\.png/.test(document.body.innerText.replace(/\s+/g, "")),
  )
  // Both go with the agent, holding nothing.
  await s.tool("delete_agent", { agent: address })
  assert.deepEqual([await made("app"), await made("lib"), await readdir(folder)], [[], [], []])
  // In one of them instead: its own worktree is the folder it works in, the other's is beside it.
  const home = await s.tool<{ address: string; checkout: string; worktrees: Array<string> }>(
    "create_agent",
    {
      project: `${s.home}/projects/app`,
      repos: [{ project: `${s.home}/projects/old/lib` }],
      prompt: "Port the retry",
    },
  )
  assert.equal(home.checkout, `${s.home}/checkouts/app/${(await made("app"))[0]}`)
  assert.deepEqual(home.worktrees, [`${s.home}/checkouts/lib/${(await made("app"))[0]}`])
  assert.ok(!(await readdir(home.checkout)).includes("lib"))
  // Deleted for good, its own folder goes whatever it holds; work in the other stays, and is said.
  await writeFile(`${home.worktrees[0]}/unsaved.txt`, "work")
  const closed = await s.api<{ worktrees: Array<{ path: string; removed: boolean }> }>(
    "terminals/close",
    { terminal: home.address, folder: "delete" },
  )
  assert.deepEqual(
    closed.worktrees.map(({ path, removed }) => ({ path, removed })),
    [{ path: home.worktrees[0], removed: false }],
  )
  assert.equal(await readFile(`${home.worktrees[0]}/unsaved.txt`, "utf8"), "work")

  await startsFresh(s)
  assert.deepEqual(await made("app"), [])
  // Two of one name: a worktree each, though their folders would be the same.
  const alike = await s.tool<{ address: string; worktrees: Array<string> }>("create_agent", {
    repos: [{ project: `${s.home}/projects/lib` }, { project: `${s.home}/projects/old/lib` }],
    prompt: "Compare the two",
  })
  assert.equal(new Set(alike.worktrees).size, 2)
  await s.tool("delete_agent", { agent: alike.address })
  // Settings says what a new agent runs; a model of the other harness is for its launch alone.
  type Kept = { harness?: string; extraArgs?: string }
  await page.goto(`${base}/settings/agents/new`)
  await page.waitForSelector('select[id$="harness"]')
  await page.select('select[id$="harness"]', "omp")
  await page.waitForSelector("xpath///a[contains(.,'Oh My Pi on')]")
  // Off while it saves.
  await page.waitForSelector('select[id$="harness"]:not([disabled])')
  assert.equal((await s.api<Kept>("agents/defaults")).harness, "omp")
  await s.tool("set_agent_defaults", { extraArgs: "--verbose" })
  await page.goto(`${base}/agents`)
  await page.waitForSelector('button[aria-label="New agent"]', { visible: true })
  await page.click('button[aria-label="New agent"]')
  await page.waitForSelector(
    "xpath///*[contains(@class,'creator-summary') and contains(.,'Oh My Pi')]",
  )
  await page.focus(prompt)
  // omp's models as its providers list them now, not only those it ships with.
  await page.keyboard.type("@newest")
  await page.waitForSelector('.creator .mention-item[aria-selected="true"]::-p-text(newest-1214)')
  // Its roles too, the ones no config sets included; one the prompt opens with is what runs it.
  await page.keyboard.down("Control")
  await page.keyboard.press("a")
  await page.keyboard.up("Control")
  await page.keyboard.type("@smol")
  await page.waitForSelector('.creator .mention-item[aria-selected="true"]::-p-text(smol)')
  await page.keyboard.press("Enter")
  await page.waitForSelector(
    "xpath///*[contains(@class,'creator-summary') and contains(.,'@smol')]",
  )
  await page.keyboard.down("Control")
  await page.keyboard.press("a")
  await page.keyboard.up("Control")
  // One it closes with runs it too, and is no part of what the agent is told.
  await page.keyboard.type("look around @opus")
  await page.waitForSelector('.creator .mention-item[aria-selected="true"]::-p-text(opus)')
  await page.keyboard.press("Enter")
  await page.waitForSelector(
    "xpath///*[contains(@class,'creator-summary') and contains(.,'Claude Code (opus)')]",
  )
  const [asked] = await Promise.all([
    page.waitForRequest((one) => one.method() === "POST" && one.url().endsWith("/api/agents")),
    page.click('form[aria-label="New agent"] button[type="submit"]:not([disabled])'),
  ])
  const sent = JSON.parse(asked.postData() ?? "{}") as { model?: string; prompt?: string }
  assert.deepEqual([sent.model, sent.prompt], ["opus", "look around"])
  await page.waitForFunction(() => location.pathname.startsWith("/agent/"))
  const once = new URL(page.url()).pathname.split("/")[2]!
  const { harness, extraArgs } = await s.api<Kept>("agents/defaults")
  assert.deepEqual({ harness, extraArgs }, { harness: "omp", extraArgs: "--verbose" })
  await s.tool("delete_agent", { agent: once })
  await s.tool("set_agent_defaults", { harness: null, extraArgs: null })
  assert.equal((await made("lib")).length, 1)
  // One that cannot be made takes back those made before it.
  await assert.rejects(
    s.tool("create_agent", {
      repos: [
        { project: `${s.home}/projects/app` },
        { project: `${s.home}/projects/lib`, base: "no-such-branch" },
      ],
      prompt: "Fail",
    }),
  )
  // Nor does one that never got as far as its terminal leave any.
  await assert.rejects(
    s.tool("create_agent", {
      repos: [{ project: `${s.home}/projects/app` }, { project: `${s.home}/projects/lib` }],
      harness: "omp",
      preset: "no-such-preset",
      prompt: "Fail",
    }),
  )
  assert.deepEqual([await made("app"), (await made("lib")).length], [[], 1])

  // A job's agent() chooses the new agent's model, effort and whether it archives itself.
  await s.tool("create_job", {
    name: "chooser",
    code: `import { Effect } from "effect"
import { agent, Script } from "throne"
export default Script.make("chooser", {
  run: Effect.fn(function* () {
    // One that chooses none of them starts as before.
    yield* agent({ repo: "scratch", prompt: "Plain" })
    const { address } = yield* agent({ repo: "scratch", prompt: "Which flags?", model: "sonnet", effort: "low", archiveWhenFinished: true })
    return { address }
  }),
})
`,
  })
  const { run: chose } = await s.tool<{ run: { id: string } }>("run_job", { job: "chooser" })
  const chosen = await s.until(async () => {
    const { run, output } = await s.tool<{
      run: { status: string; error: string | null }
      output: { address: string } | null
    }>("get_run", { run: chose.id })
    assert.notEqual(run.status, "failed", run.error ?? "")
    return output ?? undefined
  }, "the job to start its agent")
  await s.until(
    async () =>
      JSON.stringify(await s.tool("read_agent", { agent: chosen.address })).includes(
        "Flags sonnet low archives",
      ) || undefined,
    "the agent to say its flags",
  )
}
