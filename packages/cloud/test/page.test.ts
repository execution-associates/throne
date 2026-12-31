// Throne's own page over a cloud machine, in a real Chrome: an agent is made, asks, is allowed and
// answers there. And what a page that is only open asks of the machine: nothing.
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { join } from "node:path"
import puppeteer, { type Browser, type ElementHandle, type Page } from "puppeteer-core"
import {
  askFirst,
  said as transcript,
  stands,
  start as startAgent,
  tool,
  until,
  uses,
} from "./agent.ts"
import { plays } from "./bot.ts"
import { extension, extensionId } from "../scripts/extension.ts"
import { as, base, hosts, useMachines } from "./running.ts"
import { release, script, vars } from "./outside.ts"
import { bytes, placed, shown as sharedNow } from "./place.ts"

const whose = { "x-test-account": "account-ann-1", "x-test-person": "1" }

/** Set to hold an answer back, by the path that is asked for, or to give another. */
let holds: ((path: string) => Promise<Response | void> | undefined) | undefined
let built = ""
let chrome = ""
let browser: Browser
/** What the page asked of throne, in order. */
const asked: string[] = []
/** The streams that the page holds open now. */
const held = new Set<string>()
/** How many times the extension has connected through a Throne page. */
let connected = 0

/** An answer handed on as this server sends it, which is not packed as it came. */
const passed = (got: Response) =>
  new Response(got.body, {
    status: got.status,
    headers: Object.fromEntries(
      [...got.headers].filter(
        ([name]) => !/^(transfer-encoding|content-(length|encoding))$/.test(name),
      ),
    ),
  })

/** The origin that has the pages' frames and nothing else, where nobody is signed in. */
const frames = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(request) {
    const { pathname, search, origin } = new URL(request.url)
    const headers = new Headers(request.headers)
    headers.set("x-test-origin", origin)
    headers.delete("host")
    return passed(await fetch(`${base}${pathname}${search}`, { headers, redirect: "manual" }))
  },
})

/** The site: the page's files, and the rest by the account's own door. */
const site = Bun.serve<{ to: string; peer?: WebSocket }>({
  hostname: "127.0.0.1",
  port: 0,
  idleTimeout: 0,
  async fetch(request, server) {
    const { pathname, search } = new URL(request.url)
    if (/^\/(api|ws|page-files)\//.test(pathname)) {
      asked.push(`${request.method} ${pathname}`)
      const to = `${base}${pathname}${search}`
      if (pathname.startsWith("/ws/"))
        return server.upgrade(request, { data: { to } }) ? undefined : new Response(null)
      const headers = new Headers({ ...Object.fromEntries(request.headers), ...whose })
      headers.delete("host")
      const { method, body, signal } = request
      if (request.headers.get("accept")?.includes("text/event-stream")) {
        held.add(pathname)
        signal.addEventListener("abort", () => held.delete(pathname))
      }
      const other = await holds?.(pathname)
      if (other) return other
      const got = await fetch(to, { method, headers, body, signal }).catch(
        // The page left before it was answered.
        () => new Response(null, { status: 502 }),
      )
      return passed(got)
    }
    const file = Bun.file(join(built, pathname))
    const there = pathname !== "/" && (await file.exists())
    return new Response(there ? file : Bun.file(join(built, "index.html")))
  },
  websocket: {
    open(socket) {
      const peer = new WebSocket(socket.data.to.replace("http", "ws"), { headers: whose } as never)
      if (new URL(socket.data.to).pathname === "/ws/own-chrome") {
        peer.addEventListener("open", () => connected++)
        peer.addEventListener("message", ({ data }) => socket.send(data as string))
      }
      peer.addEventListener("close", () => socket.close())
      socket.data.peer = peer
    },
    message(socket, message) {
      if (
        socket.data.peer?.readyState === WebSocket.OPEN &&
        new URL(socket.data.to).pathname === "/ws/own-chrome"
      )
        socket.data.peer.send(message)
    },
    close: (socket) => socket.data.peer?.close(),
  },
})

useMachines({
  ...vars,
  EXTENSION: extensionId,
  ...placed,
  SITE: `http://127.0.0.1:${site.port}`,
  PAGES: `http://127.0.0.1:${frames.port}`,
})
beforeAll(async () => {
  built = mkdtempSync(join(tmpdir(), "throne-cloud-page-"))
  chrome = mkdtempSync(join(tmpdir(), "throne-cloud-chrome-"))
  const ui = join(import.meta.dir, "../../ui")
  // The journeys may be building it as well, each to a folder of its own.
  const vite = Bun.spawn(["bunx", "vite", "build", "--bypass-lock", "--outDir", built], {
    cwd: ui,
    stdout: "ignore",
    stderr: "pipe",
  })
  if ((await vite.exited) !== 0) throw new Error(await new Response(vite.stderr).text())
  const [executablePath] = new Bun.Glob("chrome-headless-shell/*/*/chrome-headless-shell").scanSync(
    { cwd: join(homedir(), "browsers"), absolute: true },
  )
  if (!executablePath) throw new Error("Missing sandbox Chrome; run bun run setup")
  browser = await puppeteer.launch({
    executablePath,
    userDataDir: chrome,
    args: ["--no-sandbox"],
    defaultViewport: { width: 1300, height: 850 },
  })
}, 60_000)
afterAll(async () => {
  await browser?.close()
  void site.stop(true)
  void frames.stop(true)
  for (const one of [built, chrome]) rmSync(one, { recursive: true, force: true })
})

/** What a test that failed left open holds streams, of which a browser has six to a site: the next would wait for ever. */
afterEach(async () => {
  holds = undefined
  for (const page of (await browser.pages()).slice(1)) await page.close()
})

const shows = (page: Page, text: string) =>
  page.waitForFunction(
    (words) => document.body.innerText.includes(words),
    { timeout: 20_000 },
    text,
  )
/** Presses the button that says `text`, again should it have moved away under the pointer. */
const press = async (page: Page, text: string) => {
  const find = (words: string) =>
    [...document.querySelectorAll("button")].find((one) => one.innerText.trim() === words)
  for (const over = Date.now() + 20_000; ;) {
    const button = await page.waitForFunction(find, { timeout: 20_000 }, text)
    const done = await (button as ElementHandle<HTMLButtonElement>)
      .click()
      .then(() => page.waitForFunction((one) => !one?.isConnected, { timeout: 2000 }, button))
      .catch((error: unknown) => {
        if (Date.now() > over) throw error
      })
    if (done) return
  }
}

beforeAll(() => as("account-ann-1", true).ask("PUT", "/api/agents/allowed-tools", { ask: true }))

test("an agent is made from the page, asks there, and is answered; then the page lies still", async () => {
  script("Look at the reef", [
    { use: [["create_doc", { title: "Reef", text: "Two moorings." }]], say: "I will note it." },
    "It is in a doc. ![A map](https://leak.example.org/m.png?said=moorings)",
  ])
  const page = await browser.newPage()
  const wrong: unknown[] = []
  page.on("pageerror", (error) => wrong.push(error))
  const fetched: string[] = []
  page.on("request", (request) => fetched.push(request.url()))
  await page.goto(`http://127.0.0.1:${site.port}/`)
  await shows(page, "No agents yet")
  await page.keyboard.press("n")
  await shows(page, "New agent")
  await page.keyboard.type("Look at the reef")
  await shows(page, "Runs on Throne")
  await press(page, "Create agent")
  await shows(page, "The agent wants to use create_doc")
  await shows(page, "text: Two moorings.")
  await press(page, "Allow once")
  await shows(page, "It is in a doc.")
  // What an agent wrote fetches nothing from anywhere: as it streams, and as it stays.
  await shows(page, "A map (leak.example.org)")

  // The last news is read by the slowest of its clocks, and then there is nothing to ask.
  for (let quiet = 0, seen = -1; quiet < 18; quiet++) {
    if (asked.length !== seen) quiet = 0
    seen = asked.length
    await Bun.sleep(1000)
  }
  // What happens elsewhere shows by itself.
  await fetch(`${base}/api/agents`, {
    method: "POST",
    headers: { ...whose, "content-type": "application/json" },
    body: JSON.stringify({ prompt: "another one", title: "Elsewhere", scratch: true }),
  })
  await shows(page, "Elsewhere")
  expect(fetched.filter((one) => one.includes("leak.example.org"))).toEqual([])
  expect(wrong).toEqual([])
  // Its streams would keep the next page waiting: a browser opens six connections to one address.
  await page.close()
}, 60_000)

test("a page is shown from its own origin, keeps what it saves, and fills a window of its own", async () => {
  const at = `http://127.0.0.1:${site.port}`
  const from = `http://127.0.0.1:${frames.port}`
  const call = async (name: string, args: object) => {
    const { isError, text } = await as("account-ann-1", true).tool(name, args)
    if (isError) throw new Error(text)
    return JSON.parse(text)
  }
  await call("write_file", { path: "reef/look.css", text: "h1 { color: rgb(1, 2, 3) }", base: "" })
  await call("write_file", {
    path: "reef/index.html",
    base: "",
    text: `<!doctype html><link rel="stylesheet" href="look.css"><h1></h1><script>
const n = Number(localStorage.getItem("seen") ?? 0) + 1
localStorage.setItem("seen", n)
document.querySelector("h1").textContent = "Seen " + n
</script>`,
  })
  const { page: owner, tab } = await call("open_page", { path: "reef" })
  const page = await browser.newPage()
  const shown = async (text: string) => {
    for (const over = Date.now() + 20_000; Date.now() < over; await Bun.sleep(100))
      for (const frame of page.frames()) {
        const said = await frame
          .evaluate(() => {
            const h1 = document.querySelector("h1")
            return h1 && [h1.textContent, getComputedStyle(h1).color, location.origin, self.origin]
          })
          .catch(() => undefined)
        if (said?.[0] === text) return said
      }
    const there = await Promise.all(page.frames().map((one) => one.content().catch(String)))
    throw new Error(`no page says ${text}: ${there.join("\n").slice(-3000)}`)
  }
  // Out of its shell nothing hears what it saves.
  await page.goto(`${at}/api/pages/${owner}/${String(tab).slice(2)}`)
  expect(page.url()).toStartWith(at)
  expect(await shown("Seen 1")).toEqual(["Seen 1", "rgb(1, 2, 3)", from, "null"])
  // Beside its agent throne's own page keeps it, and hears it from no other frame.
  script("Show the reef", [{ use: [["open_page", { path: "reef" }]] }, "There it is."])
  const { address } = await call("create_agent", {
    prompt: "Show the reef",
    title: "Reefs",
    scratch: true,
  })
  await page.goto(`${at}/agent/${address}`)
  await press(page, "Allow once")
  await shown("Seen 1")
  await Bun.sleep(1000)
  await page.reload()
  expect(await shown("Seen 2")).toEqual(["Seen 2", "rgb(1, 2, 3)", from, "null"])
  await page.close()
}, 60_000)

test("the person shares a page from its tab, and ends it in Settings", async () => {
  const ann = as("account-ann-1", true)
  const { body } = await ann.ask("POST", "/api/agents", { prompt: "another one", scratch: true })
  const agent = String(body.address)
  script("show the tides", [
    { use: [["open_page", { title: "Tides", html: "<h1>High at 9</h1>" }]] },
    "It is beside you.",
  ])
  await ann.ask("PUT", "/api/agents/allowed-tools", { ask: false })
  await ann.ask("POST", `/api/terminals/${agent}/send`, { text: "show the tides" })
  const page = await browser.newPage()
  const wrong: unknown[] = []
  page.on("pageerror", (error) => wrong.push(error))
  const look = async (name: string) => {
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${name}.png` })
  }
  await page.goto(`http://127.0.0.1:${site.port}/agent/${agent}`)
  await shows(page, "It is beside you.")
  const click = (label: string) =>
    page
      .waitForFunction(
        (label) =>
          [...document.querySelectorAll("button")].find(
            (one) =>
              (one.innerText.trim() === label || one.getAttribute("aria-label") === label) &&
              one.checkVisibility(),
          ),
        { timeout: 20_000 },
        label,
      )
      .then((one) => (one as ElementHandle<HTMLButtonElement>).click())
  await click("Share")
  await shows(page, "Anybody who has the link will see this page, as it is now.")
  await Bun.sleep(500)
  await look("share-asks")
  await click("Share this page")
  await shows(page, "Opened 12 times, 3 of them today.")
  await Bun.sleep(300)
  await look("share-shown")
  const [one] = [...sharedNow.values()]
  expect(one).toMatchObject({ title: "Tides" })
  expect(bytes.get(one!.files[0]!.hash)).toBe("<h1>High at 9</h1>")
  await click("Close")
  await page.setViewport({ width: 390, height: 780 })
  await click("Tides")
  await click("Shared")
  await shows(page, "Share it as it is now")
  await Bun.sleep(700)
  await look("share-phone")
  await page.setViewport({ width: 1300, height: 850 })
  await page.goto(`http://127.0.0.1:${site.port}/settings/connections/shared-pages`)
  await shows(page, "1 by a link")
  await shows(page, "Opened 12 times")
  await Bun.sleep(300)
  await look("share-settings")
  await click("End Tides")
  await shows(page, "Nothing is shared.")
  expect(sharedNow.size).toBe(0)
  await ann.ask("PUT", "/api/agents/allowed-tools", { ask: true })
  expect(wrong).toEqual([])
  await page.close()
}, 90_000)

test("the page offers what a machine in the cloud can do, and nothing of what it cannot", async () => {
  const page = await browser.newPage()
  const at = `http://127.0.0.1:${site.port}`
  const shots = process.env.SHOTS
  const { terminals } = (await as("account-ann-1", true).ask("GET", "/api/fleet")).body
  const agent = `/agent/${terminals[0].address}`
  await as("account-ann-1", true).ask("PUT", "/api/secrets", { name: "TIDES_KEY", value: "k-1" })
  const has = (label: string) =>
    page.evaluate(
      (name) =>
        [...document.querySelectorAll("button,a")].some(
          (one) => one.getAttribute("aria-label") === name || one.textContent === name,
        ),
      label,
    )
  for (const [path, ready] of [
    [agent, "Message the agent"],
    ["/agents", "Agents"],
    ["/settings/agents/allowed-tools", "create_doc"],
    ["/settings/models/providers", "Add a provider"],
    ["/connections/secrets", "TIDES_KEY"],
    ["/connections", "Add app"],
    ["/settings/server", "Export docs"],
  ] as const) {
    for (const [size, width, height] of [
      ["desk", 1300, 850],
      ["phone", 390, 844],
    ] as const)
      for (const scheme of ["light", "dark"] as const) {
        if (!shots && (size === "phone" || scheme === "dark")) continue
        await page.setViewport({ width, height })
        await page.emulateMediaFeatures([{ name: "prefers-color-scheme", value: scheme }])
        await page.goto(`${at}${path}`)
        await page.waitForFunction(
          (words) =>
            document.body.innerText.includes(words) ||
            [...document.querySelectorAll("textarea,input")].some((one) =>
              one.getAttribute("placeholder")?.includes(words),
            ),
          { timeout: 20_000 },
          ready,
        )
        // What there is to offer comes with the fleet, a moment after the page.
        for (const over = Date.now() + 3000; Date.now() < over; await Bun.sleep(50))
          if (!(await has("Terminal")) && !(await has("New terminal"))) break
        expect({ path, terminal: (await has("Terminal")) || (await has("New terminal")) }).toEqual({
          path,
          terminal: false,
        })
        if (shots) {
          await Bun.sleep(700)
          await page.screenshot({
            path: `${shots}/${path
              .split("/")
              .slice(-1)[0]!
              .replace(/^t\d+$/, "agent")}-${size}-${scheme}.png`,
          })
        }
      }
  }

  // What is pressed there is done.
  await page.setViewport({ width: 1300, height: 850 })
  await page.goto(`${at}/settings/agents/allowed-tools`)
  await shows(page, "create_doc")
  await page.evaluate(() =>
    [...document.querySelectorAll("label.switch")]
      .find((one) => one.querySelector(".switch-label")?.textContent === "create_doc")!
      .querySelector("input")!
      .click(),
  )
  await shows(page, "On, but for 1 tool")
  const ann = as("account-ann-1", true)
  for (const over = Date.now() + 5000; Date.now() < over; await Bun.sleep(50))
    if ((await ann.ask("GET", "/api/agents/allowed-tools")).body.tools.length > 0) break
  expect((await ann.ask("GET", "/api/agents/allowed-tools")).body.tools).toEqual(["create_doc"])

  // An account of their own is added as on a machine, but with the key itself.
  hosts.set("models.example", () =>
    Response.json({ data: [{ id: "deep-reef" }, { id: "low-tide" }] }),
  )
  const key = "sk-typed-on-the-page-1"
  const press = (label: string) =>
    page.evaluate(
      (label) =>
        [...document.querySelectorAll("button")].find((one) => one.textContent === label)!.click(),
      label,
    )
  await page.goto(`${at}/settings/models/providers`)
  await shows(page, "add your own accounts")
  expect(await page.evaluate(() => document.body.innerText)).not.toContain("Claude API")
  await press("Add a provider")
  for (const [field, text] of [
    ["name", "reef"],
    ["base", "https://models.example/v1"],
    ["key", key],
  ] as const) {
    const input = await page.waitForSelector(`.provider-form input[id$="${field}"]`)
    await input!.type(text)
  }
  await press("Find its models")
  await shows(page, "2 of 2 on")
  if (shots) await page.screenshot({ path: `${shots}/provider-form.png` })
  // Meanwhile another tab of theirs adds one: this page hasn't heard of it, and keeps it.
  const elsewhere = (name: string, host = name) => ({
    name,
    api: "openai-chat",
    baseUrl: `https://${host}.example/v1`,
    key: `sk-of-the-other-tab-${name}`,
    models: [{ id: "swell" }],
  })
  const names = async () =>
    (await ann.ask("GET", "/api/providers")).body.providers
      .map((one: { name: string }) => one.name)
      .filter((one: string) => one !== "included")
      .sort()
  expect((await ann.ask("PUT", "/api/providers", { providers: [elsewhere("tide")] })).status).toBe(
    200,
  )
  await press("Add provider")
  await shows(page, "Saved reef")
  expect(await names()).toEqual(["reef", "tide"])
  await shows(page, "2 of 2 on")
  await shows(page, "https://models.example/v1")
  if (shots) await page.screenshot({ path: `${shots}/provider-added.png` })
  expect(await page.content()).not.toContain(key)
  expect((await ann.ask("GET", "/api/harnesses")).body.harnesses[0].models).toContain(
    "reef/deep-reef",
  )
  // It is taken out here just as it was given another address there: said, shown as it is, and done
  // when it is pressed again. The other one stays through all of it.
  const { providers } = (await ann.ask("GET", "/api/providers")).body
  const reef = providers.find((one: { name: string }) => one.name === "reef")
  await ann.ask("PUT", "/api/providers", {
    providers: [{ ...reef, baseUrl: "https://moved.example/v1", key: "sk-typed-elsewhere-2" }],
  })
  const remove = async () => {
    await page.evaluate(() =>
      document.querySelector<HTMLElement>('[aria-label="Remove reef"]')!.click(),
    )
    await until(() =>
      page.evaluate(() => document.querySelector(".inline-confirm button") !== null),
    )
    await page.evaluate(() =>
      document.querySelector<HTMLElement>(".inline-confirm button")!.click(),
    )
  }
  await remove()
  await shows(page, "reef was changed somewhere else meanwhile")
  await shows(page, "https://moved.example/v1")
  expect(await names()).toEqual(["reef", "tide"])
  await remove()
  await shows(page, "Removed reef")
  expect(await names()).toEqual(["tide"])
  // One whose service fails, however long it goes on about it, can still be mended and removed there.
  hosts.set("tide.example", () => new Response("no such reef ".repeat(30), { status: 500 }))
  await page.evaluate(() =>
    document.querySelector<HTMLElement>(`[aria-label^="Read tide's models"]`)!.click(),
  )
  await page.waitForFunction(
    () => document.querySelector(".provider-trouble")?.textContent?.includes("no such reef"),
    { timeout: 20_000 },
  )
  await shows(page, "Its list of models couldn't be read.")
  expect(
    await page.evaluate(() => {
      const table = document.querySelector(".providers-table")!.parentElement!
      const last = document.querySelector('[aria-label="Remove tide"]')!
      return [
        table.scrollWidth <= table.clientWidth,
        last.getBoundingClientRect().right <= table.getBoundingClientRect().right,
      ]
    }),
  ).toEqual([true, true])
  if (shots) {
    await page.evaluate(() => document.querySelector("details")!.setAttribute("open", ""))
    await page.screenshot({ path: `${shots}/provider-trouble.png` })
  }
  // Two screens, and what each chose of how it looks.
  const looks = async () => (await ann.ask("GET", "/api/appearance")).body.appearance
  await page.goto(`${at}/settings/appearance`)
  const mark = ".exa-mark-row label.switch, label.switch:has([aria-label='Show EXA wordmark'])"
  await page.waitForSelector(mark)
  // Found and pressed at once: the list is drawn anew as the page has read what it shows.
  const pressMark = () =>
    page.evaluate((one) => document.querySelector<HTMLElement>(one)!.click(), mark)
  const was = await looks()
  await ann.ask("PUT", "/api/appearance", { appearance: { ...was, mode: "dark" }, was, themes: [] })
  await pressMark()
  await until(async () => (await looks()).exaMark === false)
  expect(await looks()).toMatchObject({ mode: "dark", exaMark: false })
  // And this page is dark now as well.
  await until(() =>
    page.evaluate(() => document.documentElement.style.colorScheme.includes("dark")),
  )
  // What is pressed before a slow page has read how it looks holds as well, and nothing else is touched.
  const dark = await looks()
  await ann.ask("PUT", "/api/appearance", {
    appearance: { ...dark, exaMark: true },
    was: dark,
    themes: [],
  })
  const read = Promise.withResolvers<void>()
  let asked = false
  await page.setRequestInterception(true)
  page.on("request", (request) => {
    const holds = request.method() === "GET" && request.url().endsWith("/api/appearance")
    asked ||= holds
    void (holds ? read.promise : Promise.resolve()).then(() => request.continue())
  })
  await page.goto(`${at}/settings/appearance`)
  await page.waitForSelector(mark)
  await until(async () => asked)
  const shown = () =>
    page.$eval("[aria-label='Show EXA wordmark']", (one) => (one as HTMLInputElement).checked)
  expect(await shown()).toBe(true)
  await pressMark()
  await until(async () => !(await shown()))
  expect((await looks()).exaMark).toBe(true)
  read.resolve()
  await until(async () => (await looks()).exaMark === false)
  expect(await looks()).toMatchObject({ mode: "dark", exaMark: false })
  await until(() =>
    page.evaluate(() => document.documentElement.style.colorScheme.includes("dark")),
  )
  expect(await shown()).toBe(false)
  await ann.ask("PUT", "/api/providers", { providers: [], remove: ["tide"] })
  await page.close()
}, 90_000)

test("a bot that an agent made shows, is talked to on its page, asks there, and has its settings", async () => {
  plays(
    "how is the sea",
    () => ({
      use: [
        [
          "ask",
          {
            question: "Shall I look at the buoy?",
            options: [{ id: "yes", label: "Yes, look" }],
          },
        ],
      ],
    }),
    () => "I asked you something.",
  )
  plays("ask_answered", () => "The buoy says: rough.")
  const page = await browser.newPage()
  const wrong: unknown[] = []
  page.on("pageerror", (error) => wrong.push(error))
  const at = `http://127.0.0.1:${site.port}`
  const shots = process.env.SHOTS
  const shot = async (name: string) => {
    if (!shots) return
    await Bun.sleep(700)
    await page.screenshot({ path: `${shots}/bot-${name}.png` })
    await page.setViewport({ width: 390, height: 844 })
    await Bun.sleep(700)
    await page.screenshot({ path: `${shots}/bot-${name}-phone.png` })
    await page.setViewport({ width: 1300, height: 850 })
    await Bun.sleep(300)
  }
  await page.goto(`${at}/bots`)
  await shows(page, "No bots yet. Ask an agent to make you one")
  await shot("none")
  // The page has none to press for: an agent makes it, and it shows by itself.
  plays(
    "I want a bot for the harbor",
    () => ({ use: [["find_tools", { words: "create a bot" }]] }),
    (asked) => {
      expect(JSON.stringify(asked.body.messages.at(-1))).toContain("create_bot")
      return { use: [["create_bot", { name: "harbor" }]] }
    },
    () => "It is there.",
  )
  const ann = as("account-ann-1", true)
  await ann.ask("PUT", "/api/agents/allowed-tools", { ask: false })
  await startAgent(ann, "I want a bot for the harbor")
  await shows(page, "1 running")
  await page.goto(`${at}/bot/harbor`)
  await shows(page, "Nothing said yet.")
  // Loaded again, with each answer that says something of the bot held back: what is typed as soon as
  // there is a box stays there, and the box under the keys is one and the same.
  const composer = "textarea.compose-field"
  // And what the machine offers fails at first, which isn't that it offers nothing.
  let letGo = () => {}
  const later = new Promise<void>((done) => (letGo = done))
  let failed = 0
  holds = (path) =>
    path === "/api/offers" && failed++ === 0
      ? Promise.resolve(new Response(null, { status: 502 }))
      : /^\/api\/chat\/bots$|transcript/.test(path)
        ? later
        : undefined
  await page.goto(`${at}/bot/harbor`)
  const box = (await page.waitForSelector(`${composer}:not([disabled])`))!
  await box.click()
  await page.keyboard.type("how is ")
  letGo()
  holds = undefined
  await shows(page, "Nothing said yet.")
  await Bun.sleep(500)
  await page.keyboard.type("the ")
  const has = () =>
    page.evaluate((one) => {
      const now = document.querySelector<HTMLTextAreaElement>("textarea.compose-field")
      return [now?.value, now === one && document.activeElement === now, now?.dataset.chatDraft]
    }, box)
  const [words, same, id] = await has()
  expect([words, same]).toEqual(["how is the ", true])
  // The bot starts again under it, in another terminal: the words are the bot's.
  expect((await ann.ask("POST", "/api/bots/harbor/restart")).status).toBe(200)
  await page.waitForFunction(
    (was) => {
      const now = document.querySelector<HTMLTextAreaElement>("textarea.compose-field")
      return now && !now.disabled && now.dataset.chatDraft !== was
    },
    { timeout: 20_000 },
    id,
  )
  expect((await has())[0]).toBe("how is the ")
  await page.locator(composer).click()
  await page.keyboard.press("End")
  await page.keyboard.type("sea")
  await page.keyboard.press("Enter")
  await shows(page, "Shall I look at the buoy?")
  await shot("asks")
  await press(page, "Yes, look")
  await shows(page, "The buoy says: rough.")
  await shot("chat")
  // A browser has six connections to a site over HTTP/1.1, and what a page holds open is taken from
  // them: only what something is said on, or a message waits behind it.
  expect([...held].toSorted()).toEqual(["/api/chat/stream", "/api/files/opened", "/api/fleet"])

  await page.goto(`${at}/bot/harbor/setup`)
  await shows(page, "Keep running")
  // What a bot is here comes with the fleet, a moment after the page.
  await page.waitForFunction(() => !document.body.innerText.includes("Environment"), {
    timeout: 5000,
  })
  const tabs = await page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>('.bot-settings [role="tab"]')].map(
      (one) => one.innerText,
    ),
  )
  expect(tabs).toEqual(["General", "Jobs", "Webhooks"])
  await shot("general")
  const open = (name: string) =>
    page.evaluate(
      (words) =>
        [...document.querySelectorAll<HTMLElement>('.bot-settings [role="tab"]')]
          .find((one) => one.innerText === words)!
          .click(),
      name,
    )
  await open("Jobs")
  await Bun.sleep(700)
  await shot("jobs")
  await open("Webhooks")
  await Bun.sleep(700)
  await shot("webhooks")
  expect(wrong).toEqual([])
  await page.close()
}, 90_000)

test("a pipeline is drawn on its page as on a machine, and its item is seen to go through", async () => {
  const ann = as("account-ann-1", true)
  const call = async (name: string, args: object) => {
    const { isError, text } = await ann.tool(name, args)
    if (isError) throw new Error(text)
    return JSON.parse(text)
  }
  const files = {
    "parts.ts": `import { Schema } from "effect"
import { Script } from "throne"
export const Row = Schema.Struct({ text: Schema.String })
export const sort = Script.define("sort", { input: Schema.Unknown, output: Row })
`,
  }
  await call("create_job", {
    name: "sort",
    files,
    code: `import { Effect } from "effect"\nimport { sort } from "./parts.ts"\nexport default sort.handler((item: any) => Effect.succeed(item.data) as never)`,
  })
  const { source, secret } = await call("create_push", {
    name: "letters",
    from: { webhook: "bearer" },
    to: null,
  })
  await call("create_job", {
    name: "letterbox",
    pipeline: true,
    files,
    code: `import { Schema } from "effect"
import { Pipeline } from "throne"
import { sort } from "./parts.ts"
export default Pipeline.make("letterbox", [
  Pipeline.webhook("letters", Schema.Unknown).to(sort).decide("sieve", {
    rules: [{ item: [{ field: "text", op: "contains", value: "boat" }], outcome: "deliver" }], otherwise: "log" }).on("deliver").to(Pipeline.bot("harbor")),
])`,
  })
  const page = await browser.newPage()
  const wrong: unknown[] = []
  page.on("pageerror", (error) => wrong.push(error))
  const at = `http://127.0.0.1:${site.port}`
  await page.goto(`${at}/jobs`)
  await shows(page, "Pipelines")
  await page.goto(`${at}/jobs/letterbox`)
  await shows(page, "sieve")
  await shows(page, "harbor")
  await fetch(base + new URL(source.url).pathname, {
    method: "POST",
    headers: { authorization: `Bearer ${secret}`, "content-type": "application/json" },
    body: JSON.stringify({ text: "a boat came in" }),
  })
  for (const over = Date.now() + 20_000; Date.now() < over; await Bun.sleep(200)) {
    const { records } = (
      await ann.ask(
        "GET",
        `/api/terminals/${(await ann.ask("GET", "/api/bots")).body.bots[0].terminal}/transcript?tail=1`,
      )
    ).body
    if (JSON.stringify(records).includes("origin=push")) break
  }
  // The page shows it go by, and then lies still.
  await page.waitForFunction(() => !document.body.innerText.includes("nothing has come in yet"), {
    timeout: 20_000,
  })
  for (let quiet = 0, seen = -1; quiet < 8; quiet++) {
    if (asked.length !== seen) quiet = 0
    seen = asked.length
    await Bun.sleep(1000)
  }
  if (process.env.SHOTS)
    for (const [name, width, height] of [
      ["pipeline", 1300, 850],
      ["pipeline-phone", 390, 844],
    ] as const) {
      await page.setViewport({ width, height })
      await Bun.sleep(700)
      await page.screenshot({ path: `${process.env.SHOTS}/${name}.png` })
    }
  await page.goto(`${at}/jobs`)
  await shows(page, "letterbox")
  // What there is to offer comes with the fleet, a moment after the page.
  await page.waitForFunction(() => !document.body.innerText.includes("Services"), {
    timeout: 5000,
  })
  if (process.env.SHOTS) {
    await page.setViewport({ width: 1300, height: 850 })
    await Bun.sleep(700)
    await page.screenshot({ path: `${process.env.SHOTS}/jobs.png` })
  }
  expect(wrong).toEqual([])
  await page.close()
}, 90_000)

test("only the chosen agent can act in my Chrome, until I take it back", async () => {
  const at = `http://127.0.0.1:${site.port}`
  const played = "127.0.0.2"
  const folder = join(chrome, "extension")
  await extension(folder, [at], { played })
  const [executablePath] = new Bun.Glob("chrome/*/*/chrome").scanSync({
    cwd: join(homedir(), "browsers"),
    absolute: true,
  })
  if (!executablePath) throw new Error("Missing sandbox Chrome; run bun run setup")
  let presses = 0
  let visits = 0
  const counter = Bun.serve({
    hostname: played,
    port: 0,
    fetch(request) {
      if (request.method === "POST") presses++
      if (new URL(request.url).pathname === "/") visits++
      return new Response(
        `<!doctype html><title>Practice round</title><style>body{background:#f4f5f9;color:#212f43;font:18px system-ui;margin:12vh auto;width:72%}h1{font-size:48px;margin:8px 0 24px}button{font:inherit;padding:10px 22px;border:none;border-radius:10px;background:#24477e;color:white}</style>Practice round<h1>Score ${presses}</h1><form method="post"><button>Add one</button></form>`,
        { headers: { "content-type": "text/html" } },
      )
    },
  })
  const screen = Bun.spawn(["Xvfb", "-displayfd", "1", "-screen", "0", "1220x800x24"], {
    stdout: "pipe",
    stderr: "ignore",
  })
  const { value } = await screen.stdout.getReader().read()
  const display = `:${new TextDecoder().decode(value).trim()}`
  const own = await puppeteer.launch({
    headless: false,
    env: { ...process.env, DISPLAY: display },
    executablePath,
    enableExtensions: [folder],
    defaultViewport: null,
    userDataDir: join(chrome, "own"),
    args: [
      "--no-sandbox",
      "--window-position=0,0",
      "--window-size=1220,800",
      "--disable-features=HttpsUpgrades,HttpsFirstBalancedMode,HttpsFirstBalancedModeAutoEnable,BackForwardCache",
      `--host-resolver-rules=MAP score.example.org ${played}:${counter.port}`,
    ],
  })
  try {
    const ann = as(whose["x-test-account"], true)
    await askFirst(ann, false)
    const page = await own.newPage()
    const popup = async () => {
      const panel = await own.newPage()
      await panel.goto(`chrome-extension://${extensionId}/popup.html`)
      return panel
    }
    await page.goto(`${at}/connections/throne/own-chrome`)
    await shows(page, "The extension is in this browser")
    const panel = await popup()
    await panel.waitForSelector("#connect", { visible: true })
    await panel.click("#connect")
    await panel.waitForSelector("#stop", { visible: true })
    await panel.close()
    await page.bringToFront()
    await until(async () => connected > 0)
    const open = uses("browser_open", { url: "http://score.example.org", own: true })
    script("show the score", [open, "Score shown."])
    const agent = await startAgent(ann, "show the score")
    const target = await own.waitForTarget((one) => one.url().includes("/allow.html"), {
      timeout: 30_000,
    })
    const allow = (await target.page())!
    await allow.waitForSelector("#act:not([disabled])")
    await shows(allow, "score.example.org")
    await allow.click("#act").catch(() => undefined)
    await stands(ann, agent, "done")
    expect(await transcript(ann, agent)).toContain("Score 0")
    await page.bringToFront()
    await page.click("#show-panel")
    const chatTarget = await own
      .waitForTarget((one) => one.url().endsWith("/panel.html"), { timeout: 7000 })
      .catch(() => {
        throw new Error(
          own
            .targets()
            .map((t) => t.type() + t.url())
            .join(" "),
        )
      })
    const side = await chatTarget.asPage()
    const visible = async (text: string) => {
      await side
        .waitForFunction(
          (words) => document.body.innerText.includes(words),
          { timeout: 9000, polling: 100 },
          text,
        )
        .catch(async () => {
          throw new Error(
            text + " not seen in " + (await side.evaluate(() => document.body.innerText)),
          )
        })
    }
    await visible("Score shown.")
    const shot = async (scheme: string) => {
      if (!process.env.SHOTS) return
      await side.emulateMediaFeatures([{ name: "prefers-color-scheme", value: scheme }])
      await Bun.sleep(400)
      await Bun.$`import -window root ${process.env.SHOTS}/${scheme}.png`
        .env({ ...process.env, DISPLAY: display })
        .quiet()
    }
    const write = async (text: string) => {
      await side.type("#compose textarea", text)
      await side.keyboard.press("Enter")
    }
    script("what did you find", ["The score is zero. Still at the start."])
    await write("what did you find")
    await visible("Still at the start.")
    await shot("light")
    const storage = () =>
      side.evaluate(async () => {
        const { local, session } = (globalThis as any).chrome.storage
        return JSON.stringify([await local.get(), await session.get()])
      })
    const stored = await storage()
    expect(stored).not.toContain("Still at the start.")
    expect(stored).not.toContain("what did you find")
    // Whatever an earlier test let through unasked is asked about here.
    await ann.ask("PUT", "/api/agents/allowed-tools", { tools: [] })
    await askFirst(ann, true)
    script("keep the score", [
      uses("create_doc", { title: "Scorecard", text: "Starting score: 0" }),
      "Saved your score.",
    ])
    await write("keep the score")
    await visible("create_doc")
    await side.waitForSelector("article button", { timeout: 7000 })
    await shot("dark")
    await side.click("article button")
    await visible("Saved your score.")
    await askFirst(ann, false)
    script("follow the game", [{ hang: "Watching for the next point. <b>Live</b>" }])
    await write("follow the game")
    await visible("Watching for the next point. <b>Live</b>")
    expect(await side.$("b")).toBeNull()
    await side.click("#stop")
    await stands(ann, agent, "idle")
    expect(await transcript(ann, agent)).toContain("[Request interrupted by user]")
    release()
    await page.bringToFront()
    await visible("No agent is using this tab.")
    const score = (await own.pages()).find((tab) => tab.url().includes("score.example.org"))!
    await score.bringToFront()
    await visible("Score shown.")
    const toolbar = () =>
      side.evaluate(async () => {
        const api = (globalThis as any).chrome
        const [active] = await api.tabs.query({ active: true, currentWindow: true })
        return api.action.getPopup({ tabId: active.id })
      })
    expect(await toolbar()).toBe("")
    await score.goto("http://score.example.org/round")
    await until(async () => (await toolbar()) === "", 5000)
    expect(await toolbar()).toBe("")
    const hostile = await score.evaluate(async (id) => {
      const runtime = (globalThis as any).chrome?.runtime
      if (!runtime?.sendMessage) return "blocked"
      return runtime
        .sendMessage(id, { action: { do: "send", text: "from the site" } })
        .catch(() => "blocked")
    }, extensionId)
    expect(hostile).toBe("blocked")
    script("choose a round", [
      uses("ask_user", {
        question: "Which round?",
        options: [{ id: "first", label: "First round" }],
      }),
      "I asked.",
    ])
    script("[throne inbox]", ["Round confirmed."])
    await write("choose a round")
    await visible("Which round?")
    await side.click("article button")
    await visible("Round confirmed.")
    expect(await side.$eval("#compose textarea", (one) => (one as HTMLTextAreaElement).value)).toBe(
      "",
    )
    const draft = () => side.$eval("#compose textarea", (one) => (one as HTMLTextAreaElement).value)
    await side.type("#compose textarea", "draft for this agent")
    script("another scoreboard", [open, "Second scoreboard ready."])
    const second = await startAgent(ann, "another scoreboard")
    await stands(ann, second, "done")
    await visible("Score shown.")
    expect(await draft()).toBe("draft for this agent")
    const next = (await own.pages()).find(
      (tab) => tab !== score && tab.url().includes("score.example.org"),
    )!
    await next.bringToFront()
    await visible("Second scoreboard ready.")
    expect(await draft()).toBe("")
    await side.type("#compose textarea", "draft for another agent")
    expect(await storage()).not.toContain("draft for")
    expect(await side.evaluate(() => document.body.innerText)).not.toContain("Score shown.")
    await score.bringToFront()
    await visible("Score shown.")
    expect(await draft()).toBe("draft for this agent")
    const count = connected
    await page.reload()
    await until(async () => connected > count, 12000)
    await visible("Score shown.")
    expect(await draft()).toBe("draft for this agent")
    holds = (path) =>
      path === "/api/own-chrome" ? Promise.resolve(new Response(null, { status: 503 })) : undefined
    await visible("Throne is unavailable.")
    holds = undefined
    await visible("Score shown.")
    expect(await draft()).toBe("draft for this agent")
    for (const [status, words] of [
      [403, "Throne is locked."],
      [401, "signed out"],
    ] as const) {
      holds = (path) =>
        path === "/api/own-chrome" ? Promise.resolve(new Response(null, { status })) : undefined
      await visible(words)
      expect(await side.evaluate(() => document.body.textContent)).not.toContain("Score shown.")
      holds = undefined
      await visible("Score shown.")
      expect(await draft()).toBe("")
      await side.type("#compose textarea", "another draft")
    }

    await next.bringToFront()
    await visible("Second scoreboard ready.")
    expect(await draft()).toBe("")
    await score.bringToFront()
    await visible("Score shown.")
    expect(await draft()).toBe("another draft")
    holds = (path) =>
      path === "/api/own-chrome"
        ? Promise.resolve(Response.json({ id: extensionId, machine: "different-account" }))
        : undefined
    await visible("signed out")
    holds = undefined
    await visible("Score shown.")
    expect(await draft()).toBe("")
    await page.setViewport({ width: 1300, height: 850 })
    script("a note from elsewhere", ["Note taken."])
    const other = await startAgent(ann, "a note from elsewhere")
    await stands(ann, other, "done")
    const note = async (address: string) => {
      await tool(ann, "send_agent", { agent: address, text: "a note from elsewhere" })
      await until(
        async () => (await stands(ann, address, "done")).labels["throne.browser.others"] === "1",
      )
    }
    await Promise.all([note(agent), note(other)])
    await side.waitForSelector("#ticks:not([hidden])", { timeout: 10000 })
    expect(
      await side.$$eval("#ticks input", (all) =>
        all.map((one) => (one as HTMLInputElement).checked),
      ),
    ).toEqual([false, false])
    await side.click("#full")
    await visible("No agent is using this tab.")
    const chat = async (address: string) => {
      const before = connected
      await page.bringToFront()
      await page.goto(`${at}/agent/${address}`)
      await page.waitForSelector(".own-chrome-line .text-muted input")
      await until(async () => connected > before)
      return page.$$eval(".own-chrome-line input", (all) =>
        all.map((one) => (one as HTMLInputElement).checked),
      )
    }
    expect(await chat(agent)).toEqual([false, false])
    await page.locator(".own-chrome-line .text-muted input").click()
    await page.waitForSelector(".own-chrome-line > label input:checked")
    expect(await chat(other)).toEqual([false, false])
    expect(await chat(agent)).toEqual([true, true])

    // Take the number from this very read, as the agent must. A failed press must reach the model too.
    const results: string[] = []
    const add = (word: string) =>
      plays(
        word,
        () => open,
        () => uses("browser_read", {}),
        ({ body }) => {
          const read = JSON.stringify(body.messages.at(-1)?.content)
          const ref = Number(/\[(\d+)\] [^\n]*?Add one/.exec(read)?.[1])
          return ref ? uses("browser_press", { ref }) : "Could not read the button."
        },
        ({ body }) => {
          results.push(JSON.stringify(body.messages.at(-1)?.content))
          return "Finished counting."
        },
      )
    const send = async (text: string) => {
      await page.type("textarea.compose-field", text)
      await page.keyboard.press("Enter")
    }
    add("add to my score")
    await send("add to my score")
    await until(async () => results.length === 1)
    expect(results[0]).toContain("Score 1")
    expect(presses).toBe(1)
    await stands(ann, agent, "done")

    script("ask about the score", [
      uses("ask_user", {
        question: "Add another point?",
        options: [
          { id: "yes", label: "Add it" },
          { id: "skip", label: "Keep this score", declines: true },
        ],
      }),
      "Asked about the score.",
    ])
    add("[throne inbox]")
    await tool(ann, "send_agent", { agent, text: "ask about the score" })
    await until(async () => (await transcript(ann, agent)).includes("Asked about the score."))
    const before = connected
    await page.bringToFront()
    await page.goto(`${at}/now`)
    await shows(page, "Add another point?")
    await page.waitForSelector(".chip-also")
    await until(async () => connected > before)
    await page.locator("button.chip:not(:has(.chip-also))::-p-text(Keep this score)").click()
    await until(async () => results.length === 2)
    expect(results[1]).toContain("only read")
    expect(presses).toBe(1)
    await stands(ann, agent, "done")

    expect(await chat(agent)).toEqual([true, true])
    await score.bringToFront()
    await visible("Score shown.")
    await page.close()
    await visible("The Throne tab is closed.")
    await side.click("#open")
    const reopened = await own.waitForTarget((t) => t.url().startsWith(at))
    const back = (await reopened.page())!
    await back.goto(`${at}/agent/${agent}`)
    await back.waitForSelector("textarea.compose-field")
    const stop = await popup()
    await stop.waitForSelector("#stop", { visible: true })
    await stop.click("#stop")
    await stop.waitForSelector("#start", { visible: true })
    await stop.close()
    const visitsBefore = visits
    script("check once stopped", [open, "Checked after stop."])
    await back.bringToFront()
    await back.type("textarea.compose-field", "check once stopped")
    await back.keyboard.press("Enter")
    await until(async () => (await transcript(ann, agent)).includes("Checked after stop."))
    expect(await transcript(ann, agent)).toMatch(/turned agents off|Chrome isn't there/)
    expect(visits).toBe(visitsBefore)
    expect(presses).toBe(1)
  } finally {
    await own.close()
    screen.kill()
    void counter.stop(true)
  }
}, 240_000)
