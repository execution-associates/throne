// One machine reached both ways at the same time: at its own address, by throne's own page, and
// through the link, as a machine at a site. The two share what the machine holds and nothing of how
// they are reached: whatever is done at the site leaves the page at its own address as it was, and
// the other way round.
import assert from "node:assert/strict"
import type { Page } from "puppeteer-core"
import { isOpen, openInBrowser, press, sayToSite, shows } from "./link-browser.ts"
import { answer, asksOf, settled, start, tell } from "./machines.ts"
import { installCli, installThrone, type System, until } from "./system.ts"

const body = '[aria-label="Document body"]'

/** Every stream and socket of a page's that ended since. */
async function ended(page: Page) {
  const chrome = await page.createCDPSession()
  const open = new Map<string, string>()
  const over: string[] = []
  const gone = ({ requestId }: { requestId: string }) => {
    const what = open.get(requestId)
    if (what !== undefined && open.delete(requestId)) over.push(what)
  }
  chrome.on("Network.requestWillBeSent", ({ requestId, type, request }) => {
    if (type === "EventSource") open.set(requestId, request.url)
  })
  chrome.on("Network.webSocketCreated", ({ requestId, url }) => open.set(requestId, url))
  chrome.on("Network.webSocketClosed", gone)
  chrome.on("Network.loadingFinished", gone)
  chrome.on("Network.loadingFailed", gone)
  await chrome.send("Network.enable")
  return { open, over }
}
/** A mark that goes when the page is loaded anew. */
const mark = (page: Page) =>
  page.evaluate(() => void ((window as { __same?: boolean }).__same = true))
const isSame = (page: Page) => page.evaluate(() => (window as { __same?: boolean }).__same === true)
const inbox = async (page: Page) => {
  await page.click(".rail .inbox-button")
  const text = await page.waitForFunction(
    () => document.querySelector<HTMLElement>("[role=dialog]")?.innerText || undefined,
  )
  await page.keyboard.press("Escape")
  await page.waitForFunction(() => !document.querySelector("[role=dialog]"))
  return (await text.jsonValue()) as string
}
const asks = (s: System, page: Page, question: string, there: boolean) =>
  s.until(
    async () => (await inbox(page)).includes(question) === there,
    `${JSON.stringify(question)} ${there ? "in" : "gone from"} the Inbox`,
  )

export async function run(s: System) {
  await installCli(s.home, "agent")
  await installThrone(s.home)
  let taken = false
  const {
    relay,
    page: linked,
    mistakes,
    go,
    closed,
    out,
    feedback,
  } = await openInBrowser(
    s,
    // The site as it is once it has taken the machine off.
    async (request, url) => {
      if (!taken) return undefined
      if (url.pathname === "/api/link/machine") return new Response("gone", { status: 401 })
      if (url.pathname === "/api/link/app/machines" && request.method === "GET")
        return Response.json([])
      return undefined
    },
  )
  const own = s.page
  try {
    const agent = await start(s, "Survey the harbor")

    // Its own page has a doc open: a socket of its own beside the page's streams.
    const live = await ended(own)
    await own.goto(`${s.base}/library`, { waitUntil: "domcontentloaded" })
    await (await own.waitForSelector('button[aria-label="New doc"]', { visible: true }))!.click()
    await own.waitForSelector(`${body}[contenteditable="true"]`)
    const doc = decodeURIComponent(new URL(own.url()).pathname.split("/").pop()!)
    await own.click(body)
    await own.keyboard.type("Low tide.")
    await shows(own, "Survey the harbor")
    await go("#/agents")
    await shows(linked, "Survey the harbor", 30_000)
    await Promise.all([own, linked].map(mark))
    const saved = async () => (await s.api<{ doc: { text: string } }>(`docs/${doc}`)).doc.text
    await s.until(async () => (await saved()).includes("Low tide."), "the doc's first words")
    assert.ok([...live.open.values()].some((one) => one.includes("/ws/docs/")))
    // Its streams are on the socket that carries them all, and none is the browser's own any more.
    await s.until(async () => {
      const now = [...live.open.values()]
      return (
        now.some((one) => one.endsWith("/ws/live")) &&
        !now.some((one) => one.endsWith("/api/fleet"))
      )
    }, "the page's streams on their socket")
    live.over.length = 0

    /** The page at its own address is as it was: nothing of it ended, and all of it still goes. */
    let n = 0
    const untouched = async (after: string) => {
      n++
      // Its streams bring what is new, and its doc is still written to.
      await start(s, `Sounding ${n}`)
      await shows(own, `Sounding ${n}`, 30_000)
      await own.click(body)
      await own.keyboard.type(` Mark ${n}.`)
      await s.until(async () => (await saved()).includes(`Mark ${n}.`), `the doc after ${after}`)
      assert.ok(await isSame(own), `the page was loaded anew after ${after}`)
      assert.equal(await own.$("#gate"), null, `a gate stands before the page after ${after}`)
      assert.deepEqual(live.over, [], `ended after ${after}`)
    }
    await untouched("the link was opened")
    // Only the hosted page offers feedback.
    await sayToSite(linked, feedback)
    await own.waitForSelector("footer.usage", { visible: true })
    assert.equal(await own.$(".usage-feedback"), null)

    // Asked once, there on both, and answered on either it is gone from the other.
    for (const [question, on, other] of [
      ["Paint the buoy?", linked, own],
      ["Ring the bell?", own, linked],
    ] as const) {
      const before = (await settled(s)).length
      await tell(s, { terminal: agent, text: `ASK: ${question}` })
      await s.until(async () => (await asksOf(s)).length === 1, "the ask")
      for (const page of [own, linked]) await asks(s, page, question, true)
      await answer(on, question, "Beta")
      await s.until(async () => (await settled(s)).length === before + 1, "its answer")
      await asks(s, other, question, false)
    }
    await untouched("the asks")

    // The other way round: its own page is loaded anew, and closed; the one at the site goes on.
    // In a browser session of its own: Chrome opens few connections to one address in each.
    const second = await own.browser().createBrowserContext()
    const beside = await second.newPage()
    await beside.goto(`${s.base}/now`, { waitUntil: "domcontentloaded" })
    await shows(beside, "Survey the harbor")
    await beside.reload({ waitUntil: "domcontentloaded" })
    await beside.setViewport({ width: 390, height: 844 })
    await beside.goto(`${s.base}/settings`, { waitUntil: "domcontentloaded" })
    await shows(beside, "Appearance")
    assert.equal(await beside.$(".settings-feedback"), null)
    await second.close()
    await start(s, "Chart the reef")
    await shows(linked, "Chart the reef", 30_000)
    await isOpen(linked)
    assert.ok(await isSame(linked), "the page at the site was not loaded anew")

    // Locked at the site.
    await go("#/settings/server")
    await press(linked, "Lock now")
    await shows(linked, "Locked")
    await untouched("it was locked at the site")
    await press(linked, "Unlock")
    await isOpen(linked)

    // Paused: the site lets the machine in no more, and says why.
    closed.why = { title: "The harbor is closed", text: "It opens again on Monday." }
    relay.down = true
    relay.cut()
    await shows(linked, "The harbor is closed")
    await untouched("the site paused it")
    delete closed.why
    relay.down = false
    await until(async () => relay.rooms().length === 1, "the machine at the site again", 45_000)
    await isOpen(linked)

    // Signed out at the site, which locks the machine there too.
    await go("#/settings")
    const leave = await linked.waitForSelector(".settings-sign-out", { visible: true })
    await leave!.click()
    await linked.waitForFunction(() => location.pathname === "/")
    assert.equal(out.times, 1)
    await untouched("somebody signed out at the site")

    // Taken off at the site, which knows the machine no more.
    taken = true
    relay.cut()
    await s.until(async () => relay.rooms().length === 0, "the machine off the site")
    await untouched("the site took the machine off")
    // And after a restart, with a site that turns it away.
    await s.restart()
    assert.ok(live.over.length > 0, "a stream that does end is seen here")
    await own.goto(`${s.base}/library/${encodeURIComponent(doc)}`)
    await own.waitForSelector(`${body}[contenteditable="true"]`)
    await shows(own, "Survey the harbor")
    assert.ok((await saved()).includes(`Mark ${n}.`))
    assert.deepEqual(mistakes, [])
  } finally {
    relay.stop()
  }
}
