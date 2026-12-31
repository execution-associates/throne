// The person's own Chrome with Throne's extension in it (extension/), as they and their agents use it:
// a whole Chrome, whose pages, windows and buttons are the real ones. A page at the site's address asks
// what an agent would.
import { afterAll, beforeAll, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { join } from "node:path"
import puppeteer, { type Browser, type Page } from "puppeteer-core"
import {
  atHome,
  cardIn,
  careful,
  fresh,
  hostsOf,
  never,
  reachOf,
  siteOf,
  typedSite,
} from "../extension/rules.ts"
import { extension, extensionId } from "../scripts/extension.ts"

const html = (title: string, body: string) =>
  new Response(`<!doctype html><title>${title}</title><h1>${title}</h1>${body}`, {
    headers: { "content-type": "text/html" },
  })
/** Where the test's sites are: another address than this machine's own, which is one at home. */
const played = "127.0.0.2"
const shop = { orders: 0, asked: [] as string[] }
const home = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch: () => html("Router", "<p>The router's own page.</p>"),
})
const sites = Bun.serve({
  hostname: played,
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
  // A page that an agent made and its person opens is at Throne's address too, shut off from the site.
  fetch: (request) => {
    const page = html("Throne", "")
    if (new URL(request.url).pathname === "/api/jobs/report/ui")
      page.headers.set("content-security-policy", "sandbox allow-scripts")
    return page
  },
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
  await extension(join(folder, "extension"), [`http://127.0.0.1:${site.port}`], {
    played,
    never: ["signin.example.org"],
  })
  browser = await puppeteer.launch({
    executablePath,
    userDataDir: join(folder, "chrome"),
    enableExtensions: [join(folder, "extension")],
    args: [
      "--no-sandbox",
      // The test's sites are plain ones, which Chrome would ask its person about.
      "--disable-features=HttpsUpgrades,HttpsFirstBalancedMode,HttpsFirstBalancedModeAutoEnable",
      `--host-resolver-rules=MAP home.example.org 127.0.0.1:${home.port}, MAP *.example.org ${played}:${sites.port}`,
    ],
  })
  throne = await browser.newPage()
  await throne.goto(`http://127.0.0.1:${site.port}/`)
}, 60_000)
afterAll(async () => {
  await browser?.close()
  void sites.stop(true)
  void home.stop(true)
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
  sends(throne, {
    machine: "m1",
    account: "ann@example.org",
    agent,
    title: "Lamps",
    alone: false,
    ...what,
  })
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
    expect(reachOf({ ...fresh, sites }, siteOf(new URL(one)), false)).toBeUndefined()
  expect(reachOf({ ...fresh, sites }, siteOf(new URL("https://www.example.org/")), false)).toBe(
    "act",
  )
  expect(reachOf(fresh, "constructor", false)).toBeUndefined()
  // At what the person didn't begin it is the list alone, and to read, but where they said more.
  const any = { ...fresh, sites, limited: false }
  expect([reachOf(any, "b.example", false), reachOf(any, "b.example", true)]).toEqual([
    "act",
    undefined,
  ])
  expect(reachOf(any, "example.org", true)).toBe("read")
  expect(reachOf({ ...any, alone: { "example.org": true } }, "example.org", true)).toBe("act")
  // Whatever name led there.
  for (const ip of [
    "127.0.0.1",
    "192.168.1.1",
    "10.0.0.8",
    "172.20.1.1",
    "169.254.169.254",
    "100.100.1.1",
    "0.0.0.0",
    "::1",
    "[::1]",
    "fe80::1",
    "fd00::2",
    "::ffff:192.168.0.1",
    "64:ff9b::c0a8:101",
    "64:ff9b::a00:8",
    "2002:c0a8:0101::1",
    "2002:a00:8:1::2",
  ])
    expect([ip, atHome(ip)]).toEqual([ip, true])
  for (const ip of [
    "93.184.215.14",
    "172.32.0.1",
    "100.128.0.1",
    "2606:2800:21f:cb07::1",
    "::ffff:93.184.215.14",
    // Where a network has IPv6 alone.
    "64:ff9b::5db8:d70e",
    "2002:5db8:d70e::1",
  ])
    expect([ip, atHome(ip)]).toEqual([ip, false])
})

test("the number of a payment card is known as one, and other long numbers aren't", () => {
  for (const one of [
    "4111 1111 1111 1111",
    "5500-0000-0000-0004",
    "my card is 378282246310005, thanks",
    "３７８２８２２４６３１０００５",
  ])
    expect([one, cardIn(one)]).toEqual([one, true])
  for (const one of ["4111 1111 1111 1112", "+1 555 010 0199", "order 1234567890123", "2026-12-30"])
    expect([one, cardIn(one)]).toEqual([one, false])
})

test("its folder is made only once the site's other hosts are named, and says what it is for", async () => {
  const out = join(folder, "by-hand")
  const make = async (...more: string[]) => {
    const script = join(import.meta.dir, "../scripts/extension.ts")
    const ran = Bun.spawn([process.execPath, script, out, "https://throne.example", ...more], {
      stdout: "pipe",
      stderr: "pipe",
    })
    return { code: await ran.exited, said: await new Response(ran.stderr).text() }
  }
  const none = await make()
  expect(none.code).toBe(1)
  for (const what of ["sign-in", "frames", "shares"])
    expect(none.said).toContain(`--never ${what}=`)
  const one = await make("--never", "sign-in=id.example", "--never", "frames=pages.example")
  expect([one.code, one.said]).toEqual([1, expect.stringContaining("shares=")])
  expect(one.said).not.toContain("sign-in=")
  expect(await Bun.file(join(out, "manifest.json")).exists()).toBe(false)
  const all = ["sign-in=id.example", "frames=https://pages.example/", "shares=none", "docs.example"]
  expect((await make(...all.flatMap((host) => ["--never", host]))).code).toBe(0)
  expect(await Bun.file(join(out, "made-for.json")).json()).toEqual({
    site: ["https://throne.example"],
    never: ["id.example", "pages.example", "docs.example"],
    store: false,
  })
  expect(await Bun.file(join(out, "background.js")).text()).toContain("pages.example")
  // A host is a plain one with a dot: a pattern, or a dot at its end, would be baked in and match nothing.
  for (const host of [
    "*.pages.example",
    "pages.example.",
    "localhost",
    "https://*.pages.example/",
  ]) {
    const odd = await make("--never", "none")
    expect(odd.code).toBe(0)
    const refused = await make(
      ...["sign-in=id.example", `frames=${host}`, "shares=none"].flatMap((one) => ["--never", one]),
    )
    expect([host, refused.code]).toEqual([host, 1])
  }
  // A site that has no such hosts says so in a word, and only by itself: beside a host it is no name.
  const beside = await make("--never", "none", "--never", "docs.example")
  expect([beside.code, beside.said]).toEqual([1, expect.stringContaining("none")])
  expect((await make("--never", "none")).code).toBe(0)
  expect(await Bun.file(join(out, "made-for.json")).json()).toMatchObject({ never: [] })
})

test("Chrome gives it no site by itself, and each that the person lists by name", async () => {
  const out = join(folder, "as-given")
  await extension(out, ["https://throne.example"])
  const manifest = await Bun.file(join(out, "manifest.json")).json()
  expect(manifest.host_permissions).toBeUndefined()
  expect(manifest.optional_host_permissions).toEqual(["http://*/*", "https://*/*"])
  expect(hostsOf("shop.example.org:8080")).toContain("https://shop.example.org/*")
  expect(await Bun.file(join(out, "background.js")).text()).not.toContain(played)
  // Only what it needs: no list of what is open in the tabs. The store takes no key.
  expect(manifest.permissions).not.toContain("tabs")
  expect(manifest.permissions).toEqual([
    "activeTab",
    "scripting",
    "storage",
    "tabGroups",
    "webRequest",
    "sidePanel",
  ])
  expect(manifest.side_panel.default_path).toBe("panel.html")
  expect(manifest.web_accessible_resources).toBeUndefined()
  expect(manifest.key).toBeString()
  await extension(out, ["https://throne.example"], {
    store: true,
    never: ["id.throne-signs.example"],
  })
  const store = await Bun.file(join(out, "manifest.json")).json()
  expect([store.key, store.externally_connectable.matches]).toEqual([
    undefined,
    ["https://throne.example/*"],
  ])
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
  await popup((page) => page.click("#sites .ticks input"))
  expect((await settings()).sites).toEqual({ "shop.example.org": "act" })
  let got = await says({ do: "open", url: "http://shop.example.org" })
  expect(text(got)).toContain("signed in as they are there")
  expect(
    text(await says({ do: "type", ref: refOf(got, "Password"), text: "x", enter: false })),
  ).toContain("Only the person types passwords")
  expect(
    text(
      await says({
        do: "type",
        ref: refOf(got, "How many"),
        text: "4111 1111 1111 1111",
        enter: false,
      }),
    ),
  ).toContain("Only the person types passwords, codes and card numbers")
  // The page as it is now names its fields anew.
  got = await says({ do: "read" })
  // One that was read on a page before is on none that comes later.
  const old = refOf(got, "Order")
  const next = await says({ do: "open", url: "http://shop.example.org", from: got.value.next })
  expect(refOf(next, "Order")).toBeGreaterThan(old)
  expect(text(await says({ do: "press", ref: old }))).toContain("isn't on the page any more")
  expect(shop.orders).toBe(0)
  got = next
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
  // An address at home is none for an agent, whatever name led there.
  const inside = says({ do: "open", url: "http://home.example.org" })
  await allows("read")
  expect(text(await inside)).toContain("at home or at work")
  expect(text(await says({ do: "read" }))).not.toContain("router")
  // Its name is known now, also where Chrome has the page itself and says no address: and it is left.
  expect(text(await says({ do: "open", url: "http://home.example.org" }))).toContain(
    "at home or at work",
  )
  expect((await browser.pages()).some((one) => one.url().includes("home.example.org"))).toBe(false)
  // The person says no: it isn't asked again at once, nor for another site, and one at a time.
  const again = says({ do: "open", url: "http://other.example.org" })
  await Bun.sleep(300)
  expect(text(await says({ do: "open", url: "http://a1.example.org" }, "t3"))).toContain(
    "is being asked for other.example.org",
  )
  await allows("no")
  expect(text(await again)).toContain("didn't put other.example.org on the list")
  expect(text(await says({ do: "open", url: "http://a2.example.org" }))).toContain("didn't put a2")
  expect(text(await says({ do: "open", url: "http://other.example.org" }))).toContain("didn't put")
}, 90_000)

test("only tabs of the group, no page but throne's asks, and nobody but the person turns the limit off", async () => {
  // Another site's page has no way to the extension, and another agent no way to this one's tab.
  const other = await browser.newPage()
  await other.goto("http://shop.example.org/")
  expect(await sends(other, { do: "hello", machine: "m1", account: "x" })).toEqual({
    error: expect.stringMatching(/no way to it|no answer/),
  })
  // Nor has a page that an agent made and that is kept at Throne's own address.
  const made = await browser.newPage()
  await made.goto(`http://127.0.0.1:${site.port}/api/jobs/report/ui`)
  expect(await made.evaluate(() => origin)).toBe("null")
  for (const what of [{ do: "hello" }, { do: "read", agent: "t1", title: "Lamps", alone: false }])
    expect(await sends(made, { machine: "m1", account: "somebody", ...what })).toEqual({
      error: expect.stringMatching(/no way to it|no answer/),
    })
  await made.close()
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
  // Theirs is not enough by itself: Chrome asks for every site, and nobody has said yes to that.
  await popup((page) => page.click("#limited"))
  expect((await settings()).limited).toBe(true)
  // As once they have. Any site then, but never what is at home, throne's own or the browser's own.
  await popup((page) =>
    page.evaluate(async () => {
      const { local } = (globalThis as any).chrome.storage
      await local.set({ settings: { ...(await local.get("settings")).settings, limited: false } })
    }),
  )
  expect(text(await says({ do: "open", url: "http://other.example.org" }))).toContain(
    "What only its person",
  )
  for (const url of [
    "http://192.168.1.1/",
    "localhost:9222",
    `http://127.0.0.1:${site.port}/`,
    "chrome://settings",
    // Where one signs in to Throne, at another host than Throne's.
    "http://signin.example.org/",
  ])
    expect([url, text(await says({ do: "open", url }))]).toEqual([
      url,
      expect.stringMatching(/Only (sites on the public web|web pages)|own pages/),
    ])
  expect(text(await says({ do: "open", url: "http://other.example.org", alone: true }))).toContain(
    "wasn't begun by them".replace("wasn't", "was not"),
  )
  await popup((page) => page.click("#limited"))
  expect((await settings()).limited).toBe(true)
  await other.close()
}, 90_000)

test("looking at two pages in turns pushes nothing that was done out of the log", async () => {
  // One thing done before, and nothing else.
  await popup((page) =>
    page.evaluate(() =>
      (globalThis as any).chrome.storage.local.set({
        log: [{ at: 0, agent: "Lamps", site: "shop.example.org", what: 'pressed "Order"' }],
      }),
    ),
  )
  for (let n = 0; n < 4; n++)
    await says({ do: "open", url: `http://shop.example.org/${n % 2 ? "more" : ""}` })
  await popup(async (page) => {
    const rows = await page.$$eval("#log li", (all) => all.map((one) => one.textContent!))
    expect(rows.map((one) => one.slice(one.lastIndexOf(": ") + 2))).toEqual([
      "opened /more",
      "opened /",
      'pressed "Order"',
    ])
  })
}, 60_000)

test("reading, however much of it, pushes no deed out of the log", async () => {
  const deed = { at: 0, agent: "Lamps", site: "shop.example.org", what: 'pressed "Order"' }
  await popup((page) =>
    page.evaluate((deed) => {
      const looks = Array.from({ length: 299 }, (_, n) => ({
        ...deed,
        at: 1,
        site: `s${n}.example.org`,
        what: "read the page",
      }))
      return (globalThis as any).chrome.storage.local.set({ log: [...looks, deed] })
    }, deed),
  )
  await says({ do: "open", url: "http://shop.example.org" })
  await says({ do: "read" })
  const kept = await popup_log()
  expect(kept.filter((one) => one.what === deed.what)).toHaveLength(1)
  expect(kept.filter((one) => one.what === "read the page")).toHaveLength(100)
}, 60_000)

const popup_log = async () => {
  let kept: Array<{ what: string }> = []
  await popup(async (page) => {
    kept = await page.evaluate(
      async () => (await (globalThis as any).chrome.storage.local.get("log")).log,
    )
  })
  return kept
}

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

test("at what the person didn't begin an agent only reads, on listed sites, unless they said otherwise for one", async () => {
  const got = await says({ do: "open", url: "http://shop.example.org", alone: true })
  expect(text(got)).toContain("where you may only read")
  const before = shop.orders
  expect(text(await says({ do: "press", ref: refOf(got, "Order"), alone: true }))).toContain(
    "only read",
  )
  expect(
    text(
      await says({ do: "type", ref: refOf(got, "How many"), text: "2", enter: true, alone: true }),
    ),
  ).toContain("neither the person's word nor an answer")
  // One that doesn't say is taken for that.
  expect(text(await says({ do: "press", ref: refOf(got, "Order"), alone: undefined }))).toContain(
    "only read",
  )
  // A site that isn't listed is not asked for.
  expect(
    text(await says({ do: "open", url: "http://other.example.org", alone: true }, "t5")),
  ).toContain("aren't asked for it")
  expect(shop.orders).toBe(before)
  // Each tick says how it is, and a press that no hand made changes none.
  const ticks = (page: Page) =>
    page.$$eval("#sites .ticks label", (all) =>
      all.map((one) => [one.textContent, one.querySelector("input")!.checked]),
    )
  await popup(async (page) => {
    // The first is the site at home that they were asked for: it may be read, so it has one tick.
    expect(await ticks(page)).toEqual([
      ["May act", false],
      ["May act", true],
      ["Also without you", false],
    ])
    await page.$$eval("#sites .ticks input", (all) => (all[2] as HTMLElement).click())
    await Bun.sleep(200)
    expect((await ticks(page))[2]).toEqual(["Also without you", false])
    await (await page.$$("#sites .ticks input"))[2]!.click()
    await Bun.sleep(200)
    expect((await ticks(page))[2]).toEqual(["Also without you", true])
  })
  const now = await says({ do: "read", alone: true })
  await says({ do: "press", ref: refOf(now, "Order"), alone: true })
  expect(shop.orders).toBe(before + 1)
  // Adding the same site again goes through the same grant as the current-tab buttons.
  for (const reach of ["read", "act"]) {
    await popup(async (page) => {
      await page.type("#name", "shop.example.org")
      await page.click(`#add button[value=${reach}]`)
      await page.waitForFunction(
        () => document.querySelector<HTMLInputElement>("#name")?.value === "",
      )
    })
    expect((await settings()).sites["shop.example.org"]).toBe(reach)
    expect((await settings()).alone).toEqual({})
  }
}, 60_000)

test("disconnected, nothing of it is left on: not the account, the list, the log or the tabs", async () => {
  await says({ do: "open", url: "http://shop.example.org" })
  await popup((page) => page.click("#leave"))
  expect(await settings()).toBeUndefined()
  expect((await says({ do: "hello" })).value).toMatchObject({ connected: false, on: false })
  expect(text(await says({ do: "read" }))).toContain("turned agents off")
  await popup(async (page) => {
    expect(await page.$eval("#log", (one) => one.textContent)).toContain("Nothing yet")
    // The same account begins with an empty list.
    await page.click("#connect")
  })
  expect((await settings()).sites).toEqual({})
  expect(text(await says({ do: "read" }))).toContain("no tab for you")
}, 60_000)

test("a pending site request closes when another account takes over", async () => {
  const waiting = says({ do: "open", url: "http://shop.example.org" }, "switch")
  const target = await browser.waitForTarget((one) => one.url().includes("/allow.html"))
  const prompt = (await target.page())!
  await prompt.waitForSelector("#act:not([disabled])")
  await says({ do: "hello", machine: "m2", account: "other@example.org" })
  await popup((page) => page.click("#connect"))
  expect(text(await waiting)).toContain("turned agents off")
  expect(prompt.isClosed()).toBe(true)
  expect(await settings()).toMatchObject({ machine: "m2", sites: {}, alone: {} })
}, 60_000)

test("an expired choice cannot approve a newer request for the same site", async () => {
  const first = says({ do: "open", url: "http://expired.example.org", machine: "m2" }, "old")
  const target = await browser.waitForTarget((one) => one.url().includes("/allow.html"))
  const prompt = (await target.page())!
  await prompt.waitForSelector("#act:not([disabled])")
  const outdated = prompt.url()
  // Move only this prompt past its deadline, leaving the person’s window open.
  await prompt.evaluate(async () => {
    const session = (globalThis as any).chrome.storage.session
    const { asking } = await session.get("asking")
    await session.set({ asking: { ...asking, expires: Date.now() - 1 } })
  })
  await prompt.click("#act").catch(() => {})
  expect(text(await first)).toContain("didn't put")
  const next = says({ do: "open", url: "http://expired.example.org", machine: "m2" }, "new")
  const current = await browser.waitForTarget(
    (one) => one.url().includes("/allow.html") && one.url() !== outdated,
  )
  const old = await browser.newPage()
  await old.goto(outdated)
  await old.waitForSelector("#act:not([disabled])")
  await old.click("#act").catch(() => {})
  await Bun.sleep(300)
  expect((await settings()).sites).toEqual({})
  const active = (await current.page())!
  expect(active.isClosed()).toBe(false)
  await active.click("#no").catch(() => {})
  expect(text(await next)).toContain("didn't put")
}, 60_000)
