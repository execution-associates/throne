// The person's own Chrome with Throne's extension in it (extension/), as they and their agents use it:
// a whole Chrome, whose pages, windows and buttons are the real ones. A page at the site's address asks
// what an agent would.
import { afterAll, beforeAll, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { join } from "node:path"
import puppeteer, { type Browser, type Page } from "puppeteer-core"
import { careful, fresh, never, reachOf, siteOf, typedSite } from "../extension/rules.ts"
import { extension, extensionId } from "../scripts/extension.ts"

const html = (title: string, body: string) =>
  new Response(`<!doctype html><title>${title}</title><h1>${title}</h1>${body}`, {
    headers: { "content-type": "text/html" },
  })
const shop = { orders: 0, asked: [] as string[] }
const sites = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(request) {
    const { pathname } = new URL(request.url)
    const host = request.headers.get("host") ?? ""
    shop.asked.push(`${host}${pathname}`)
    if (pathname === "/order") {
      shop.orders++
      return html("Ordered", "<p>On its way.</p>")
    }
    if (pathname === "/more") return html("More", "<p>What else there is.</p>")
    if (pathname === "/away")
      return new Response(null, { status: 302, headers: { location: "http://other.example.org/" } })
    if (host.startsWith("other")) return html("Other", "<p>What only its person was to see.</p>")
    return html(
      "Shop",
      `<p>Hello, Ann.</p><a href="/more">More</a> <a href="/away">Away</a>
      <form action="/order"><label>How many <input name="n"></label><label>Password <input type="password" name="p"></label><button>Order</button></form>
      <button onclick="window.open('/more')">A window</button>`,
    )
  },
})
/** Throne's page, as much of it as the extension knows: where it is. */
const site = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch: () => html("Throne", ""),
})
const [executablePath] = new Bun.Glob("chrome/*/*/chrome").scanSync({
  cwd: join(homedir(), "browsers"),
  absolute: true,
})
let folder = ""
let browser: Browser
let throne: Page
beforeAll(async () => {
  if (!executablePath) throw new Error("Missing sandbox Chrome; run bun run setup")
  folder = mkdtempSync(join(tmpdir(), "throne-own-"))
  await extension(join(folder, "extension"), [`http://127.0.0.1:${site.port}`])
  browser = await puppeteer.launch({
    executablePath,
    userDataDir: join(folder, "chrome"),
    enableExtensions: [join(folder, "extension")],
    args: [
      "--no-sandbox",
      // The test's sites are plain ones, which Chrome would ask its person about.
      "--disable-features=HttpsUpgrades,HttpsFirstBalancedMode,HttpsFirstBalancedModeAutoEnable",
      `--host-resolver-rules=MAP *.example.org 127.0.0.1:${sites.port}`,
    ],
  })
  throne = await browser.newPage()
  await throne.goto(`http://127.0.0.1:${site.port}/`)
}, 60_000)
afterAll(async () => {
  await browser?.close()
  void sites.stop(true)
  void site.stop(true)
  if (folder) rmSync(folder, { recursive: true, force: true })
})

type Got = { value?: any; error?: string }
const sends = (page: Page, message: object) =>
  page.evaluate(
    (id, message) =>
      new Promise<Got>((done) => {
        const { runtime } = (globalThis as any).chrome ?? {}
        if (!runtime?.sendMessage) return done({ error: "no way to it" })
        runtime.sendMessage(id, message, (got: Got) => done(got ?? { error: "no answer" }))
      }),
    extensionId,
    message,
  )
const says = (what: object, agent = "t1") =>
  sends(throne, { machine: "m1", account: "ann@example.org", agent, title: "Lamps", ...what })
const text = ({ value, error }: Got) => error ?? [value.says, value.page, value.no].join("\n")
const refOf = (got: Got, name: string) =>
  Number([...text(got).matchAll(/\[(\d+)\] [^\n]*?"([^"]*)"/g)].find((one) => one[2] === name)?.[1])
/** The extension's own window, and a press in it by the person's hand. */
const popup = async (work: (page: Page) => Promise<unknown>) => {
  const page = await browser.newPage()
  await page.goto(`chrome-extension://${extensionId}/popup.html`)
  await page.waitForFunction(() => document.querySelector("#state")?.textContent !== "")
  await work(page)
  await Bun.sleep(200)
  await page.close()
}
/** The window that asks for a site, once it is there, and what the person presses in it. */
const allows = async (button: "read" | "act" | "no") => {
  const target = await browser.waitForTarget((one) => one.url().includes("/allow.html"), {
    timeout: 15_000,
  })
  const page = (await target.page())!
  await page.waitForSelector(`#${button}:not([disabled])`)
  const asked = await page.evaluate(() => document.body.innerText)
  await page.click(`#${button}`).catch(() => undefined)
  return asked
}
const settings = async () => {
  let kept: any
  await popup(async (page) => {
    kept = await page.evaluate(
      async () => (await (globalThis as any).chrome.storage.local.get("settings")).settings,
    )
  })
  return kept
}

test("which sites an agent may have, whatever anybody says", () => {
  const own = ["throne.example"]
  for (const at of [
    "chrome://settings/",
    "file:///etc/passwd",
    "http://192.168.1.1/",
    "http://127.0.0.1:9222/",
    "http://[::1]/",
    "http://router/",
    "http://printer.local/",
    "http://nas.home/",
    "https://throne.example/",
    "https://me.throne.example./",
    "https://chromewebstore.google.com/detail/x",
  ])
    expect([at, never(new URL(at), own)]).toEqual([at, expect.any(String)])
  expect(never(new URL("https://shop.example.org/"), own)).toBeUndefined()
  for (const one of ["mail.example.org", "accounts.google.com", "paypal.com", "mybank.example"])
    expect([one, careful(one)]).toEqual([one, true])
  expect(careful("shop.example.org")).toBe(false)
  expect(typedSite(" www.Example.org/path ", own)).toBe("example.org")
  expect(typedSite("192.168.1.1", own)).toBeUndefined()
  // A site is its whole name: one that merely ends or begins like it is another.
  const sites = { "example.org": "act" } as const
  for (const one of [
    "https://example.org.evil.net/",
    "https://evil-example.org/",
    "https://a.example.org/",
  ])
    expect(reachOf({ ...fresh, sites }, siteOf(new URL(one)))).toBeUndefined()
  expect(reachOf({ ...fresh, sites }, siteOf(new URL("https://www.example.org/")))).toBe("act")
  expect(reachOf(fresh, "constructor")).toBeUndefined()
})

test("nobody's agents get anywhere until the person says whose, and then on the sites they press", async () => {
  expect((await says({ do: "hello" })).value).toMatchObject({ connected: false, on: false })
  expect(text(await says({ do: "open", url: "http://shop.example.org" }))).toContain(
    "turned agents off",
  )
  expect(shop.asked).toEqual([])
  await popup(async (page) => {
    expect(await page.$eval("#connect", (one) => one.textContent)).toContain("ann@example.org")
    // A press that no hand made is none.
    await page.$eval("#connect", (one) => (one as HTMLElement).click())
    await Bun.sleep(200)
    expect(await page.$eval("#connect", (one) => (one as HTMLElement).hidden)).toBe(false)
    await page.click("#connect")
  })
  expect((await says({ do: "hello" })).value).toMatchObject({ connected: true, on: true })
  // Another account at the same throne has no part in it.
  expect(text(await says({ do: "read", machine: "m2" }))).toContain("turned agents off")

  const opened = says({ do: "open", url: "http://shop.example.org" })
  const asked = await allows("read")
  expect(asked).toContain("shop.example.org")
  expect(asked).toContain('"Lamps" in Throne')
  const got = await opened
  expect(text(got)).toContain("Hello, Ann.")
  expect(text(got)).toContain("where you may only read")
  // It may follow a link to a page of the site, and nothing else.
  expect(text(await says({ do: "press", ref: refOf(got, "Order") }))).toContain("only read")
  expect(
    text(await says({ do: "type", ref: refOf(got, "How many"), text: "2", enter: true })),
  ).toContain("only read")
  expect(shop.orders).toBe(0)
  expect(text(await says({ do: "press", ref: refOf(got, "More") }))).toContain(
    "What else there is.",
  )
}, 60_000)

test("with May act it types and presses; passwords stay the person's, and a site that isn't listed is not seen", async () => {
  await popup((page) => page.click("#sites button"))
  expect((await settings()).sites).toEqual({ "shop.example.org": "act" })
  let got = await says({ do: "open", url: "http://shop.example.org" })
  expect(text(got)).toContain("signed in as they are there")
  expect(
    text(await says({ do: "type", ref: refOf(got, "Password"), text: "x", enter: false })),
  ).toContain("Only the person types passwords")
  // The page as it is now names its fields anew.
  got = await says({ do: "read" })
  got = await says({ do: "type", ref: refOf(got, "How many"), text: "2", enter: false })
  expect(text(got)).toContain('"How many" = "2"')
  expect(text(await says({ do: "press", ref: refOf(got, "Order") }))).toContain("On its way.")
  expect(shop.orders).toBe(1)
  got = await says({ do: "open", url: "http://shop.example.org" })
  const away = await says({ do: "press", ref: refOf(got, "Away") })
  expect(text(away)).toContain("not on the person's list")
  expect(text(await says({ do: "read" }))).not.toContain("What only its person was to see.")
  // Nothing answers there: that is said, and no page of Chrome's own is read.
  expect(text(await says({ do: "open", url: "https://shop.example.org" }))).toContain(
    "did not open",
  )
  // The person says no: it isn't asked again at once.
  const again = says({ do: "open", url: "http://other.example.org" })
  await allows("no")
  expect(text(await again)).toContain("didn't put other.example.org on the list")
  expect(text(await says({ do: "open", url: "http://other.example.org" }))).toContain("didn't put")
}, 90_000)

test("only tabs of the group, no page but throne's asks, and nobody but the person turns the limit off", async () => {
  // Another site's page has no way to the extension, and another agent no way to this one's tab.
  const other = await browser.newPage()
  await other.goto("http://shop.example.org/")
  expect(await sends(other, { do: "hello", machine: "m1", account: "x" })).toEqual({
    error: expect.stringMatching(/no way to it|no answer/),
  })
  expect(text(await says({ do: "read" }, "t2"))).toContain("no tab for you")
  // What isn't one of the things to ask changes nothing.
  for (const what of [
    { do: "limited", limited: false },
    { do: "change", settings: { limited: false, on: true } },
    { answered: "other.example.org" },
  ])
    await says(what)
  expect(await settings()).toMatchObject({ limited: true, sites: { "shop.example.org": "act" } })
  await popup(async (page) => {
    await page.$eval("#limited", (one) => (one as HTMLElement).click())
    await Bun.sleep(200)
  })
  expect((await settings()).limited).toBe(true)
  await popup((page) => page.click("#limited"))
  expect((await settings()).limited).toBe(false)
  // Off, any site: but never what is at home, throne's own or the browser's own.
  expect(text(await says({ do: "open", url: "http://other.example.org" }))).toContain(
    "What only its person",
  )
  for (const url of [
    "http://192.168.1.1/",
    "localhost:9222",
    `http://127.0.0.1:${site.port}/`,
    "chrome://settings",
  ])
    expect([url, text(await says({ do: "open", url }))]).toEqual([
      url,
      expect.stringMatching(/Only (sites on the public web|web pages)|own pages/),
    ])
  await popup((page) => page.click("#limited"))
  await other.close()
}, 90_000)

test("stopped by one press, at once, also in the middle of something", async () => {
  await says({ do: "open", url: "http://shop.example.org" })
  const reads = says({ do: "open", url: "http://shop.example.org/more" })
  await popup((page) => page.click("#stop"))
  expect(text(await reads)).toMatch(/turned agents off|changed what agents may do/)
  expect((await says({ do: "hello" })).value).toMatchObject({ connected: true, on: false })
  for (const what of [{ do: "read" }, { do: "open", url: "http://shop.example.org" }])
    expect(text(await says(what))).toContain("turned agents off")
  // Turned on again it has no tab any more: the person's tabs are theirs alone.
  await popup((page) => page.click("#start"))
  expect(text(await says({ do: "read" }))).toContain("no tab for you")
}, 60_000)
