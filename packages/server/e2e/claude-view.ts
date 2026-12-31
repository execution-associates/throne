// Throne inside Claude: `open_throne` over the connector, then its page in a
// sandboxed frame on another origin, asking for everything through Claude. What
// stands in is what is not throne's: Cloudflare Access's signing keys and
// Claude's side of an MCP App (its frame, and the calls it passes on).
import assert from "node:assert/strict"
import { mkdir, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { installCli, installThrone, type System } from "./system.ts"

const team = "journey"
const audience = "0123456789abcdef"
const email = "owner@example.test"
const publicName = "throne.example.test"

/** Cloudflare Access for the journey: a key throne finds at its certs address, and what it signs. */
async function access(s: System) {
  const pair = await crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["sign", "verify"],
  )
  const jwk = { ...(await crypto.subtle.exportKey("jwk", pair.publicKey)), kid: "journey" }
  const certs = `https://${team}.cloudflareaccess.com/cdn-cgi/access/certs`
  const preload = join(s.home, "access-keys.ts")
  await writeFile(
    preload,
    `const real = globalThis.fetch
globalThis.fetch = Object.assign(
  (input, init) => String(input) === ${JSON.stringify(certs)}
    ? Promise.resolve(Response.json(${JSON.stringify({ keys: [jwk] })}))
    : real(input, init), real)\n`,
  )
  const spare = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() })
  const { port } = spare
  await spare.stop(true)
  s.env.BUN_OPTIONS = `--preload=${preload}`
  s.env.THRONE_LISTEN_ACCESS = `127.0.0.1:${port}`
  await s.api(
    "server-settings/access",
    {
      settings: {
        THRONE_ACCESS_TEAM: team,
        THRONE_ACCESS_AUD: audience,
        THRONE_ACCESS_EMAILS: email,
        THRONE_PUBLIC_HOSTNAME: publicName,
      },
    },
    "PUT",
  )
  await s.restart()
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url")
  const signed = async (who: string) => {
    const body = `${part({ alg: "RS256", kid: "journey" })}.${part({
      iss: `https://${team}.cloudflareaccess.com`,
      aud: [audience],
      exp: Math.floor(Date.now() / 1000) + 3600,
      email: who,
    })}`
    const signature = await crypto.subtle.sign(
      "RSASSA-PKCS1-v1_5",
      pair.privateKey,
      new TextEncoder().encode(body),
    )
    return `${body}.${Buffer.from(signature).toString("base64url")}`
  }
  return { base: `http://127.0.0.1:${port}`, token: await signed(email) }
}

interface Answer {
  readonly isError?: boolean
  readonly content: ReadonlyArray<{ readonly text: string }>
  readonly _meta?: Record<string, { readonly ticket: string; readonly path: string }>
}

/** What Claude lets the page load, as its sandbox answered on 2026-12-26, with what throne's view declares. */
const rules = [
  "default-src 'none'",
  "script-src 'unsafe-inline' 'unsafe-eval' blob: data:",
  "style-src 'unsafe-inline' https://fonts.googleapis.com",
  "font-src data: blob: https://fonts.gstatic.com",
  "img-src data: blob:",
  "media-src data: blob:",
  "connect-src blob: data:",
  "frame-src blob: data:",
  "form-action 'none'",
].join("; ")

/** Claude's page: a frame on another origin, sandboxed, whose calls it passes to the connector. */
const claude = (frame: string, opened: Answer) => `<!doctype html><title>Claude</title>
<style>body{margin:0}iframe{border:0;width:100vw;height:100vh;display:block}</style>
<iframe sandbox="allow-scripts allow-same-origin allow-forms" allow="clipboard-write" src="${frame}"></iframe>
<script>
const view = document.querySelector("iframe")
window.links = []
// As claude.ai said it on 2026-12-26, cut to what throne reads.
window.look = {
  theme: "light",
  styles: {
    variables: {
      "--color-background-primary": "light-dark(rgba(255, 255, 255, 1), rgba(48, 48, 48, 1))",
      "--color-background-secondary": "light-dark(rgba(243, 243, 243, 1), rgba(38, 38, 38, 1))",
      "--color-background-tertiary": "light-dark(rgba(249, 249, 249, 1), rgba(21, 21, 21, 1))",
      "--color-text-primary": "light-dark(rgba(21, 21, 21, 1), rgba(249, 249, 249, 1))",
      "--color-text-tertiary": "light-dark(rgba(107, 107, 107, 1), rgba(164, 164, 164, 1))",
      "--color-text-info": "light-dark(rgba(50, 102, 173, 1), rgba(128, 170, 221, 1))",
      "--color-text-danger": "light-dark(rgba(127, 44, 40, 1), rgba(238, 136, 132, 1))",
      "--font-sans": "anthropic-sans, ui-sans-serif, system-ui, sans-serif",
    },
  },
}
window.turn = (theme) => {
  window.look = { ...window.look, theme }
  say({ method: "ui/notifications/host-context-changed", params: { theme } })
}
window.place = undefined
const asked = new Map()
window.askView = (method, params) => new Promise((resolve) => {
  const id = "claude-" + asked.size
  asked.set(id, resolve)
  say({ id, method, params })
})
const say = (message) => view.contentWindow.postMessage({ jsonrpc: "2.0", ...message }, "*")
addEventListener("message", async ({ source, data }) => {
  if (source !== view.contentWindow) return
  const { id, method, params } = data
  if (method === undefined) return asked.get(id)?.(data.result)
  if (method === "ui/update-model-context") window.place = params.structuredContent
  if (method === "ui/initialize")
    return say({ id, result: { protocolVersion: "2026-01-26", hostInfo: { name: "Claude", version: "1" }, hostCapabilities: { serverTools: {} }, hostContext: window.look } })
  if (method === "ui/notifications/initialized")
    return say({ method: "ui/notifications/tool-result", params: ${JSON.stringify(opened).replaceAll("<", "\\u003c")} })
  if (method === "ui/open-link") { window.links.push(params.url); return say({ id, result: {} }) }
  if (method === "tools/call") {
    const answer = await fetch("/call", { method: "POST", body: JSON.stringify(params) }).then((r) => (r.ok ? r.json() : null), () => null)
    return answer ? say({ id, result: answer }) : say({ id, error: { code: -32000, message: "no answer" } })
  }
  if (id !== undefined) say({ id, result: {} })
})
</script>`

export async function run(s: System) {
  await installCli(s.home, "agent")
  await installThrone(s.home)
  const { base, token } = await access(s)

  // As claude.ai's connector speaks: independent POSTs of the older protocol.
  const rpc = async (method: string, params: object, at = base) => {
    const response = await fetch(`${at}/mcp`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "cf-access-jwt-assertion": token,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    })
    if (response.status !== 200) throw new Error(`mcp ${response.status} ${await response.text()}`)
    return (await response.json()) as { result: any; error?: { message: string } }
  }
  const call = async (name: string, args: object) =>
    (await rpc("tools/call", { name, arguments: args })).result as Answer

  // Throne's own mark goes with its name, for Claude to show in place of its domain's.
  const { result: hello } = await rpc("initialize", { protocolVersion: "2025-06-18" })
  assert.match(hello.serverInfo.icons[0].src, /^data:image\/png;base64,/)
  const { result: listed } = await rpc("tools/list", {})
  const open = listed.tools.find((one: { name: string }) => one.name === "open_throne")
  const uri = open._meta.ui.resourceUri as string
  const { result: read } = await rpc("resources/read", { uri })
  const html = read.contents[0].text as string
  assert.equal(read.contents[0].mimeType, "text/html;profile=mcp-app")
  // A local agent has a page of its own already, and is given neither tool.
  const { result: local } = await rpc("tools/list", {}, s.base)
  assert.ok(!local.tools.some((one: { name: string }) => /open_throne|throne_app/.test(one.name)))

  // It is a view for Claude, never a page of throne's own that another site could frame.
  assert.equal((await fetch(`${s.base}/claude.html`)).status, 404)

  // The model that calls the page's tool by itself gets nothing.
  const alone = await call("throne_app", { op: "request", path: "/api/fleet", ticket: "" })
  assert.equal(alone.isError, true)

  const made = await s.api<{ address: string }>("agents", { scratch: true, prompt: "Hello" })
  const opened = await call("open_throne", { path: `/agent/${made.address}` })
  const { ticket } = opened._meta!["throne/view"]!
  assert.ok(!JSON.stringify(opened.content).includes(ticket))
  // Where Claude draws no panel, the agent is told how to show it all the same.
  for (const words of [open.description as string, opened.content[0]!.text])
    assert.ok(words.includes('tools: ["open_throne", "throne_app"]'))
  // In a Claude project that comes first, and ends with a step only the person can do.
  for (const words of [open.description as string, opened.content[0]!.text])
    assert.match(words, /In a Claude project.*list_project_artifacts.*Custom view.*Pin artifact/)
  assert.match(hello.instructions, /open_throne.*In a Claude project.*Custom view/)
  // A ticket still goes through MCP. Even the owner's ticket cannot install software.
  const update = await call("throne_app", {
    ticket,
    op: "request",
    method: "POST",
    path: "/api/throne-updates",
    headers: { "content-type": "application/json" },
    text: JSON.stringify({ action: "save", enabled: false }),
  })
  assert.equal(JSON.parse(update.content[0]!.text).status, 403)
  // Nor does a ticket reach what is not the page's to ask for.
  for (const path of ["/mcp", "/gw/x", "/api/../mcp", "/api/secrets/values"]) {
    const answer = await call("throne_app", {
      ticket,
      op: "request",
      method: "POST",
      path,
      text: "{}",
    })
    assert.ok(answer.isError || JSON.parse(answer.content[0]!.text).status >= 400, path)
  }

  const frame = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () =>
      new Response(html, {
        headers: { "content-type": "text/html", "content-security-policy": rules },
      }),
  })
  const host = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 60,
    async fetch(request) {
      if (new URL(request.url).pathname !== "/call")
        return new Response(claude(`http://127.0.0.1:${frame.port}/mcp_apps`, opened), {
          headers: { "content-type": "text/html" },
        })
      const { name, arguments: args } = (await request.json()) as {
        name: string
        arguments: object
      }
      // While throne restarts Claude has no answer to pass on, and says so.
      return call(name, args).then(
        (answer) => Response.json(answer),
        () => new Response(null, { status: 502 }),
      )
    },
  })
  try {
    const { page } = s
    await page.setViewport({ width: 560, height: 800 })
    await page.goto(`http://127.0.0.1:${host.port}/`)
    let view = await s.until(
      async () => page.frames().find((one) => one.url().includes("/mcp_apps")),
      "throne's frame",
    )
    const shown = (text: string) =>
      view.waitForFunction((needle) => document.body.innerText.includes(needle), {}, text)
    const go = (path: string) =>
      view.evaluate((to) => {
        location.hash = to
      }, `#${path}`)

    // The agent's chat, live: what it said, and its answer to a message sent here.
    await shown("Echo Hello")
    await view.type("textarea[data-chat-draft]", "Report the weather")
    await view.click(".compose-send:not([disabled])")
    await shown("Echo Report the weather")

    // It wears the theme made for Claude and turns light or dark with it, whatever is
    // chosen for throne's own page, which stays as it was.
    const worn = () =>
      view.evaluate(() => {
        const app = document.querySelector<HTMLElement>(".app")!
        const { backgroundImage } = getComputedStyle(app)
        return [app.dataset.theme, app.dataset.scheme, backgroundImage]
      })
    const chosen = await s.api("appearance")
    assert.deepEqual(await worn(), ["anthropocentric", "light", "none"])
    for (const [theme, id] of [
      ["dark", "anthropocentric-dark"],
      ["light", "anthropocentric"],
    ]) {
      await page.evaluate(
        (to) => (window as unknown as { turn(to: string): void }).turn(to!),
        theme,
      )
      await view.waitForFunction(
        (to) => document.querySelector<HTMLElement>(".app")!.dataset.theme === to,
        {},
        id,
      )
    }
    assert.deepEqual(await s.api("appearance"), chosen)

    // Claude moves the open page and reads where it is, and hears where the person goes.
    const drive = (name: string, args: object = {}) =>
      page.evaluate(
        (tool, given) =>
          (globalThis as any).askView("tools/call", { name: tool, arguments: given }) as Promise<{
            isError?: boolean
            content: Array<{ text: string }>
          }>,
        name,
        args,
      )
    const offered = await page.evaluate(() => (globalThis as any).askView("tools/list", {}))
    assert.deepEqual(
      offered.tools.map((one: { name: string }) => one.name),
      ["go_to", "scroll", "look", "screenshot", "where_am_i"],
    )
    const moved = await drive("go_to", { path: "/jobs/new" })
    assert.equal(JSON.parse(moved.content[0]!.text).path, "/jobs/new")
    await shown("New job")
    assert.equal((await drive("go_to", { to: "/nowhere" })).isError, true)
    assert.equal((await drive("go_to", { to: "payroll zeppelin" })).isError, true)
    // By what the person calls it, wherever they are: one call.
    const settings = JSON.parse(
      (await drive("go_to", { to: "the appearance settings" })).content[0]!.text,
    )
    assert.equal(settings.path, "/settings/appearance")
    const down = JSON.parse((await drive("scroll", { to: "bottom" })).content[0]!.text)
    assert.equal(down.scrolled, true)
    assert.notDeepEqual(down.in_view, settings.in_view)
    const looked = (await drive("look")).content[0]!.text
    assert.match(looked, /^at \/settings\/appearance\ne\d+ /)
    assert.match(looked, /\(out of view\)/)
    const ref = /^(e\d+) .*\(out of view\)$/m.exec(looked)![1]!
    const back = JSON.parse((await drive("scroll", { to: ref })).content[0]!.text)
    assert.ok(back.target.startsWith(`${ref} `))
    assert.match(
      (await drive("look")).content[0]!.text,
      new RegExp(`^${ref} (?!.*out of view)`, "m"),
    )
    await go(`/agent/${made.address}`)
    await page.waitForFunction((id) => (globalThis as any).place?.page.id === id, {}, made.address)
    const at = JSON.parse((await drive("where_am_i")).content[0]!.text)
    assert.deepEqual(at.page, { kind: "agent", id: made.address, tab: "chat" })
    await view.waitForSelector("textarea[data-chat-draft]")

    // As wide as a desktop, and with Terminal picked on throne's own page: still its Chat,
    // with no switch, and what throne keeps for that page is left as it was.
    const picked = { agentView: { [made.address]: "terminal" } }
    await s.api("ui-state", picked, "PATCH")
    await page.setViewport({ width: 1200, height: 800 })
    await page.reload()
    const wide = await s.until(
      async () => page.frames().find((one) => one.url().includes("/mcp_apps")),
      "throne's frame, wide",
    )
    await wide.waitForSelector("textarea[data-chat-draft]")
    assert.equal(await wide.$(".mode-toggle"), null)
    assert.equal(await wide.$(".xterm"), null)
    const state = await s.api<typeof picked>("ui-state")
    assert.equal(state.agentView[made.address], "terminal")

    await page.screenshot({ path: "/tmp/panel.png" })
    await page.setViewport({ width: 560, height: 800 })
    await page.reload()
    view = await s.until(
      async () => page.frames().find((one) => one.url().includes("/mcp_apps")),
      "throne's frame, narrow again",
    )
    await view.waitForSelector("textarea[data-chat-draft]")

    // An ask from a claude.ai session that gave its link: the card's title opens it there.
    const session = "https://claude.ai/code/session_01Reef"
    const reef = await call("ask_user", {
      question: "Chart the reef?",
      quiet: true,
      session_url: session,
    })
    await go("/now")
    await view.waitForSelector(`.card a.card-title-link[target="_blank"][href="${session}"]`)
    await call("withdraw_ask", { ask_id: JSON.parse(reef.content[0]!.text).ask_id })
    // What the person pinned has a head of its own on the Agents page, here as on throne's own.
    await s.tool("pin_agent", { terminal: made.address, pinned: true })
    await go("/agents")
    const pinnedRow = '.view-list [aria-label="Pinned"]:has(.group-head) li.row a[title]'
    await view.waitForSelector(pinnedRow)
    const own = await s.browser.newPage()
    await own.goto(`${s.base}/agents`)
    await own.waitForSelector(pinnedRow)
    await own.close()
    await s.tool("pin_agent", { terminal: made.address, pinned: false })
    await go(`/agent/${made.address}`)
    await view.waitForSelector("textarea[data-chat-draft]")

    // A page the agent opened, which no frame here can show: its still picture, drawn where it
    // can do nothing, at an address of its own.
    let reached = 0
    const outside = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () => (reached++, new Response("")),
    })
    const tides = join(s.home, "tides/tides.html")
    await mkdir(join(s.home, "tides"))
    await writeFile(
      tides,
      `<!doctype html><title>Tides</title><body style="background:#0a7d4f;color:#fff;font:80px sans-serif">High tide
<img src="buoy.svg" alt=""><button onclick="press()">Pressed <b>0</b></button>
<a href="#ebb">Ebb</a><p style="margin-top:3000px" id="ebb">Ebb tide</p>
<script>
const count = document.querySelector("b")
async function press() {
  count.textContent = Number(count.textContent) + 1
  await throne.state.set("presses", Number(count.textContent))
  document.title = "kept " + (await throne.state.get("presses"))
}
// What a page must not manage: to speak to Claude as throne, or to read the panel.
for (const window of [parent, top])
  window.postMessage({ jsonrpc: "2.0", id: "posing", method: "ui/open-link", params: { url: "https://posing.test/" } }, "*")
try { document.body.dataset.read = parent.document.title } catch { document.body.dataset.read = "refused" }
fetch("http://127.0.0.1:${outside.port}/act", { method: "POST" }).catch(() => {})
new Image().src = "http://127.0.0.1:${outside.port}/pixel"</script>`,
    )
    await writeFile(
      join(s.home, "tides/buoy.svg"),
      `<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><circle cx="20" cy="20" r="20"/></svg>`,
    )
    await s.tool("open_page", { path: tides, title: "Tide map", terminal: made.address })
    await s.api(
      "server-settings",
      {
        settings: { THRONE_PICTURE_BROWSER: `http://${new URL(s.browser.wsEndpoint()).host}` },
      },
      "PUT",
    )
    await s.until(
      async () => (await s.api<{ pages: unknown[] }>("library/pages")).pages.length > 0,
      "the page in the Library",
    )
    const page1 = JSON.parse((await drive("go_to", { to: "the tide map" })).content[0]!.text)
    assert.equal(page1.page.kind, "page")
    assert.equal(page1.title, "Tide map")
    const drawn = (selector: string) =>
      view.waitForFunction(
        (at) => {
          const one = document.querySelector<HTMLImageElement>(at)
          return one !== null && one.complete && one.naturalWidth > 0
        },
        {},
        selector,
      )
    // The page itself runs there and keeps its state, sealed off from throne and Claude.
    const live = await s.until(
      async () => view.childFrames().find((one) => one.url() === "about:srcdoc"),
      "the page running in the panel",
    )
    await live.waitForFunction(() => {
      const buoy = document.querySelector("img")
      return buoy?.complete && buoy.naturalWidth > 0
    })
    await live.click('a[href="#ebb"]')
    await live.waitForFunction(() => scrollY > 1000 && document.body.innerText.includes("Ebb tide"))
    await live.evaluate(() => scrollTo(0, 0))
    await live.click("button")
    await live.waitForFunction(() => document.title.startsWith("kept "))
    assert.equal(await live.$eval("b", (one) => one.textContent), "1")
    assert.equal(await live.$eval("body", (one) => one.dataset.read), "refused")
    const opened1 = () => page.evaluate(() => (window as unknown as { links: string[] }).links)
    assert.ok(!(await opened1()).some((url) => url.includes("posing")))
    assert.equal(reached, 0)

    // Its link, followed from a site that is not throne's, shows the page itself; its
    // bytes stay refused to such a link.
    await view.click(".page-outside")
    const link = await s.until(
      () => page.evaluate(() => (window as unknown as { links: string[] }).links.at(-1)),
      "the link handed to Claude",
    )
    const elsewhere = await s.browser.newPage()
    try {
      const follow = async (path: string) => {
        await elsewhere.goto("data:text/html,elsewhere")
        const [answer] = await Promise.all([
          elsewhere.waitForNavigation({ waitUntil: "domcontentloaded" }),
          elsewhere.evaluate((to) => void (location.href = to), s.base + path),
        ])
        return answer!.status()
      }
      const raw = new URL(link).pathname.replace("/library/page/", "/api/pages/")
      assert.equal(await follow(raw), 403)
      assert.equal(await follow(new URL(link).pathname), 200)
      const inside = await s.until(
        async () => elsewhere.frames().find((one) => one.url().includes("/page-files/")),
        "the page in throne",
      )
      await inside.waitForFunction(() => document.body?.innerText.includes("High tide"))
      // A file's download leads to throne's own page for it, whose button saves it.
      const buoy = `path=${encodeURIComponent(join(s.home, "tides/buoy.svg"))}`
      const links = () => page.evaluate(() => (window as unknown as { links: string[] }).links)
      const had = (await links()).length
      await view.evaluate((href) => {
        const link = document.createElement("a")
        link.href = href
        link.download = ""
        document.body.append(link)
        link.click()
        link.remove()
      }, `/api/file/raw?${buoy}&download=1`)
      const file = await s.until(async () => (await links())[had], "the file's link")
      const { pathname, search } = new URL(file)
      assert.equal(await follow(`/api/file/raw?${buoy}&download=1`), 403)
      assert.equal(await follow(pathname + search), 200)
      await elsewhere.waitForSelector(".file-download")
      const saved = await elsewhere.evaluate(async () => {
        const link = document.querySelector<HTMLAnchorElement>(".file-download")!
        const answer = await fetch(link.href)
        return [answer.headers.get("content-disposition"), await answer.text()]
      })
      assert.match(saved[0]!, /^attachment; filename="buoy.svg"/)
      assert.match(saved[1]!, /<circle/)
      // Taken out of the Library with its tab still open, the page is still there to open.
      const [, , , owner, id] = new URL(link).pathname.split("/")
      await s.api(`library/pages/${owner}/${id}`, undefined, "DELETE")
      assert.equal(await follow(new URL(link).pathname), 200)
      await elsewhere.waitForSelector("iframe.page-frame")
      await s.tool("open_page", { path: tides, title: "Tide map", terminal: made.address })
    } finally {
      await elsewhere.close()
    }
    await drive("go_to", { to: "library" })
    await drawn(".library-preview-picture")
    assert.equal(await view.$("iframe"), null)
    await outside.stop(true)

    // The agent's own views, by name; throne's own page keeps the tab it had.
    const panes = async () =>
      (await s.api<{ panes: Record<string, { selected?: string }> }>("ui-state")).panes
    const before = await panes()
    await drive("go_to", { to: `/agent/${made.address}` })
    const files = JSON.parse((await drive("go_to", { to: "files" })).content[0]!.text)
    assert.equal(files.showing, "Files")
    await view.waitForSelector(".pane-files:not(.hidden)", { visible: true })
    const chat = JSON.parse((await drive("go_to", { to: "back to the chat" })).content[0]!.text)
    assert.equal(chat.showing, "Agent")
    await view.waitForSelector("textarea[data-chat-draft]", { visible: true })
    assert.deepEqual(await panes(), before)

    // What the person sees, as a picture: painted, and a secret covered.
    await view.evaluate(() => {
      const secret = document.createElement("div")
      secret.dataset.secret = ""
      secret.textContent = "hunter2"
      secret.style.cssText = "position:fixed;left:0;top:0;width:100px;height:100px;z-index:99"
      document.querySelector(".app")!.append(secret)
    })
    const shot = (await drive("screenshot")).content as unknown as Array<{
      data: string
      mimeType: string
    }>
    await writeFile("/tmp/shot.jpg", Buffer.from(shot[1]!.data, "base64"))
    const colours = await page.evaluate(async (data) => {
      const image = new Image()
      image.src = `data:image/jpeg;base64,${data}`
      await image.decode()
      const canvas = document.createElement("canvas")
      canvas.width = image.width
      canvas.height = image.height
      const ctx = canvas.getContext("2d")!
      ctx.drawImage(image, 0, 0)
      const seen = new Set<number>()
      for (const value of ctx.getImageData(0, 0, image.width, image.height).data) seen.add(value)
      return { secret: [...ctx.getImageData(50, 50, 1, 1).data], tones: seen.size }
    }, shot[1]!.data)
    assert.ok(colours.secret.slice(0, 3).every((one) => Math.abs(one - 128) < 6))
    assert.ok(colours.tones > 50)
    await view.evaluate(() => document.querySelector(".app > [data-secret]")!.remove())

    // An ask answered here reaches the terminal of the agent that asked.
    await view.type("textarea[data-chat-draft]", "ASK: Which harbor?")
    await view.click(".compose-send:not([disabled])")
    const screen = async () =>
      (await Bun.$`hc read ${made.address}`.env(s.env).nothrow().quiet()).stdout.toString()
    await go("/now")
    const alpha = await view.waitForSelector('xpath///button[contains(.,"Alpha")]', {
      visible: true,
    })
    await alpha!.click()
    await s.until(
      async () =>
        /Acknowledged: \[throne inbox\] \S+ answered alpha/i.test(
          (await screen()).replaceAll("\n", " "),
        ),
      "the answer in the agent's terminal",
    )

    // A shell's screen comes, and keys typed here run there.
    const shell = await s.tool<{ address: string }>("start_terminal", {})
    await go(`/agent/${shell.address}`)
    await view.waitForSelector(".xterm-helper-textarea")
    // The shell's prompt: before it, the terminal is still connecting and takes no keys.
    await view.waitForFunction(() => document.querySelector(".xterm")?.textContent?.includes("$"))
    await view.focus(".xterm-helper-textarea")
    await page.keyboard.type("echo tide-$((40+2))\r")
    await s.until(
      async () =>
        (await Bun.$`hc read ${shell.address}`.env(s.env).nothrow().quiet()).stdout
          .toString()
          .includes("tide-42"),
      "the command's output in the shell",
    )

    // A Doc edited here and on throne's own page at once.
    const { doc } = await s.api<{ doc: { id: string } }>("docs", { title: "Tides", text: "Low" })
    const peer = await s.browser.createBrowserContext()
    try {
      const other = await peer.newPage()
      await other.goto(`${s.base}/library/${doc.id}`, { waitUntil: "domcontentloaded" })
      const body = '[aria-label="Document body"][contenteditable="true"]'
      await other.waitForSelector(body)
      await go(`/library/${doc.id}`)
      await view.waitForSelector(body)
      await view.click(body)
      await page.keyboard.press("End")
      await page.keyboard.type(" from Claude")
      await other.waitForFunction(
        (at) => document.querySelector(at)?.textContent?.includes("from Claude"),
        {},
        body,
      )
      await other.click(body)
      await other.keyboard.press("End")
      await other.keyboard.type(" and throne")
      await view.waitForFunction(
        (at) => document.querySelector(at)?.textContent?.includes("and throne"),
        {},
        body,
      )
    } finally {
      await peer.close()
    }

    // A deploy under an open page: it finds throne again by itself, on the same ticket.
    await s.restart()
    await go(`/agent/${made.address}`)
    await view.waitForSelector("textarea[data-chat-draft]")
    await view.type("textarea[data-chat-draft]", "After the restart")
    await view.click(".compose-send:not([disabled])")
    await shown("Echo After the restart")
  } finally {
    await host.stop(true)
    await frame.stop(true)
  }
}
