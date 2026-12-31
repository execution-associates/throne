// The person's own Chrome as they have it: the extension comes with no site, and Chrome itself asks for
// each, in a window that no test can reach. So this has a screen of its own, and a mouse and keys there.
import { afterAll, beforeAll, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { join } from "node:path"
import puppeteer, { type Browser, type Page } from "puppeteer-core"
import { extension, extensionId } from "../scripts/extension.ts"

/** An address that stands for one of the net's here, and one at home. */
const [played, home] = ["127.0.0.2", "127.0.0.1"]
const html = (title: string, body: string, headers: Record<string, string> = {}) =>
  new Response(`<!doctype html><title>${title}</title><h1>${title}</h1>${body}`, {
    headers: { "content-type": "text/html", ...headers },
  })
const router = Bun.serve({
  hostname: home,
  port: 0,
  fetch: () => html("Router", "<p>The router's own page.</p>"),
})
const orders: string[] = []
let served = 0
const sites = Bun.serve({
  hostname: played,
  port: 0,
  async fetch(request) {
    const { pathname } = new URL(request.url)
    if (pathname === "/worker.js")
      // It answers all by itself, as one that works without a net does.
      return new Response(
        `addEventListener("install", () => skipWaiting()); addEventListener("activate", (e) => e.waitUntil(clients.claim()))
         addEventListener("fetch", (e) => e.respondWith(fetch(e.request).then(async (got) => new Response(await got.text(), { headers: { "content-type": "text/html" } }))))`,
        { headers: { "content-type": "text/javascript" } },
      )
    if (request.method === "POST") {
      orders.push(pathname)
      return html("Ordered", "<p>On its way.</p>")
    }
    if (pathname === "/") served++
    return html(
      "Shop",
      `<p>Hello, Ann.</p><textarea aria-label="Note"></textarea><form method="post" action="http://apart.example.org/order"><button>Order</button></form>
       <script>${request.headers.get("host")?.startsWith("apart") ? 'navigator.serviceWorker?.register("/worker.js")' : ""}</script>`,
    )
  },
})
const site = Bun.serve({ hostname: home, port: 0, fetch: () => html("Throne", "") })

const [executablePath] = new Bun.Glob("chrome/*/*/chrome").scanSync({
  cwd: join(homedir(), "browsers"),
  absolute: true,
})
let folder = ""
let screen: Bun.Subprocess
let display = ""
let browser: Browser
let throne: Page
const xdo = async (...what: string[]) => {
  const ran = Bun.spawn(["xdotool", ...what], {
    env: { ...process.env, DISPLAY: display },
    stderr: "pipe",
  })
  const said = await new Response(ran.stdout).text()
  if ((await ran.exited) !== 0) throw new Error(`xdotool: ${await new Response(ran.stderr).text()}`)
  return said
}
beforeAll(async () => {
  if (!executablePath || !Bun.which("Xvfb") || !Bun.which("xdotool"))
    throw new Error("Missing sandbox Chrome or its screen; run bun run setup")
  folder = mkdtempSync(join(tmpdir(), "throne-person-"))
  // It names the first number that is free.
  screen = Bun.spawn(["Xvfb", "-displayfd", "1", "-screen", "0", "1360x900x24"], {
    stdout: "pipe",
    stderr: "ignore",
  })
  const { value } = await (screen.stdout as ReadableStream<Uint8Array>).getReader().read()
  display = `:${new TextDecoder().decode(value).trim()}`
  await extension(join(folder, "extension"), [`http://${home}:${site.port}`], {
    played,
    allowed: false,
  })
  browser = await puppeteer.launch({
    executablePath,
    headless: false,
    env: { ...process.env, DISPLAY: display },
    defaultViewport: null,
    userDataDir: join(folder, "chrome"),
    enableExtensions: [join(folder, "extension")],
    args: [
      "--no-sandbox",
      "--window-position=0,0",
      "--unsafely-treat-insecure-origin-as-secure=http://apart.example.org",
      "--disable-features=HttpsUpgrades,HttpsFirstBalancedMode,HttpsFirstBalancedModeAutoEnable",
      `--host-resolver-rules=MAP gone.example.org ${played}:1, MAP router.example.org ${home}:${router.port}, MAP *.example.org ${played}:${sites.port}`,
    ],
  })
  throne = await browser.newPage()
  await throne.goto(`http://${home}:${site.port}/`)
  // Throne's page says whose it is, and the person takes it.
  await says({ do: "hello" })
  await popup((page) => page.click("#connect"))
}, 60_000)
afterAll(async () => {
  await browser?.close()
  screen?.kill()
  for (const one of [sites, router, site]) void one.stop(true)
  if (folder) rmSync(folder, { recursive: true, force: true })
})

type Got = { value?: any; error?: string }
const says = (what: object, agent = "t1"): Promise<Got> =>
  throne.evaluate(
    (id, message) =>
      new Promise<Got>((done) =>
        (globalThis as any).chrome.runtime.sendMessage(id, message, (got: Got) =>
          done(got ?? { error: "no answer" }),
        ),
      ),
    extensionId,
    { machine: "m1", account: "ann@example.org", agent, title: "Lamps", alone: false, ...what },
  )
const text = ({ value, error }: Got) => error ?? [value.says, value.page].join("\n")
const refOf = (got: Got, name: string) =>
  Number([...text(got).matchAll(/\[(\d+)\] [^\n]*?"([^"]*)"/g)].find((one) => one[2] === name)?.[1])
const popup = async (work: (page: Page) => Promise<unknown>) => {
  const page = await browser.newPage()
  await page.goto(`chrome-extension://${extensionId}/popup.html`)
  await page.waitForFunction(() => document.querySelector("#state")?.textContent !== "")
  await work(page)
  await Bun.sleep(200)
  await page.close()
}
const inside = <A>(work: () => Promise<A>): Promise<A> => {
  const kept: { got?: A } = {}
  return popup(async (page) => void (kept.got = (await page.evaluate(work)) as A)).then(
    () => kept.got!,
  )
}
/** The person presses in Throne's window, and then answers Chrome's own question, both with real keys. */
const allows = async (button: "read" | "act", chrome: "Allow" | "Deny" = "Allow") => {
  const target = await browser.waitForTarget((one) => one.url().includes("/allow.html"), {
    timeout: 15_000,
  })
  const page = (await target.page())!
  await page.waitForSelector(`#${button}:not([disabled])`)
  const [x, y] = await page.$eval(`#${button}`, (one) => {
    const { left, top, width, height } = one.getBoundingClientRect()
    return [
      screenX + (outerWidth - innerWidth) / 2 + left + width / 2,
      screenY + (outerHeight - innerHeight) + top + height / 2,
    ] as const
  })
  await xdo("mousemove", String(Math.round(x)), String(Math.round(y)), "click", "1")
  await Bun.sleep(1500)
  if (process.env.SHOTS)
    await Bun.$`import -window root ${process.env.SHOTS}/chrome-asks.png`
      .env({ ...process.env, DISPLAY: display })
      .quiet()
      .nothrow()
  // It opens on Deny.
  await xdo("key", ...(chrome === "Allow" ? ["Tab"] : []), "Return")
}
const opens = async (url: string, button: "read" | "act" = "read") => {
  const opened = says({ do: "open", url })
  await allows(button)
  return text(await opened)
}

test("a no to Chrome is a no, and the first site it lets in is read", async () => {
  const no = says({ do: "open", url: "http://other.example.org" }, "t9")
  await allows("act", "Deny")
  expect(text(await no)).toContain("didn't put other.example.org on the list")
  expect(await opens("http://shop.example.org", "act")).toContain("Hello, Ann.")
}, 60_000)

test("an address at home is none for an agent, from the first site on that Chrome lets in", async () => {
  // Its worker is the same that began with no site at all.
  expect(await opens("http://router.example.org")).toContain("at home or at work")
  expect(text(await says({ do: "read" }))).not.toContain("router's own page")
  expect(await inside(() => (globalThis as any).chrome.storage.session.get())).toMatchObject({
    homes: ["router.example.org"],
    nets: ["shop.example.org"],
  })
}, 60_000)

test("a site that doesn't answer is told as that, and not as one whose address isn't known", async () => {
  expect(await opens("http://gone.example.org")).toContain("did not open in the person's Chrome")
}, 60_000)

test("an address at home is none either once its worker was ended in between", async () => {
  const worker = async () =>
    (await browser.waitForTarget(
      (one) => one.type() === "service_worker" && one.url().includes(extensionId),
    ))!
  await (await (await worker()).worker())!.close()
  // What it saw is forgotten as well, as at Chrome's start.
  await inside(async () =>
    (globalThis as any).chrome.storage.session.remove(["homes", "nets", "came"]),
  )
  await (await (await worker()).worker())!.close()
  expect(text(await says({ do: "open", url: "http://router.example.org" }))).toContain(
    "at home or at work",
  )
  expect(text(await says({ do: "open", url: "http://shop.example.org" }))).toContain("Hello, Ann.")
}, 60_000)

test("a page that comes without an address is had once more after an open, and never after a press", async () => {
  expect(await opens("http://apart.example.org", "act")).toContain("Hello, Ann.")
  // From now on the site answers from what it keeps in the browser.
  await Bun.sleep(1500)
  const forget = () =>
    inside(async () => (globalThis as any).chrome.storage.session.remove(["nets", "came"]))
  await forget()
  const before = served
  const got = await says({ do: "open", url: "http://apart.example.org" })
  expect(text(got)).toContain("Hello, Ann.")
  // Once through what the site keeps, and once past it.
  expect(served - before).toBe(2)
  // A press that leads there from another site: what is ordered is ordered once, and what can't be told
  // is said, and left as it is.
  const shop = await says({ do: "open", url: "http://shop.example.org" })
  await inside(async () => {
    const { session } = (globalThis as any).chrome.storage
    const { nets } = await session.get("nets")
    await session.set({ nets: nets.filter((one: string) => one !== "apart.example.org") })
  })
  expect(text(await says({ do: "press", ref: refOf(shop, "Order") }))).toContain(
    "doesn't say which address",
  )
  await Bun.sleep(1500)
  expect(orders).toEqual(["/order"])
  const left = (await browser.pages()).find((one) => one.url() === "http://apart.example.org/order")
  expect(await left?.$eval("h1", (one) => one.textContent)).toBe("Ordered")
}, 90_000)

test("a tab that the person gives keeps what they wrote, and goes to nobody's errand", async () => {
  const page = await browser.newPage()
  await page.goto("http://shop.example.org/")
  await page.type("textarea", "half a letter")
  await inside(async () => {
    const { tabs, tabGroups, storage } = (globalThis as any).chrome
    const [tab] = (await tabs.query({ url: "http://shop.example.org/*" })).slice(-1)
    const id = await tabs.group({ tabIds: tab.id })
    await tabGroups.update(id, { title: "Throne" })
    const { groups = [] } = await storage.session.get("groups")
    await storage.session.set({ groups: [...groups, id], given: tab.id })
    await storage.session.remove(["nets", "came"])
  })
  expect(text(await says({ do: "read", alone: true }, "t7"))).toContain("no tab for you")
  const claims = (await Promise.all(["t7", "t8"].map((agent) => says({ do: "read" }, agent)))).map(
    text,
  )
  expect(claims.filter((one) => one.includes("no tab for you"))).toHaveLength(1)
  expect(claims.filter((one) => one.includes("doesn't say which address"))).toHaveLength(1)
  expect(await page.$eval("textarea", (one) => one.value)).toBe("half a letter")
  await page.close()
}, 60_000)

test("the limit taken off and set again leaves the list as it was", async () => {
  const sites = () =>
    inside(async () => {
      const { storage, permissions } = (globalThis as any).chrome
      const { settings } = await storage.local.get("settings")
      const has = (one: string) => permissions.contains({ origins: [`http://${one}/*`] })
      const all = await Promise.all(
        Object.keys(settings.sites).map(async (one) => [one, await has(one)]),
      )
      return { limited: settings.limited as boolean, sites: Object.fromEntries(all) }
    })
  const before = await sites()
  expect(Object.values(before.sites)).not.toContain(false)
  const page = await browser.newPage()
  await page.goto(`chrome-extension://${extensionId}/popup.html`)
  await page.waitForFunction(() => document.querySelector("#state")?.textContent !== "")
  await page.bringToFront()
  await page.click("#limited")
  await Bun.sleep(1500)
  await xdo("key", "Tab", "Return")
  await Bun.sleep(700)
  expect((await sites()).limited).toBe(false)
  // Right after Chrome's yes an address at home is none, as well.
  expect(text(await says({ do: "open", url: "http://router.example.org" }, "t4"))).toContain(
    "at home or at work",
  )
  await page.bringToFront()
  await page.click("#limited")
  await Bun.sleep(1500)
  expect(await sites()).toEqual(before)
  await page.close()
}, 60_000)

test("what the person takes back in Chrome's own settings is off the list", async () => {
  await inside(async () => {
    const { permissions } = (globalThis as any).chrome
    await permissions.remove({
      origins: ["http", "https"].flatMap((how) => [
        `${how}://shop.example.org/*`,
        `${how}://www.shop.example.org/*`,
      ]),
    })
  })
  await Bun.sleep(500)
  const { settings } = (await inside(() =>
    (globalThis as any).chrome.storage.local.get("settings"),
  )) as any
  expect(Object.keys(settings.sites)).not.toContain("shop.example.org")
  expect(Object.keys(settings.sites)).toContain("apart.example.org")
}, 60_000)

test("permission loss and an account switch reconcile in order", async () => {
  await says({ do: "hello", machine: "m2", account: "next@example.org" })
  await popup(async (page) => {
    await page.evaluate(async () => {
      const { permissions } = (globalThis as any).chrome
      const held = Promise.withResolvers<void>()
      const release = Promise.withResolvers<void>()
      ;(globalThis as any).release = release.resolve
      void navigator.locks.request("chrome-consent", () => {
        held.resolve()
        return release.promise
      })
      await held.promise
      await permissions.remove({
        origins: ["http://apart.example.org/*", "https://apart.example.org/*"],
      })
    })
    await page.waitForFunction(async () =>
      (await navigator.locks.query()).pending?.some((one) => one.name === "chrome-consent"),
    )
    await page.click("#connect")
    await page.waitForFunction(
      async () =>
        (await navigator.locks.query()).pending?.filter((one) => one.name === "chrome-consent")
          .length === 2,
    )
    await page.evaluate(() => (globalThis as any).release())
    await page.waitForFunction(() =>
      document.querySelector("#state")?.textContent?.includes("next@example.org"),
    )
  })
  const after = await inside(
    async () => (await (globalThis as any).chrome.storage.local.get("settings")).settings,
  )
  expect(after).toMatchObject({ machine: "m2", sites: {}, alone: {} })
}, 60_000)
