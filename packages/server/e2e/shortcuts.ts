import { expect } from "bun:test"
import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import { join } from "node:path"
import type { ModalReport } from "@throne/protocol"
import type { System } from "./system.ts"

/** A hash of what a canvas shows, or null while it is blank. */
const pictureOf = (page: System["page"], selector: string) =>
  page.evaluate((at) => {
    const canvas = document.querySelector<HTMLCanvasElement>(at)
    const ctx = canvas?.getContext("2d")
    if (!canvas || !ctx || canvas.width < 2) return null
    const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height)
    const seen = new Set<number>()
    let sum = 0
    for (let i = 0; i < data.length; i += 4 * 97) {
      const colour = (data[i]! << 16) | (data[i + 1]! << 8) | data[i + 2]!
      seen.add(colour)
      sum = (sum * 31 + colour) | 0
    }
    return seen.size > 8 ? sum : null
  }, selector)

/**
 * Each built-in theme stands on the field in its own colours, which drifts until
 * motion is switched off; a wallpaper picked instead is what a fresh page shows.
 */
async function backdrop({ base, page, api }: System) {
  const field = ".field-canvas[data-painted]"
  const until = async (holds: () => Promise<boolean>, what: string) => {
    for (let tries = 0; tries < 100; tries++) {
      if (await holds()) return
      await Bun.sleep(100)
    }
    throw new Error(`never: ${what}`)
  }
  const kept = async () =>
    (
      await api<{
        appearance: {
          motion?: boolean
          light: string
          prefs: Record<string, { backdrop: string; tide?: number }>
        }
      }>("appearance")
    ).appearance
  const drifts = async () => {
    await page.waitForSelector(field)
    let first: number | null = null
    await until(async () => (first = await pictureOf(page, field)) !== null, "the field is painted")
    // Without a GPU, as here, it may find itself too slow and settle for one still picture.
    await until(
      async () =>
        (await page.evaluate(() => "fxHeld" in document.documentElement.dataset)) ||
        (await pictureOf(page, field)) !== first,
      "the field drifts, or holds still for a slow machine",
    )
  }
  await page.emulateMediaFeatures([{ name: "prefers-color-scheme", value: "light" }])
  await page.goto(`${base}/settings/appearance/background`)
  await drifts()
  await page.emulateMediaFeatures([{ name: "prefers-color-scheme", value: "dark" }])
  await page.waitForSelector('.app[data-scheme="dark"]')
  await drifts()

  // A pick's pill sits exactly on it, and follows it to another.
  const pillOn = (label: string) =>
    page.waitForFunction(
      (label) => {
        const on = document.querySelector<HTMLElement>('[aria-label="Texture"] > .seg-on')
        const seg = on?.parentElement
        return (
          on?.textContent === label &&
          seg?.dataset.pill !== undefined &&
          seg.style.getPropertyValue("--pill-x") === `${on.offsetLeft}px` &&
          seg.style.getPropertyValue("--pill-w") === `${on.offsetWidth}px`
        )
      },
      {},
      label,
    )
  await pillOn("Subtle")
  await page.click('[aria-label="Texture"] > button:last-child')
  await pillOn("Full")
  await page.click('[aria-label="Texture"] > button:nth-child(2)')
  await pillOn("Subtle")

  // Switched off it is one still picture, and stays so after a reload.
  await page.click(".motion-row label.switch")
  await until(async () => (await kept()).motion === false, "motion is kept off")
  await page.reload()
  await page.waitForSelector(".motion-row .switch-input:not(:checked)")
  await page.waitForSelector(field)
  // The colour scheme is read as the page opens: let its last repaint pass.
  await Bun.sleep(1500)
  const still = await pictureOf(page, field)
  expect(still).not.toBeNull()
  await Bun.sleep(700)
  expect(await pictureOf(page, field)).toBe(still)
  await page.click(".motion-row label.switch")
  await until(async () => (await kept()).motion !== false, "motion is kept on")

  // A wallpaper with a loop, picked in light: it plays, and holds still on a phone on its side.
  await page.emulateMediaFeatures([{ name: "prefers-color-scheme", value: "light" }])
  await page.waitForSelector('.app[data-scheme="light"]')
  await page.click('.backdrops button[aria-label="Laguna Cliffs"]')
  await until(
    async () => (await kept()).prefs.intro?.backdrop === "06-laguna-cliffs",
    "the wallpaper is kept",
  )
  await page.reload()
  const playing = () =>
    page.waitForFunction(() => {
      const video = document.querySelector<HTMLVideoElement>(".moving-backdrop[data-playing] video")
      return video !== null && !video.paused && video.currentTime > 0
    })
  await playing()
  expect(await page.$(".field-canvas")).toBeNull()
  const size = page.viewport()
  await page.setViewport({ width: 852, height: 393 })
  await page.waitForFunction(
    () =>
      document.querySelector(".moving-backdrop[data-playing]") === null &&
      document.querySelector<HTMLVideoElement>(".moving-backdrop video")?.paused === true,
  )
  await page.setViewport(size)
  await playing()
  // The sidebar, header and footer look the same over a picture as over the field.
  const waters = async (over: string) => {
    for (const water of [".rail .side-water", ".bar .tide-water", ".usage .tide-water"])
      await until(
        async () => (await pictureOf(page, `${water}[data-painted]`)) !== null,
        `${water} is painted over ${over}`,
      )
  }
  const bars = () =>
    page.evaluate(() =>
      [".rail", ".bar", ".usage"].map((name) => {
        const bar = document.querySelector(name)
        if (bar === null) return `${name} is missing`
        const { backgroundColor, backgroundImage } = getComputedStyle(bar)
        return { name, backgroundColor, backgroundImage }
      }),
    )
  // The sidebar's grain is drawn after the page opens.
  await until(
    async () => JSON.stringify((await bars())[0]).includes("blob:"),
    "the sidebar's grain over a picture",
  )
  await waters("a picture")
  const overPicture = await bars()
  await page.click('.backdrops button[aria-label="Field"]')
  await drifts()
  await waters("the field")
  expect(overPicture).toEqual(await bars())
  expect(overPicture[0]).toMatchObject({
    backgroundImage: expect.stringContaining("radial-gradient"),
  })
  // Another view's header is a new one, and has it too.
  await page.click(".rail-places a:nth-child(4)")
  await page.waitForSelector(".backdrops", { hidden: true })
  await waters("another view")
  await page.goBack()
  await page.waitForSelector("#tide")
  // How strongly is the person's, and kept.
  const strength = () => page.$eval(".bar .tide", (tide) => Number(getComputedStyle(tide).opacity))
  const before = await strength()
  await page.focus("#tide")
  await page.keyboard.press("Home")
  await until(async () => (await kept()).prefs.intro?.tide === 0, "the pattern's strength is kept")
  expect(before).toBeGreaterThan(0)
  expect(await strength()).toBe(0)

  // Only pictures that move are offered, and a saved pick the theme does not have shows the field.
  const offered = await page.$$eval(".backdrops button[aria-label]", (all) =>
    all.map((one) => one.getAttribute("aria-label")),
  )
  expect(offered).toEqual(["Field", "Laguna Cliffs"])
  const appearance = await kept()
  await api(
    "appearance",
    {
      appearance: {
        ...appearance,
        prefs: {
          ...appearance.prefs,
          intro: { ...appearance.prefs.intro, backdrop: "a-picture-it-lacks" },
        },
      },
      themes: [],
    },
    "PUT",
  )
  await page.reload()
  await drifts()
}

/** A dialog comes and goes as grain, takes the keys at once, and leaves nothing behind. */
async function dissolve({ base, page }: System) {
  await page.goto(`${base}/now`)
  await (await page.waitForSelector(".inbox-button"))!.click()
  await page.waitForFunction(() => {
    const popup = document.querySelector(".modal-popup")
    return popup !== null && getComputedStyle(popup).animationName === "fx-in"
  })
  await page.keyboard.press("Escape")
  await page.waitForFunction(() => document.querySelector(".modal-popup") === null)
  // What is typed as a dialog opens lands in its field, not on its first button.
  await page.keyboard.down("Control")
  await page.keyboard.press("k")
  await page.keyboard.up("Control")
  await page.waitForSelector(".modal-popup input")
  await page.keyboard.type("log")
  await page.waitForFunction(
    () => document.querySelector<HTMLInputElement>(".modal-popup input")?.value === "log",
  )
  await page.keyboard.press("Escape")
  await page.waitForFunction(() => document.querySelector(".modal-popup") === null)
}

/**
 * What loads or joins a list comes in as grain, and is left as it was; what typing in a search
 * finds does not. Each is told by the animation that ran, with what it ran on.
 */
async function arrives({ base, page, api, tool }: System) {
  await page.evaluateOnNewDocument(() => {
    const seen: Array<string> = []
    Object.assign(window, { arrivals: seen })
    document.addEventListener("animationstart", (event) => {
      const el = event.target as HTMLElement
      if (event.animationName.startsWith("fx-"))
        seen.push(`${event.animationName} ${el.className} ${el.textContent}`)
    })
  })
  const ran = (...words: Array<string>) =>
    page
      .waitForFunction(
        (words) =>
          (window as unknown as { arrivals: Array<string> }).arrivals.some((one) =>
            words.every((word) => one.includes(word)),
          ),
        {},
        words,
      )
      .catch(async () => {
        const log = await page.evaluate(
          () => (window as unknown as { arrivals: Array<string> }).arrivals,
        )
        throw new Error(`never came in: ${words.join(" ")}; what did: ${JSON.stringify(log)}`)
      })
  const forget = () =>
    page.evaluate(() => void (window as unknown as { arrivals: Array<string> }).arrivals.splice(0))
  const settled = () =>
    page.waitForFunction(() => document.querySelector("[data-arrived]") === null)

  const make = (title: string) =>
    tool<{ doc: { id: string } }>("create_doc", { title, text: "Low" })
  const { doc } = await make("Tide table")
  const other = await make("Harbor soundings")
  // The list is held back, so the page is seen waiting for it.
  await page.setRequestInterception(true)
  let held: (() => void) | undefined
  const hold = (request: Parameters<Parameters<typeof page.on<"request">>[1]>[0]) => {
    if (held === undefined && new URL(request.url()).pathname === "/api/docs")
      held = () => void request.continue()
    else void request.continue()
  }
  page.on("request", hold)
  await page.goto(`${base}/library`)
  await page.waitForSelector(".skeleton")
  await forget()
  for (let tries = 0; held === undefined && tries < 50; tries++) await Bun.sleep(100)
  held!()
  await ran("fx-fill", "docs-grid", "Tide table")
  await settled()
  page.off("request", hold)
  await page.setRequestInterception(false)

  const ranOn = (word: string) =>
    page.evaluate(
      (word) =>
        (window as unknown as { arrivals: Array<string> }).arrivals.filter((one) =>
          one.includes(word),
        ),
      word,
    )
  await page.click(".docs-search-open")
  await page.waitForSelector(".docs-search:focus")
  await page.keyboard.type("soundings")
  const tide = `a[href="/library/${doc.id}"]`
  await page.waitForSelector(tide, { hidden: true })
  await forget()
  for (const _ of "soundings") await page.keyboard.press("Backspace")
  await page.waitForSelector(tide)
  await Bun.sleep(100)
  expect(await ranOn("Tide table")).toEqual([])

  await forget()
  await page.click('.rail a[href="/now"]')
  await ran("fx-fill", "main-body")
  await settled()

  // For a second after typing in a field, a row is its result and not news.
  await Bun.sleep(1000)
  // A row added to a doc's table is its editor's own: the page goes on answering.
  const table = await tool<{ doc: { id: string } }>("create_doc", {
    title: "Soundings by hour",
    text: "| Hour | Depth |\n| --- | --- |\n| Noon | Four |",
  })
  await page.goto(`${base}/library/${table.doc.id}`)
  await page.waitForSelector('[aria-label="Document body"][contenteditable="true"] td')
  const cells = await page.$$('[aria-label="Document body"] td')
  await cells.at(-1)!.click()
  await page.keyboard.press("Tab")
  await page.waitForFunction(
    () => document.querySelectorAll('[aria-label="Document body"] tr').length === 3,
  )
  await page.keyboard.type("Dusk")
  await page.waitForFunction(
    () =>
      document.querySelector('[aria-label="Document body"] tr:last-child')?.textContent === "Dusk",
  )
  await page.click('.rail a[href="/now"]')
  await page.waitForSelector(".view-now")
  await settled()

  // A new ask is a toast and a card on Now; the next one's card comes without the first's.
  const ask = (question: string) => tool<{ ask_id: string }>("ask_user", { question })
  const deep = await ask("Is the harbor bar deep enough at noon?")
  await ran("fx-in", "toast", "harbor bar")
  await ran("fx-fill", "cards", "harbor bar")
  await settled()
  await forget()
  const lamp = await ask("Should the pier lamp stay lit?")
  await ran("fx-fill", "cards-slide", "pier lamp")
  expect(await ranOn("harbor bar")).toEqual([])
  for (const { ask_id } of [deep, lamp]) await tool("withdraw_ask", { ask_id })
  for (const id of [doc.id, other.doc.id, table.doc.id])
    await api(`docs/${id}`, undefined, "DELETE")
}

/** EXA's wordmark stands in the footer, and Settings takes it away for good. */
async function wordmark({ base, page, api }: System) {
  await page.goto(`${base}/settings/appearance`)
  const link = await page.waitForSelector('footer a[aria-label="Execution Associates"]')
  expect(await link!.evaluate((one) => (one as HTMLAnchorElement).href)).toBe(
    "https://execution.associates/",
  )
  await page.click(".exa-mark-row label.switch, label.switch:has([aria-label='Show EXA wordmark'])")
  await page.waitForFunction(() => document.querySelector(".exa-mark") === null)
  for (let tries = 0; tries < 50; tries++) {
    const { appearance } = await api<{ appearance: { exaMark?: boolean } }>("appearance")
    if (appearance.exaMark === false) break
    await Bun.sleep(100)
  }
  await page.reload()
  await page.waitForSelector("footer.usage")
  expect(await page.$(".exa-mark")).toBeNull()
}

/** One ring follows the keyboard, cut where its control is, and gone once focus is in a frame. */
async function focusRing({ base, page }: System) {
  await page.goto(`${base}/settings/appearance`)
  await page.waitForSelector(".exa-mark-row, [data-setting='appearance/exa-mark']")
  await page.focus("input[aria-label='Find a setting']")
  const on = () =>
    page.waitForFunction(() => {
      const ring = document.querySelector(".focus-trace:popover-open")?.getBoundingClientRect()
      const at = document.querySelector("[data-traced]")?.getBoundingClientRect()
      return !!ring && !!at && Math.abs(ring.x + 3 - at.x) < 1 && Math.abs(ring.y + 3 - at.y) < 1
    })
  await page.keyboard.press("Tab")
  await on()
  await page.keyboard.press("Tab")
  await on()
  await page.evaluate(() => {
    const frame = document.createElement("iframe")
    frame.id = "elsewhere"
    frame.srcdoc = "<button>In a frame</button>"
    document.querySelector(".main-body")!.append(frame)
  })
  const frame = await (await page.waitForSelector("#elsewhere"))!.contentFrame()
  await frame!.waitForSelector("button")
  await page.evaluate(() => document.querySelector<HTMLIFrameElement>("#elsewhere")!.focus())
  await page.waitForFunction(() => document.querySelector(".focus-trace:popover-open") === null)
}

/** Many long answers leave their question in view on Now, and a menu's rows fit the menu. */
async function fits({ base, page, tool }: System) {
  const { ask_id } = await tool<{ ask_id: string }>("ask_user", {
    question: "Which way should the harbor lights face?",
    why: "They were set before the pier moved. ".repeat(12),
    options: Array.from({ length: 7 }, (_, n) => ({
      id: `way-${n}`,
      label: `Way ${n}: turn every second lamp toward the outer wall and leave the others as they are, then look again after the next storm`,
    })),
  })
  await page.goto(`${base}/now`)
  await page.waitForSelector(".cards-slide .card-body")
  expect(
    await page.$eval(".cards-slide .card-body", (one) => one.clientHeight),
  ).toBeGreaterThanOrEqual(72)
  await tool("withdraw_ask", { ask_id })
  await (await page.waitForSelector(".rail .new-agent, .rail button[aria-label^='New']"))!.click()
  await page.waitForSelector(".menu .menu-item")
  expect(await page.$eval(".menu-scroll", (one) => one.scrollWidth - one.clientWidth)).toBe(0)
  await page.keyboard.press("Escape")
}

/** A key chosen in Settings works, and stays after a reload. */
export async function run(s: System) {
  const { base, page } = s
  await backdrop(s)
  await dissolve(s)
  await arrives(s)
  await wordmark(s)
  await focusRing(s)
  await fits(s)
  await page.goto(`${base}/settings/appearance/shortcuts`)
  await page.click('button[aria-label="Change Hide or show the sidebar"]')
  await page.waitForSelector('button[aria-label="Cancel Hide or show the sidebar"]')
  // The button is drawn a moment before the keys are listened for.
  await Bun.sleep(250)
  await page.keyboard.down("Control")
  await page.keyboard.down("Shift")
  await page.keyboard.press("E")
  await page.keyboard.up("Shift")
  await page.keyboard.up("Control")
  await page.waitForSelector('button[aria-label="Reset Hide or show the sidebar"]')
  // Kept by throne, not only drawn.
  let keys: unknown
  for (let tries = 0; tries < 50; tries++) {
    keys = (await s.api<{ appearance: { keys?: unknown } }>("appearance")).appearance.keys
    if (keys !== undefined) break
    await Bun.sleep(100)
  }
  expect(keys).toEqual({ sidebar: "mod+shift+e" })

  await page.reload()
  await page.waitForSelector('button[aria-label="Reset Hide or show the sidebar"]')
  await Bun.sleep(250)
  const sidebar = async () => {
    await page.keyboard.down("Control")
    await page.keyboard.down("Shift")
    await page.keyboard.press("E")
    await page.keyboard.up("Shift")
    await page.keyboard.up("Control")
  }
  await page.waitForSelector(".rail", { visible: true })
  await sidebar()
  await page.waitForSelector(".rail-strip", { visible: true })
  await sidebar()
  await page.waitForSelector(".rail", { visible: true })

  // Ctrl+Shift+O opens the creator on the last repository, Ctrl+Shift+P takes it out again.
  await s.tool("set_agent_defaults", { project: `${s.home}/projects/app` })
  await page.goto(`${base}/`)
  await page.waitForSelector(".app")
  await Bun.sleep(250)
  const chord = async (key: "O" | "P") => {
    await page.keyboard.down("Control")
    await page.keyboard.down("Shift")
    await page.keyboard.press(key)
    await page.keyboard.up("Shift")
    await page.keyboard.up("Control")
  }
  await chord("O")
  const asks = (prompt: string) =>
    page.waitForFunction(
      (text) =>
        document.querySelector<HTMLTextAreaElement>(".creator .creator-prompt")?.value === text,
      {},
      prompt,
    )
  await asks("@app ")
  await chord("P")
  await asks("")
}

/** At the debug level each modal that opens or closes is a line in throne's log with what set it off. */
export async function modals(s: System) {
  const { base, page } = s
  const lines = async () =>
    (await readFile(join(s.home, "server.log"), "utf8"))
      .split("\n")
      .filter((line) => line.startsWith("debug: modal "))
  const reports = async () =>
    (await lines()).map((line) => JSON.parse(line.slice(line.indexOf(" {"))) as ModalReport)
  const next = async (after: number, event: ModalReport["event"]) =>
    s.until(async () => {
      const found = (await reports()).slice(after).find((one) => one.event === event)
      return found && { found, seen: (await reports()).length }
    }, `the modal's ${event} line`)
  const answered = () =>
    page.waitForResponse((answer) => new URL(answer.url()).pathname === "/api/debug/modals")

  // Off until it is asked for.
  await page.goto(`${base}/now`)
  await page.waitForSelector(".app")
  await Bun.sleep(250)
  let said = answered()
  await page.keyboard.press("n")
  assert.deepEqual(await (await said).json(), { logged: false })
  await page.waitForSelector(".creator")
  assert.deepEqual(await lines(), [])

  await s.tool("set_server_settings", { settings: { THRONE_LOG_LEVEL: "debug" } })
  await page.goto(`${base}/now`)
  await page.waitForSelector(".app")
  await Bun.sleep(250)

  // A key, with what had the keyboard.
  await page.keyboard.press("n")
  const byKey = await next(0, "opened")
  assert.match(byKey.found.path, /Creator/)
  assert.equal(byKey.found.trigger, "key")
  assert.equal(byKey.found.input?.key, "n")
  assert.equal(byKey.found.input?.focus, "body")
  assert.equal(byKey.found.input?.trusted, true)
  assert.match(byKey.found.chain.join(), /OpenedCreator/)
  assert.equal(byKey.found.page.path, "/now")
  assert.equal(byKey.found.page.visible, true)

  // What is typed never reaches the log, not even as keys.
  await page.waitForSelector(".creator .creator-prompt")
  await page.type(".creator .creator-prompt", "zebra")
  await page.keyboard.press("Escape")
  const closed = await next(byKey.seen, "closed")
  assert.equal(closed.found.path, byKey.found.path)
  assert.ok(closed.found.openFor! > 0)

  // A control, by its hook.
  await page.waitForSelector(".creator", { hidden: true })
  await page.click(".jump")
  const byClick = await next(closed.seen, "opened")
  assert.equal(byClick.found.trigger, "click")
  assert.match(byClick.found.input?.on ?? "", /button\.jump/)
  assert.match(byClick.found.path, /Palette/)
  assert.equal(byClick.found.page.window, byKey.found.page.window)
  await page.keyboard.press("Escape")
  const again = await next(byClick.seen, "closed")

  // A script's press, as Claude's when it drives the page.
  await page.waitForSelector(".modal-popup", { hidden: true })
  await page.evaluate(() => document.querySelector<HTMLElement>(".jump")!.click())
  const byScript = await next(again.seen, "opened")
  assert.equal(byScript.found.input?.trusted, false)

  // One that opens while throne is out of reach is told once it is back, a reload later.
  await page.goto(`${base}/now`)
  await page.waitForSelector(".app")
  await Bun.sleep(250)
  const before = (await reports()).length
  await page.setOfflineMode(true)
  await page.keyboard.press("n")
  await page.waitForSelector(".creator")
  await Bun.sleep(250)
  await page.setOfflineMode(false)
  await page.reload()
  const late = await next(before, "opened")
  assert.equal(late.found.input?.key, "n")
  await page.waitForSelector(".app")
  await Bun.sleep(250)
  await page.keyboard.press("n")
  await page.waitForSelector(".creator")

  const log = (await lines()).join("\n")
  assert.doesNotMatch(log, /zebra|"key":"[zebra]"/)
  if (process.env.THRONE_SHOW_LOG) console.log(log)

  await s.tool("set_server_settings", { settings: { THRONE_LOG_LEVEL: "" } })
  said = answered()
  await page.keyboard.press("Escape")
  assert.deepEqual(await (await said).json(), { logged: false })
}
