import assert from "node:assert/strict"
import type { Page } from "puppeteer-core"
import { installCli, installThrone, type System } from "./system.ts"

/** Whether a socket opens there, asked as a page or a program would. */
const opens = (at: string, headers: Record<string, string>) =>
  new Promise<boolean>((done) => {
    const socket = new WebSocket(at, { headers } as never)
    socket.addEventListener("open", () => {
      done(true)
      socket.close()
    })
    socket.addEventListener("error", () => done(false))
    socket.addEventListener("close", () => done(false))
  })

/**
 * Three tabs of one browser, over plain HTTP: it has six connections to throne for all of them, and
 * each tab shows its agent, sends to it and hears it, also when the server starts again under them.
 */
export async function run(s: System) {
  await installCli(s.home, "agent")
  await installThrone(s.home)
  const { base, bots } = s

  // The socket they share it out over is for throne's own page alone.
  const [local, other] = [base, bots].map((one) => `${one.replace("http", "ws")}/ws/live`)
  assert.equal(await opens(local!, { origin: base }), true)
  for (const headers of [
    { origin: "https://elsewhere.example" },
    { origin: bots },
    {},
    { host: "elsewhere.example", origin: "http://elsewhere.example" },
  ])
    assert.equal(await opens(local!, headers), false, JSON.stringify(headers))
  assert.equal(await opens(other!, { origin: bots }), false)

  const agents = await Promise.all(
    ["the harbor", "the reef", "the bay"].map((where) =>
      s.tool<{ address: string }>("create_agent", { prompt: `Survey ${where}`, scratch: true }),
    ),
  )
  const tabs: Page[] = []
  const sends = async (page: Page, text: string) => {
    await page.bringToFront()
    await page.waitForSelector("textarea[data-chat-draft]", { visible: true })
    await page.type("textarea[data-chat-draft]", text)
    await page.keyboard.press("Enter")
    // What it answers, not what was typed: its second answer and on begin with what it remembers.
    await page.waitForFunction(
      (words) => new RegExp(`(Echo|Received) ${words}`).test(document.body.innerText),
      {},
      text,
    )
  }
  for (const [n, { address }] of agents.entries()) {
    const page = n === 0 ? s.page : await s.browser.newPage()
    page.setDefaultTimeout(20_000)
    tabs.push(page)
    await page.goto(`${base}/agent/${address}`, { waitUntil: "domcontentloaded" })
    await page.waitForFunction(
      (words) => document.body.innerText.includes(words),
      {},
      ["Echo Survey the harbor", "Echo Survey the reef", "Echo Survey the bay"][n]!,
    )
  }
  // Two agents put to work a second apart turn their marks together.
  await s.page.bringToFront()
  // The test's Chrome asks for reduced motion, under which nothing turns.
  await s.page.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "no-preference" }])
  const working = '.mark[data-kind="working"]'
  for (const [n, { address }] of agents.slice(1).entries()) {
    if (n > 0) await Bun.sleep(1000)
    await s.tool("send_agent", { agent: address, message: "PONDER: 8", expect_reply: false })
  }
  await s.page.waitForFunction(
    (of) => {
      const turns = [...document.querySelectorAll(of)].map((mark) => mark.getAnimations()[0])
      return turns.length > 1 && turns.every((turn) => turn?.startTime === 0)
    },
    {},
    working,
  )
  await s.page.waitForFunction((of) => document.querySelector(of) === null, {}, working)
  await s.page.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "reduce" }])

  const all = async (word: string) => {
    for (const [n, page] of tabs.entries()) await sends(page, `${word} ${n + 1}`)
    // And nothing waits behind the streams of the others.
    for (const page of tabs)
      assert.equal(await page.evaluate(() => fetch("/api/parked").then((got) => got.status)), 200)
  }
  await all("Report")
  await s.restart("crash")
  // Nobody loads anything again.
  await all("Report again")
  for (const page of tabs.slice(1)) await page.close()

  // Where something on the way lets no socket through, a page hears its streams as they are.
  const proxy = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 0,
    fetch: async (request) => {
      const { pathname, search } = new URL(request.url)
      if (request.headers.has("upgrade")) return new Response("no sockets", { status: 502 })
      const { method, headers, body, signal } = request
      const got = await fetch(`${base}${pathname}${search}`, { method, headers, body, signal })
      const passed = new Headers(got.headers)
      for (const one of ["content-encoding", "content-length", "transfer-encoding"])
        passed.delete(one)
      return new Response(got.body, { status: got.status, headers: passed })
    },
  })
  try {
    const page = await s.browser.newPage()
    page.setDefaultTimeout(20_000)
    await page.goto(`http://127.0.0.1:${proxy.port}/agent/${agents[0]!.address}`)
    await sends(page, "Without a socket")
    await page.close()
  } finally {
    void proxy.stop(true)
  }
}
