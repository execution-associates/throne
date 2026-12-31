import assert from "node:assert/strict"
import { expect } from "bun:test"
import { mkdir, rename, writeFile } from "node:fs/promises"
import type { Page } from "puppeteer-core"
import { chooseItem, chooseMenu, installCli, type System } from "./system.ts"

type Pins = { pins: string[] }
type Listed = {
  address: string
  parent: string | null
  parent_bot: string | null
  program: string
}

export async function run(s: System) {
  const { page, base } = s
  for (const name of ["dee", "ada", "cy", "bea"]) {
    const folder = `${s.home}/bots/${name}`
    await mkdir(folder)
    await s.tool("create_bot", { name, folder, autostart: false })
  }
  const names = async () =>
    (await s.api<{ bots: { name: string }[] }>("bots")).bots.map((bot) => bot.name)
  const order = ["ada", "bea", "cy", "dee"]
  assert.deepEqual(await names(), order)
  await page.reload()
  const rows = (section: string) =>
    page.$$eval(`[aria-label="${section}"] a[title]`, (links) =>
      links.map((link) => link.getAttribute("title")),
    )
  await page.waitForSelector('[aria-label="Bots"] a[title="cy"]')
  assert.deepEqual(await rows("Bots"), order)
  await chooseMenu(page, '[aria-label="Bots"] a[title="cy"]', "Pin", "right")
  await page.waitForSelector('[aria-label="Pinned"] a[title="cy"]')
  assert.deepEqual(await rows("Bots"), ["ada", "bea", "dee"])
  // The section's own head has a grip; no unpinned row does.
  assert.equal(await page.$('[aria-label="Bots"] > :not(.rail-head) .row-grip'), null)
  assert.equal(await page.$('[aria-label="Bots"] [aria-keyshortcuts*="Alt+ArrowUp"]'), null)
  await s.until(
    async () => (await s.api<Pins>("pins")).pins.includes("bot:cy"),
    "pin saved by Chrome",
  )
  await s.tool("pin_bot", { name: "ada", pinned: true })
  // The newest pin is at the top.
  assert.deepEqual((await s.api<Pins>("pins")).pins, ["bot:ada", "bot:cy"])

  for (const [path, method, body] of [
    ["bot-order", "PUT", { names: ["cy"] }],
    ["pins/bot", "POST", { name: "ghost", pinned: true }],
    ["pins", "POST", { terminal: "bot:dee", pinned: true }],
  ] as const) {
    const response = await fetch(`${base}/api/${path}`, { method, body: JSON.stringify(body) })
    assert.equal(response.status, 404, path)
  }
  // Unknown pins are skipped, and omitted pins stay at the end.
  const moved = await s.api<Pins>("pins", { pins: ["bot:ada", "bot:ghost"] }, "PUT")
  assert.deepEqual(moved.pins, ["bot:ada", "bot:cy"])
  await s.tool("reorder_pins", { pins: ["bot:cy", "bot:ada"] })
  assert.deepEqual((await s.api<Pins>("pins")).pins, ["bot:cy", "bot:ada"])
  assert.deepEqual(await names(), order)
  await page.reload()
  await page.waitForSelector('[aria-label="Pinned"] a[title="ada"]')
  assert.deepEqual(await rows("Pinned"), ["cy", "ada"])
  await s.api("bots/cy", undefined, "DELETE")
  assert.deepEqual((await s.api<Pins>("pins/bot", { name: "bea", pinned: true })).pins, [
    "bot:bea",
    "bot:ada",
  ])
  assert.deepEqual((await s.api<Pins>("pins/bot", { name: "ada", pinned: false })).pins, [
    "bot:bea",
  ])

  // Agents move under a bot and under each other after they started (move_agent),
  // two levels deep in the sidebar, and back to the top.
  await installCli(s.home, "agent")
  type Started = { address: string }
  const listed = async (address: string) =>
    (await s.tool<Listed[]>("list_agents", {})).find((one) => one.address === address)
  // Hold the first launch in dash until the move has reached the fleet. The
  // watcher must not detach its children before Claude reaches the foreground.
  const cli = `${s.home}/bin/claude`
  await rename(cli, `${cli}-real`)
  await writeFile(cli, `#!/bin/sh\nexec dash -c 'read -r line; exec "$0" "$@"' "$0" "$@"\n`, {
    mode: 0o755,
  })
  const survey = await s.tool<Started>("create_agent", {
    scratch: true,
    title: "Reef survey",
    prompt: "Chart the reef",
  })
  await s.until(async () => (await listed(survey.address))?.program === "dash", "survey launcher")
  await rename(`${cli}-real`, cli)
  const samples = await s.tool<Started>("create_agent", {
    scratch: true,
    title: "Reef samples",
    prompt: "Bottle the samples",
    parent: null,
  })
  const tide = await s.tool<Started>("create_agent", {
    scratch: true,
    title: "Tide log",
    prompt: "Log the tide",
    parent: null,
  })
  await s.tool("move_agent", { agent: survey.address, parent: "ada" })
  await s.tool("move_agent", { agent: samples.address, parent: survey.address })
  await Bun.$`hc keys ${survey.address} Enter`.env(s.env).quiet()
  await s.until(async () => (await listed(survey.address))?.program === "claude", "survey started")
  expect(await listed(survey.address)).toMatchObject({ parent: "bot:ada", parent_bot: "ada" })
  expect(await listed(samples.address)).toMatchObject({ parent: survey.address })
  await page.reload()
  await page.waitForSelector('[aria-label="Bots"] .row-grandchild a[title="Reef samples"]')
  assert.deepEqual(await rows("Bots"), ["ada", "Reef survey", "Reef samples", "dee"])

  // Never deeper than two levels, and never under itself or its own.
  const refused = (args: Record<string, unknown>) =>
    s.tool("move_agent", args).then(
      () => assert.fail(`moved ${JSON.stringify(args)}`),
      (error: Error) => error.message,
    )
  expect(await refused({ agent: tide.address, parent: samples.address })).toContain("2 levels")
  expect(await refused({ agent: survey.address, parent: samples.address })).toContain("itself")
  expect(await refused({ agent: "ada", parent: survey.address })).toContain("no agent matches")

  // An older agent moves under a newer one, with its own beneath it: two levels
  // under a top-level agent. Throne's watcher, which takes a parent started after
  // its child for a reused address, keeps this one (throne.parentMs).
  await s.tool("move_agent", { agent: survey.address, parent: tide.address })
  await page.waitForSelector(
    'li.row:has(a[title="Tide log"]) + .row-child:has(a[title="Reef survey"]) + .row-grandchild a[title="Reef samples"]',
  )
  const nested = await page.$$eval("li.row", (items) =>
    items
      .map((item) => item.querySelector("a[title]")?.getAttribute("title"))
      .filter((title) => ["Tide log", "Reef survey", "Reef samples"].includes(title ?? ""))
      .slice(0, 3),
  )
  assert.deepEqual(nested, ["Tide log", "Reef survey", "Reef samples"])
  expect(await listed(survey.address)).toMatchObject({ parent: tide.address })
  expect(await listed(samples.address)).toMatchObject({ parent: survey.address })
  await s.tool("move_agent", { agent: samples.address, parent: null })
  await s.tool("move_agent", { agent: survey.address, parent: null })
  expect(await listed(samples.address)).toMatchObject({ parent: null })
  expect(await listed(survey.address)).toMatchObject({ parent: null })
  await page.waitForFunction(() => !document.querySelector(".row-grandchild"))
  assert.deepEqual(await rows("Bots"), ["ada", "dee"])

  // Restart from the row's menu: the same conversation and flags in a new
  // terminal, with its pin and the agent under it.
  await s.tool("move_agent", { agent: samples.address, parent: survey.address })
  await s.tool("pin_agent", { terminal: survey.address, pinned: true })
  await page.waitForSelector('[aria-label="Pinned"] a[title="Reef survey"]')
  await chooseMenu(page, '[aria-label="Pinned"] a[title="Reef survey"]', "Restart", "right")
  const restarted = await s.until(async () => {
    const all = await s.tool<Array<Listed & { title: string }>>("list_agents", {})
    return all.find((one) => one.title === "Reef survey" && one.address !== survey.address)
  }, "the restarted survey")
  await s.until(
    async () => (await listed(samples.address))?.parent === restarted.address,
    "samples under the restarted survey",
  )
  expect((await s.api<Pins>("pins")).pins).toContain(restarted.address)
  expect(await listed(survey.address)).toBeUndefined()
  await s.tool("send_agent", { agent: restarted.address, message: "Continue" })
  await s.until(async () => {
    const { text } = await s.tool<{ text: string }>("read_agent", { agent: restarted.address })
    return text.includes("Remembered Chart the reef.")
  }, "its conversation resumed")
  await peek(s, restarted.address)
  await s.tool("move_agent", { agent: samples.address, parent: null })
  await peekInOrder(s, [samples.address, tide.address])
  // samples goes back under the bot: still itself, not the bot, to the inbox.
  await s.tool("move_agent", { agent: samples.address, parent: "ada" })
  await replyOwnership(s, restarted.address, [samples.address, tide.address])
  await resumedKeepsPin(s, restarted.address)
}

/**
 * As after a reboot: the terminal is finished, something else is pinned before
 * it is back, and Resume brings it back under Pinned in the same place.
 */
async function resumedKeepsPin(s: System, address: string) {
  const { page } = s
  const pins = async () => (await s.api<Pins>("pins")).pins
  const before = await pins()
  await Bun.$`hc kill ${address}`.env(s.env).quiet()
  await page.goto(`${s.base}/agent/${address}`)
  await s.until(async () => {
    const all = await s.tool<Array<Listed>>("list_agents", {})
    return !all.some((one) => one.address === address)
  }, "the survey finished")
  await s.tool("pin_bot", { name: "dee", pinned: true })
  assert.deepEqual(await pins(), ["bot:dee", ...before])
  await s.tool("resume_agent", { agent: address })
  const back = await s.until(async () => {
    const all = await s.tool<Array<Listed & { title: string }>>("list_agents", {})
    return all.find((one) => one.title === "Reef survey" && one.address !== address)
  }, "the resumed survey")
  assert.deepEqual(await pins(), [
    "bot:dee",
    ...before.map((key) => (key === address ? back.address : key)),
  ])
  await page.goto(`${s.base}/now`)
  await page.waitForSelector('[aria-label="Pinned"] a[title="Reef survey"]')
}

/**
 * Slides onto a row and on to its peek button, and stays there until its peek shows. A hand does it
 * again when nothing comes: a row may move from under it as the list changes, and what is under it then
 * is another one.
 */
async function slide(page: Page, row: string, button: string, title: string) {
  for (let tries = 1; ; tries++) {
    await page.hover(row)
    const box = (await (await page.waitForSelector(button))!.boundingBox())!
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 4 })
    const came = await page
      .waitForFunction(
        (title) =>
          document.querySelector(".peek:not([data-ending-style]) .peek-title")?.textContent ===
          title,
        { timeout: 5000 },
        title,
      )
      .catch(() => undefined)
    if (came) return
    // What is there instead: this has failed where nobody was looking.
    const instead = await page.evaluate(
      (x, y) => ({
        page: location.pathname,
        under: document
          .elementsFromPoint(x, y)
          .slice(0, 3)
          .map((one) => one.outerHTML.slice(0, 120)),
        peek: document.querySelector(".peek")?.outerHTML.slice(0, 200),
      }),
      box.x + box.width / 2,
      box.y + box.height / 2,
    )
    console.log(`no peek came from ${button}, try ${tries}: ${JSON.stringify(instead)}`)
    if (tries === 4) throw new Error(`no peek came from ${button}`)
    await page.mouse.move(700, 5, { steps: 4 })
  }
}

/**
 * A sidebar row's peek: shown after a moment on its button and gone as the pointer leaves both;
 * kept by a click in it, or the keyboard on its button, and answered in. Its title and a click on
 * its button go to the agent's page, and a finished turn it has shown for a while is seen.
 */
async function peek(s: System, address: string) {
  const { page } = s
  await page.goto(`${s.base}/now`)
  const at = page.url()
  const button = '[aria-label="Peek at Reef survey"]'
  const row = '[aria-label="Pinned"] a[title="Reef survey"]'
  await page.waitForSelector(row)
  const rest = () => slide(page, row, button, "Reef survey")
  const remembered = () =>
    page.waitForFunction(() =>
      document.querySelector<HTMLElement>(".peek")?.innerText.includes("Chart the reef"),
    )
  const gone = () => page.waitForFunction(() => document.querySelector(".peek") === null)
  // It comes in from a little lower: a press that was aimed at its title on the way, and is made once
  // it is there, falls beside it.
  const settled = () =>
    page.waitForFunction(() => {
      const box = document.querySelector(".peek:not([data-starting-style])")
      return box?.getAnimations().every((one) => one.playState === "finished") === true
    })
  const pressIn = async (selector: string) => {
    await page.waitForSelector(selector)
    await settled()
    await page.click(selector)
  }
  // A hand moves on: a single jump can fall between two looks of a busy page, and then none follows.
  const leave = async () => {
    let x = 100
    await s.until(async () => {
      await page.mouse.move((x = x === 100 ? 110 : 100), 700, { steps: 3 })
      return (await page.$(".peek")) === null
    }, "the peek to go as the pointer leaves it")
  }
  // How long after the pointer came it shows, by the page's own clock: this one may be held up.
  await page.evaluate((of) => {
    const seen = window as unknown as { entered?: number; shown?: number }
    document.querySelector(of)!.addEventListener("pointerenter", () => {
      seen.entered ??= performance.now()
    })
    const look = new MutationObserver(() => {
      if (document.querySelector(".peek") === null) return
      seen.shown = performance.now()
      look.disconnect()
    })
    look.observe(document.body, { childList: true, subtree: true })
  }, button)
  await rest()
  await remembered()
  const waited = await page.evaluate(() => {
    const seen = window as unknown as { entered: number; shown: number }
    return seen.shown - seen.entered
  })
  assert.ok(waited >= 350, `nothing shows at once: it did after ${waited} ms`)
  assert.equal(await page.$('.peek [aria-label="Tabs"]'), null, "no side area")
  const [box, eye] = await Promise.all(
    [".peek", button].map(async (one) => (await page.$(one))!.boundingBox()),
  )
  assert.ok(box!.x >= eye!.x + eye!.width, "its button stays in sight")
  // It stays as the pointer goes over to it, past the other rows, and goes once that is off both.
  await page.mouse.move(700, 400, { steps: 12 })
  await Bun.sleep(600)
  assert.ok(await page.$(".peek:not([aria-modal])"), "open under the pointer, the page not taken")
  await leave()
  // A right click on its button opens the row's menu beside it, on the same page, and it stays
  // while the pointer is on the menu; Escape closes the menu alone.
  await rest()
  await remembered()
  await page.click(button, { button: "right" })
  const item = await page.waitForSelector(".menu .menu-item:last-child")
  await item!.hover()
  await Bun.sleep(600)
  assert.ok(await page.$(".peek:not([aria-modal])"), "open under the row's menu")
  assert.ok(
    await item!.evaluate((node) => {
      const { x, y, width, height } = node.getBoundingClientRect()
      return node.contains(document.elementFromPoint(x + width / 2, y + height / 2))
    }),
    "the menu is over the peek",
  )
  assert.equal(page.url(), at)
  await page.keyboard.press("Escape")
  await page.waitForFunction(() => document.querySelector(".menu") === null)
  assert.ok(await page.$(".peek:not([data-ending-style])"), "the menu closes alone")
  await leave()
  // A click in it keeps it, with the keys where the click was.
  await rest()
  await remembered()
  await pressIn(".peek textarea.compose-field")
  await page.waitForSelector('.peek[aria-modal="true"]')
  await page.mouse.move(100, 700)
  await Bun.sleep(600)
  assert.ok(await page.evaluate(() => document.activeElement?.matches(".peek textarea")))
  await page.keyboard.press("Escape")
  await gone()

  // The keyboard, which can't rest on the button, opens it kept.
  const press = async () => {
    await page.focus(button)
    await page.keyboard.press("Enter")
    await page.waitForSelector('.peek[aria-modal="true"]')
  }
  await press()
  await remembered()
  await page.waitForFunction(() => document.activeElement?.matches(".peek textarea") === true)
  await page.keyboard.type("Sound the reef")
  await pressIn(".peek .compose-send:not([disabled])")
  await page.waitForFunction(() =>
    document.querySelector<HTMLElement>(".peek")?.innerText.includes("Received Sound the reef"),
  )
  assert.equal(page.url(), at)
  await page.keyboard.press("Escape")
  await gone()

  // A kept one switches between its Chat and its Terminal, in place.
  await press()
  await page.waitForSelector(".peek textarea.compose-field")
  await settled()
  // Once the switch has taken a press, it holds: from here nothing is pressed again.
  const terminal = '.peek .mode-toggle [aria-label="Terminal"]'
  await s.until(async () => {
    await page.click(terminal)
    return page.$eval(terminal, (one) => one.ariaChecked === "true")
  }, "the peek's switch to take the press")
  await page.waitForSelector(".peek .xterm-screen")
  await page.click('.peek .mode-toggle [aria-label="Chat"]')
  await page.waitForSelector(".peek textarea.compose-field")
  assert.equal(await page.$(".peek .xterm-screen"), null)
  assert.equal(page.url(), at)
  // Its ☰ has its row's menu, over it: Escape closes the menu alone, and the rename alone.
  const more = '.peek [aria-label="More for Reef survey"]'
  const noMenu = () => page.waitForFunction(() => document.querySelector('[role="menu"]') === null)
  await page.click(more)
  await page.waitForSelector('[role="menu"][aria-label="Reef survey"]')
  await page.keyboard.press("Escape")
  await noMenu()
  assert.ok(await page.$('.peek[aria-modal="true"]'), "the peek stays")
  await chooseMenu(page, more, "Rename…")
  await page.waitForFunction(() => document.activeElement?.matches("input") === true)
  await page.keyboard.press("Escape")
  await page.waitForFunction(() => document.activeElement?.matches("input") !== true)
  assert.ok(await page.$('.peek[aria-modal="true"]'), "the peek stays")
  // Escape closes its @ list first, and leaves it open.
  await page.click(".peek textarea.compose-field")
  await page.keyboard.type("@")
  await page.waitForSelector(".peek .mention-list")
  await page.keyboard.press("Escape")
  await page.waitForFunction(() => document.querySelector(".mention-list") === null)
  assert.ok(await page.$('.peek[aria-modal="true"]'))
  await page.keyboard.press("Backspace")
  // A press outside closes it too.
  await page.mouse.click(20, 450)
  await gone()

  // Its Terminal, at the size its text has on its page.
  await s.api("ui-state", { agentView: { [address]: "terminal" } }, "PATCH")
  await page.reload()
  await page.waitForSelector(row)
  await rest()
  await page.waitForFunction(() =>
    document.querySelector<HTMLElement>(".peek .xterm-rows")?.innerText.includes("reef"),
  )
  await settled()
  const drawn = await page.$eval(".peek .xterm-screen", (node) => ({
    scale: node.getBoundingClientRect().width / (node as HTMLElement).offsetWidth,
    font: getComputedStyle(node.querySelector(".xterm-rows")!).fontSize,
  }))
  assert.equal(drawn.font, "14px")
  assert.ok(Math.abs(drawn.scale - 1) < 0.01, "not shrunk")
  await pressIn(".peek .xterm-screen")
  await page.waitForFunction(() => document.activeElement?.matches(".peek textarea") === true)
  // Escape closes it, and never reaches the terminal that has the keys.
  await page.keyboard.press("Escape")
  await gone()

  // Its page is reached by its title, and the page's terminal has the keys.
  await rest()
  await pressIn(".peek-title")
  await page.waitForFunction(
    () => document.activeElement?.matches(".main .xterm-helper-textarea") === true,
  )
  await page.waitForFunction(() =>
    document.querySelector<HTMLElement>(".main .xterm-rows")?.innerText.includes("reef"),
  )
  // The page's own row has no peek; a sub-row there has. Escape closes that one with the
  // keys still in the page's terminal, which gets none of it.
  await page.hover('[aria-label="Pinned"] a[title="Reef survey"]')
  assert.equal(await page.$(button), null, "no peek at the page on screen")
  await page.evaluate(() => {
    const seen = window as unknown as { escapes: number }
    seen.escapes = 0
    document.querySelector(".main .xterm-helper-textarea")!.addEventListener("keydown", (event) => {
      if ((event as KeyboardEvent).key === "Escape") seen.escapes += 1
    })
  })
  await slide(
    page,
    '[aria-label="Pinned"] a[title="Reef samples"]',
    '[aria-label="Peek at Reef samples"]',
    "Reef samples",
  )
  assert.ok(
    await page.evaluate(() => document.activeElement?.matches(".main .xterm-helper-textarea")),
  )
  await page.keyboard.press("Escape")
  await gone()
  assert.equal(await page.evaluate(() => (window as unknown as { escapes: number }).escapes), 0)
  await page.goto(at)
  await page.waitForSelector(row)

  // A finished turn is seen once its peek has shown it for a few seconds, and not at a glance.
  const mark = () =>
    page.$eval('[aria-label="Pinned"] li.row:has(a[title="Reef survey"]) .mark', (node) =>
      node.getAttribute("data-kind"),
    )
  await s.tool("send_agent", { agent: address, message: "FINISH: sounding" })
  await s.until(async () => (await mark()) === "done", "its row's check")
  // By the page's own clock, from when the peek shows to when the check goes.
  await page.evaluate((of) => {
    const seen = window as unknown as { shown?: number; seen?: number }
    delete seen.shown
    const look = new MutationObserver(() => {
      if (document.querySelector(".peek") !== null) seen.shown ??= performance.now()
      if (document.querySelector(of)?.getAttribute("data-kind") !== "quiet") return
      seen.seen = performance.now()
      look.disconnect()
    })
    look.observe(document.body, { childList: true, subtree: true, attributes: true })
  }, '[aria-label="Pinned"] li.row:has(a[title="Reef survey"]) .mark')
  await rest()
  await s.until(async () => (await mark()) === "quiet", "its check gone, the peek still open")
  const looked = await page.evaluate(() => {
    const seen = window as unknown as { shown: number; seen: number }
    return seen.seen - seen.shown
  })
  assert.ok(looked >= 2500, `a glance is not a look: it was seen after ${looked} ms`)
  assert.ok(await page.$(".peek:not([aria-modal])"), "seen without a click")

  // A click on its button is one on its row: the peek goes and the agent's page opens.
  const there = () =>
    page.waitForFunction((path) => location.pathname === path, {}, `/agent/${address}`)
  await page.click(button)
  await there()
  await gone()
  // With no wait for the peek too.
  await page.goto(at)
  await (await page.waitForSelector('[aria-label="Pinned"] a[title="Reef survey"]'))!.hover()
  await page.click(button)
  await there()
  await Bun.sleep(600)
  assert.equal(await page.$(".peek"), null)

  // Archived from the ☰ of a peek only looked at: it goes too, and Undo brings its row back.
  await page.goto(at)
  await page.waitForSelector(row)
  await rest()
  await page.waitForSelector(".peek:not([aria-modal])")
  await settled()
  // Safari gives a pressed button no focus: the click alone keeps the peek. With no pointer, as
  // from the keyboard, the menu is still by its button.
  await page.$eval(more, (node) => (node as HTMLElement).click())
  await page.waitForSelector('.peek[aria-modal="true"]')
  await page.waitForSelector(".menu-item[data-highlighted]", { visible: true })
  const [menuBox, moreBox] = await Promise.all(
    [".menu", more].map(async (one) => (await page.$(one))!.boundingBox()),
  )
  assert.ok(Math.abs(menuBox!.y - (moreBox!.y + moreBox!.height)) < 12, "under its button")
  assert.ok(menuBox!.x <= moreBox!.x && menuBox!.x + menuBox!.width >= moreBox!.x)
  await chooseItem(page, "Archive")
  await gone()
  await page.waitForFunction(
    () => document.querySelector('[aria-label="Pinned"] a[title="Reef survey"]') === null,
  )
  await page.waitForSelector(".notice-undo")
  await page.click(".notice-undo")
  await page.waitForSelector('[aria-label="Pinned"] a[title="Reef survey"]')
}

/**
 * In the priority order, where a seen agent drops below an unseen one: the rows stay put
 * while the pointer is on a peek button, so looking at one never opens or sees the next.
 */
async function peekInOrder(s: System, [first, second]: readonly [string, string]) {
  const { page } = s
  const list = '[aria-label="By priority"]'
  const marks = () =>
    page.$$eval(`${list} li.row`, (rows) =>
      rows.map((row) => [
        row.querySelector("a[title]")?.getAttribute("title"),
        row.querySelector(".mark")?.getAttribute("data-kind"),
      ]),
    )
  const finish = async (...agents: ReadonlyArray<string>) => {
    // The last to finish is on top.
    for (const agent of agents) {
      await s.tool("send_agent", { agent, message: "FINISH: sounding" })
      await s.until(
        async () =>
          (await marks()).some(
            ([title, kind]) =>
              title === (agent === first ? "Reef samples" : "Tide log") && kind === "done",
          ),
        "its row's check",
      )
    }
    assert.deepEqual((await marks()).slice(0, 2), [
      ["Reef samples", "done"],
      ["Tide log", "done"],
    ])
  }
  const button = `${list} [aria-label="Peek at Reef samples"]`
  const rest = () => slide(page, `${list} a[title="Reef samples"]`, button, "Reef samples")
  const still = [
    ["Reef samples", "quiet"],
    ["Tide log", "done"],
  ]
  await page.goto(`${s.base}/now`)
  await page.waitForSelector(`${list} a[title="Tide log"]`)
  await finish(second, first)
  await rest()
  await s.until(async () => (await marks())[0]![1] === "quiet", "seen in its peek")
  const box = (await (await page.$(button))!.boundingBox())!
  await page.mouse.move(box.x + box.width / 2 + 2, box.y + box.height / 2 + 2, { steps: 2 })
  await Bun.sleep(800)
  assert.deepEqual((await marks()).slice(0, 2), still)
  assert.equal(await page.$eval(".peek-title", (node) => node.textContent), "Reef samples")
  // It takes its place once the pointer has gone.
  await page.mouse.move(700, 5)
  await s.until(async () => (await marks())[0]![0] === "Tide log", "the unseen one first")

  await finish(first)
  await rest()
  await page.click(button)
  await page.waitForFunction((path) => location.pathname === path, {}, `/agent/${first}`)
  await Bun.sleep(1000)
  assert.equal(await page.$(".peek"), null, "no other peek opens under the pointer")
  assert.deepEqual((await marks()).slice(0, 2), still)
  await page.mouse.move(700, 5)
  await s.until(async () => (await marks())[0]![0] === "Tide log", "the unseen one first")
  await page.goto(`${s.base}/now`)
}

/**
 * An agent under a bot, another agent and a caller with no name of its own send to one
 * agent: each of the two collects its own answer, the unnamed one nothing.
 */
async function replyOwnership(s: System, to: string, from: readonly [string, string]) {
  const as = (terminal: string) => ({ "x-throne-terminal": terminal })
  const [child, other] = [as(from[0]), as(from[1])]
  const sql = new Bun.SQL(s.database)
  const sent: string[] = []
  for (const [index, headers] of [child, other, {}].entries()) {
    const { message_id } = await s.tool<{ message_id: string }>(
      "send_agent",
      { agent: to, message: `Question ${index}` },
      headers,
    )
    // The token its footer typed into the agent's terminal.
    const [row] = await sql`SELECT token FROM agent_messages WHERE id = ${message_id}`
    await s.tool("reply_message", { token: row.token, text: `Answer ${index}` })
    sent.push(message_id)
  }
  await sql.close()
  type Got = { replies: Array<{ text: string }>; uncollected?: Array<{ message_id: string }> }
  const take = async (headers: Record<string, string>, args = {}) =>
    s.tool<Got>("get_replies", args, headers)

  const unnamed = await take({})
  expect(unnamed.replies).toEqual([])
  expect(unnamed.uncollected?.map((one) => one.message_id).sort()).toEqual([...sent].sort())
  expect((await take(other)).replies.map((one) => one.text)).toEqual(["Answer 1"])
  expect((await take(child)).replies.map((one) => one.text)).toEqual(["Answer 0"])
  expect((await take({}, { message_id: sent[2] })).replies.map((one) => one.text)).toEqual([
    "Answer 2",
  ])
}
