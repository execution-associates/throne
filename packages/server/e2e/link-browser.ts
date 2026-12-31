// Throne in an ordinary browser, over the link: a real Chrome with a passkey, the page as a site
// serves it, and all of throne behind it. The site here has one person, who is signed in; the
// real one's accounts are its own tests' business.
import assert from "node:assert/strict"
import { mkdir, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { mcpHeaders, modernParams, type Terminal } from "@throne/protocol"
import puppeteer, { type Browser, type CDPSession, type Page } from "puppeteer-core"
import { fromBase64url, publicKeyOf, newKeyPair, toBase64url } from "@throne/link"
import pkg from "../../../package.json"
import { TestPasskey } from "../test/managed/passkey.ts"
import { pairWith, TestApp } from "../test/managed/app.ts"
import { TestRelay } from "../test/managed/relay.ts"
import { shell } from "./link.ts"
import { installCli, installThrone, type System, throne } from "./system.ts"

const built = resolve(import.meta.dir, "../../../.dev/open")
/** As the site sends it (docs/development.md, The link). */
const policy =
  "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; media-src 'self' blob:; font-src 'self' data:; connect-src 'self' blob:; worker-src 'self' blob:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"

/** What the page hands the site for an assistant that was let in. */
interface Allowed {
  readonly level: string
  readonly machine: string
  readonly machineKey: string
  readonly key: string
}

function siteFor(
  more: (request: Request, url: URL) => Promise<Response | undefined>,
  frames: () => string,
) {
  /** How often somebody signed out here, and whether that can be reached. */
  const out = { times: 0, down: false }
  const allowed: Allowed[] = []
  const known: Array<{ id: string; publicKey: string }> = []
  const machines = new Map<string, string>()
  const tokens = new Set<string>()
  /** The session and payload of each accepted submission, and the status to return. */
  const feedback = { status: 200, got: [] as Array<{ said: unknown; cookie: string | null }> }
  /** What the site says of why nothing opens through it, and that it lets no machine in. */
  const closed: { why?: { title: string; text: string; path?: string; label?: string } } = {}
  const relay = new TestRelay(async (request, url) => {
    const own = await more(request, url)
    if (own && url.pathname !== "/api/link/addresses") return own
    // This site has no cloud machines, unless a journey brings one.
    if (url.pathname === "/api/cloud") return Response.json({ machine: null })
    if (url.pathname === "/blank")
      return new Response("<!doctype html><title>x</title>", {
        headers: { "content-type": "text/html" },
      })
    if (url.pathname === "/api/link/addresses")
      return Response.json({
        addresses: [
          ...(own ? ((await own.json()) as { addresses: unknown[] }).addresses : []),
          ...[...machines].map(([machineId, name], index) => ({
            slug: `desk-${index + 1}-abc123`,
            machineId,
            name,
            cloud: false,
            owner: true,
          })),
        ],
      })
    if (/^\/(?:desk-\d+-abc123|sky--blue-abc123)\//.test(url.pathname))
      return new Response(Bun.file(join(built, "index.html")), {
        headers: { "content-security-policy": `${policy}; frame-src ${frames()}` },
      })
    if (url.pathname.startsWith("/open/")) {
      const asked = url.pathname.slice("/open/".length)
      const name = asked === "" || asked === "connect" ? "index.html" : asked
      const file = Bun.file(join(built, name))
      if (!(await file.exists())) return new Response("not found", { status: 404 })
      return new Response(file, {
        headers: { "content-security-policy": `${policy}; frame-src ${frames()}` },
      })
    }
    if (url.pathname === "/api/me")
      return Response.json({ user: { id: "u1", email: "ada@example.test" } })
    // An assistant such as claude.ai, as far as the site knows it.
    if (url.pathname === "/api/assistant/ask")
      return Response.json({
        name: "Claude",
        host: "claude.example",
        machineId: relay.rooms()[0],
        machineName: "Desk",
        machines: request.headers.get("cookie")?.includes("guest=yes") ? [] : relay.rooms(),
      })
    if (url.pathname === "/api/assistant/allow") {
      const proposal = (await request.json()) as Allowed & { request: string }
      const probe = await connectAssistant(`http://localhost:${relay.server.port}`, proposal)
      const listed = await probe.request("GET", "/tools")
      const denied = await probe.request("POST", "/call", { name: "list_agents" })
      if (listed.json<{ level: string }>().level !== "full" || denied.status !== 403)
        return new Response("bad grant", { status: 400 })
      allowed.push(proposal)
      if (proposal.request === "refused") {
        probe.close()
        return new Response("refused", { status: 403 })
      }
      assert.equal((await probe.request("POST", "/confirm")).status, 200)
      probe.close()
      return Response.json({ url: "/blank?code=1" })
    }
    if (url.pathname === "/api/feedback" && request.method === "POST") {
      if (feedback.status !== 200) return new Response("down", { status: feedback.status })
      feedback.got.push({ said: await request.json(), cookie: request.headers.get("cookie") })
      return Response.json({ kept: true })
    }
    if (url.pathname === "/api/link/passkeys") return Response.json(known)
    if (url.pathname === "/api/link/browser") {
      tokens.add(((await request.json()) as { request: string }).request)
      return Response.json({ kept: true })
    }
    if (url.pathname === "/api/signin/out" && request.method === "POST") {
      if (out.down) return new Response("down", { status: 503 })
      out.times++
      return Response.json({ signedOut: true })
    }
    if (url.pathname === "/api/link/app/leave") return Response.json({ left: true })
    if (url.pathname === "/api/link/app/me") return Response.json({ signedIn: true })
    if (url.pathname === "/api/link/app/machines") {
      if (request.method === "GET")
        return Response.json(
          [...machines].map(([id, name]) => ({
            id,
            name,
            online: relay.rooms().includes(id),
            since: null,
            ...(closed.why ? { why: closed.why } : {}),
          })),
        )
      const { id, name } = (await request.json()) as { id: string; name: string }
      machines.set(id, name)
      return Response.json({ kept: true })
    }
    return undefined
  })
  return {
    relay,
    known,
    allowed,
    closed,
    out,
    feedback,
    site: `http://localhost:${relay.server.port}`,
  }
}

async function register(page: Page, name: string) {
  return page.evaluate(async (name) => {
    const made = (await navigator.credentials.create({
      publicKey: {
        challenge: new Uint8Array(32),
        rp: { id: location.hostname, name: "site" },
        user: { id: new Uint8Array(16), name, displayName: name },
        pubKeyCredParams: [{ type: "public-key", alg: -7 }],
        authenticatorSelection: { residentKey: "required", userVerification: "required" },
      },
    })) as PublicKeyCredential
    const data = new Uint8Array(
      (made.response as AuthenticatorAttestationResponse).getAuthenticatorData(),
    )
    // The public key follows the id, which follows 53 bytes and its own length in two.
    const cose = data.slice(55 + ((data[53]! << 8) | data[54]!))
    const text = btoa(String.fromCharCode(...cose))
    return {
      id: made.id,
      publicKey: text.replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, ""),
    }
  }, name)
}

export const authenticator = async (page: Page) => {
  const chrome = await page.createCDPSession()
  await chrome.send("WebAuthn.enable")
  const { authenticatorId } = await chrome.send("WebAuthn.addVirtualAuthenticator", {
    options: {
      protocol: "ctap2",
      transport: "internal",
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  })
  let taps = 0
  chrome.on("WebAuthn.credentialAsserted", () => void taps++)
  return { chrome, authenticatorId, taps: () => taps }
}
const credentials = async (chrome: CDPSession, authenticatorId: string) =>
  (await chrome.send("WebAuthn.getCredentials", { authenticatorId })).credentials

const button = (label: string) => `xpath///button[normalize-space(.)=${JSON.stringify(label)}]`
export const press = async (page: Page, label: string) => {
  const found = await page.waitForSelector(button(label), { visible: true, timeout: 15_000 })
  await found!.click()
}
export const shows = (page: Page, text: string, timeout = 15_000) =>
  page
    .waitForFunction((want) => document.body.innerText.includes(want), { timeout }, text)
    .catch(async () => {
      const now = await page.evaluate(() => document.body.innerText)
      throw new Error(
        `the page never showed ${JSON.stringify(text)}; it says: ${now.slice(0, 600)}`,
      )
    })
export const words = (page: Page) =>
  page.$$eval("[data-testid=words] li", (all) => all.map((one) => one.textContent!))
export const isOpen = (page: Page) =>
  page
    .waitForFunction(
      () =>
        document.querySelector("#app .app") !== null &&
        document.getElementById("gate")!.dataset.as === "none",
      { timeout: 45_000 },
    )
    .catch(async () => {
      throw new Error(
        `not open; the page says: ${await page.evaluate(() => document.body.innerText.slice(0, 600))}`,
      )
    })

/** A person's browser with the machine open in it: let in at the shell, and by their passkey. */
export async function openInBrowser(
  s: System,
  /** What else the site answers. */
  more: (request: Request, url: URL) => Promise<Response | undefined> = async () => undefined,
  /** The one other origin that the site lets its page frame. */
  frames: () => string = () => "'none'",
  adding = false,
) {
  const { relay, known, allowed, closed, out, feedback, site } = siteFor(more, frames)
  const mistakes: string[] = []
  const watch = (page: Page) => {
    page.on("pageerror", (error) => mistakes.push(String(error)))
    page.on("console", (one) => {
      if (/Content Security Policy|Refused to/.test(one.text())) mistakes.push(one.text())
    })
  }
  // The person's passkey at the site, as signing up there made it.
  const page = await (await s.browser.createBrowserContext()).newPage()
  watch(page)
  await page.setViewport({ width: 1280, height: 820 })
  await page.goto(`${site}/blank`)
  const own = await authenticator(page)
  known.push(await register(page, "ada"))

  // In the browser: this one may use the relay, and a machine is connected with its code.
  if (adding) {
    await page.goto(`${site}/open/?add=1`)
    await page.waitForSelector("#code")
    await page.type("#code", "wrong")
    await press(page, "Connect")
    await shows(page, "No machine is waiting with that code")
    await press(page, "Back to Machines")
    await page.waitForFunction(() => location.pathname === "/machines")
    await page.goto(`${site}/open/?add=1`)
  } else {
    await page.goto(`${site}/open/`)
    await shows(page, "Signed in as ada@example.test")
    await press(page, "Use throne in this browser")
  }
  await shows(page, `throne join ${site}`)
  const joining = shell(s, "join", site)
  joining.type("yes")
  const code = await s.until(
    async () => /^ {4}((?:[0-9A-Z]{4}-){6}[0-9A-Z]{2})$/m.exec(joining.said())?.[1],
    "the code",
  )
  await page.type("#code", code)
  await press(page, "Connect")
  await page.waitForSelector("[data-testid=words] li")
  const six = await words(page)
  await s.until(async () => joining.said().includes("[y/N]"), "the question")
  assert.match(joining.said(), /A browser that calls itself "Chrome on Linux"/)
  assert.ok(joining.said().includes(six.join("  ")), "both screens show the same six words")
  await press(page, "They match")
  if (adding) {
    await shows(page, "Now confirm in the terminal")
    await shows(page, "Type y and press Enter")
    assert.deepEqual(await words(page), six)
  }
  joining.type("y")
  await press(page, "Show your passkey")
  assert.equal(await joining.ended, 0, joining.said())

  // And opened, by the same tap.
  await isOpen(page)
  if (adding) {
    assert.equal(new URL(page.url()).search, "")
    assert.equal(new URL(page.url()).pathname, "/desk-1-abc123/")
    assert.match(
      await page.evaluate(() => sessionStorage.getItem("throne-open-machine") ?? ""),
      /^m_/,
    )
  }
  assert.equal(own.taps(), 1, "one tap lets a new browser in and opens it")
  /** One of throne's own pages, by the address it has there. */
  const go = (hash: string) => page.evaluate((to) => void (location.hash = to), hash)
  return { relay, site, page, own, code, mistakes, watch, go, allowed, closed, out, feedback }
}

/** Writes to the site from the page's footer: what is typed stays until it got there. */
export async function sayToSite(
  page: Page,
  feedback: Awaited<ReturnType<typeof openInBrowser>>["feedback"],
) {
  await page.evaluate(() => void (document.cookie = "session=ada; path=/"))
  const open = '.usage-feedback[aria-label="Send feedback"][title="Send feedback"]'
  const button = await page.waitForSelector(open, { visible: true })
  assert.equal(await button!.evaluate((node) => getComputedStyle(node).cursor), "pointer")
  const field = ".feedback textarea"
  const typed = () => page.$eval(field, (node) => (node as HTMLTextAreaElement).value)
  const shut = () => page.waitForFunction(() => !document.querySelector(".feedback"))
  await button!.focus()
  await page.keyboard.press("Enter")
  await page.waitForSelector(field, { visible: true })
  await shows(page, "Nothing from your machine goes along.")
  await page.waitForFunction(() => document.activeElement?.tagName === "TEXTAREA")
  await page.keyboard.type("The tide table is off")
  await page.keyboard.press("Escape")
  await shut()
  await button!.click()
  await page.waitForSelector(field, { visible: true })
  assert.equal(await typed(), "The tide table is off", "closing keeps what was typed")
  for (const [status, why] of [
    [503, "It didn't reach us."],
    [401, "You are signed out."],
    [409, "Your account changed."],
    [429, "That is a lot at once."],
  ] as const) {
    feedback.status = status
    await page.click(".feedback button[type=submit]")
    await shows(page, why)
    assert.equal(await typed(), "The tide table is off", "a failed send keeps it too")
  }
  feedback.status = 200
  const before = feedback.got.length
  await page.click(`.feedback button[type=submit]`)
  await shows(page, "Thank you. It reached us.")
  assert.equal(feedback.got.length, before + 1)
  const { said, cookie } = feedback.got.at(-1)!
  const { page: kind, ...rest } = said as { page: string }
  assert.deepEqual(rest, { text: "The tide table is off", version: pkg.version })
  // The kind of page, and nothing that was on it.
  assert.match(kind, /^[a-zA-Z]+$/)
  assert.match(cookie ?? "", /session=ada/, "by the site's own session")
  await page.click(".feedback .sheet-foot button")
  await shut()
  await button!.click()
  await page.waitForSelector(field, { visible: true })
  assert.equal(await typed(), "", "what was sent is not there again")
  await page.click(".feedback .sheet-foot button")
  await shut()
}

/** The browser protocol of a client that connected with Read. */
async function connectReader(s: System, site: string) {
  const joining = shell(s, "join")
  joining.type("yes")
  const code = await s.until(
    async () => /^ {4}((?:[0-9A-Z]{4}-){6}[0-9A-Z]{2})$/m.exec(joining.said())?.[1],
    "the older browser's pairing code",
  )
  const passkey = new TestPasskey()
  const sign = (challenge: string) => passkey.prove({ challenge, origin: site })
  const browser = await pairWith(site, code.replaceAll("-", ""), {
    browser: (challenge) => ({ passkey: passkey.passkey, proof: sign(challenge) }),
    compare: async () => {
      await s.until(async () => joining.said().includes("[y/N]"), "the pairing question")
      joining.type("y")
      return true
    },
  })
  assert.equal(await joining.ended, 0, joining.said())
  const app = newKeyPair()
  let asked = false
  let added = false
  await assert.rejects(
    TestApp.open(site, browser, {
      prove: ({ challenge }) => {
        if (asked) return { t: "proof", proof: sign(challenge) }
        asked = true
        return { t: "assistant", key: toBase64url(app.public), name: "Reader", level: "read" }
      },
      told: (message, channel) => {
        if (message.t === "assistant-in") {
          added = true
          channel.close()
        }
      },
    }),
    /refused/,
  )
  assert.ok(added)
  return TestApp.open(site, { ...browser, app })
}

function connectAssistant(site: string, { key, machine, machineKey }: Allowed) {
  const secret = fromBase64url(key)
  return TestApp.open(site, {
    id: machine,
    key: fromBase64url(machineKey),
    app: { secret, public: publicKeyOf(secret) },
  })
}

export async function run(s: System) {
  await installCli(s.home, "agent")
  await installThrone(s.home)
  const { relay, site, page, own, code, mistakes, watch, go, allowed, closed, feedback } =
    await openInBrowser(s)
  try {
    // The day's work, by the page's own screens.
    await go("#/agents")
    await (await page.waitForSelector('button[aria-label="New agent"]', { visible: true }))!.click()
    const prompt = await page.waitForSelector('textarea[aria-label="Prompt (optional)"]')
    await prompt!.type("Survey the harbor")
    const create = 'form[aria-label="New agent"] button[type=submit]:not([disabled])'
    await (await page.waitForSelector(create, { visible: true }))!.click()
    await shows(page, "Echo Survey the harbor", 30_000)
    const { terminals } = await s.api<{ terminals: Terminal[] }>("fleet")
    const agent = terminals.find((one) => one.labels["throne.kind"] === "agent")!.address

    // What an agent made is its picture here, and nothing of it runs beside the machine's keys.
    await mkdir(join(s.home, "tides"), { recursive: true })
    await writeFile(
      join(s.home, "tides/index.html"),
      `<!doctype html><title>Tide map</title><script>for (const one of [window, parent, top]) { try { one.__ran = true } catch {} }</script>`,
    )
    const opened = await throne(
      s,
      [
        "throne",
        "mcp",
        "open-page",
        "--path",
        join(s.home, "tides/index.html"),
        "--title",
        "Tide map",
        "--terminal",
        agent,
      ],
      { HC_TERMINAL_ID: agent },
    )
    assert.equal(opened.code, 0, opened.err)
    const { pages } = await s.api<{ pages: Array<{ page: string; id: string }> }>("library/pages")
    await go(`#/library/page/${pages[0]!.page}/${pages[0]!.id}`)
    await shows(page, "This page runs on the machine's own throne only.")
    await Bun.sleep(1000)
    assert.deepEqual(
      await page.evaluate(() => ({
        frames: document.querySelectorAll("iframe, frame, object, embed").length + window.length,
        ran: "__ran" in window,
      })),
      { frames: 0, ran: false },
    )

    // Open feedback from the footer using the keyboard.
    await sayToSite(page, feedback)

    // A phone loses its network all day: the page comes back by itself, with no tap for it.
    relay.cut()
    await page.waitForFunction(() => document.getElementById("gate")!.dataset.as === "bar")
    await isOpen(page)
    assert.equal(own.taps(), 1)
    await go("#/agents")
    await shows(page, "scratch")

    // Another browser is let in from this one: the same words on both, and the passkey here.
    const phone = await (await s.browser.createBrowserContext()).newPage()
    watch(phone)
    // As Safari does: the browser's own key works, and what would be stored of it is nothing.
    await phone.evaluateOnNewDocument(() => {
      const [clone, put] = [structuredClone, IDBObjectStore.prototype.put]
      const isLost = (one: unknown) => one instanceof CryptoKey && one.algorithm.name === "X25519"
      window.structuredClone = ((one: unknown) => (isLost(one) ? null : clone(one))) as typeof clone
      IDBObjectStore.prototype.put = function (one: { own?: { privateKey?: unknown } }, ...key) {
        if (isLost(one?.own?.privateKey))
          throw new DOMException("the key path did not yield a value", "DataError")
        return put.call(this, one, ...key)
      }
    })
    await phone.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true })
    const synced = await authenticator(phone)
    for (const credential of await credentials(own.chrome, own.authenticatorId))
      await synced.chrome.send("WebAuthn.addCredential", {
        authenticatorId: synced.authenticatorId,
        credential,
      })
    await go("#/settings/server")
    await press(page, "Connect another browser or phone")
    const invited = await page.waitForSelector("[data-testid=invite-code]")
    const second = await invited!.evaluate((node) => node.textContent!)
    await phone.goto(`${site}/open/`)
    await press(phone, "Use throne in this browser")
    await phone.waitForSelector("#code")
    assert.ok(
      await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      "nothing is wider than the phone",
    )
    await phone.type("#code", second)
    await press(phone, "Connect")
    await phone.waitForSelector("[data-testid=words] li")
    await page.waitForSelector("[data-testid=words] li")
    assert.deepEqual(await words(phone), await words(page))
    await press(phone, "They match")
    await press(page, "They match, let it in")
    await press(phone, "Show your passkey")
    await shows(page, "is connected")
    assert.equal(own.taps(), 2)
    await press(page, "Done")
    await isOpen(phone)
    assert.equal(synced.taps(), 1)
    await phone.evaluate(() => void (location.hash = "#/agents"))
    await shows(phone, "scratch")

    // A phone has no footer: the same is a row of its Settings.
    await phone.evaluate(() => void (location.hash = "#/settings"))
    assert.equal(await (await phone.$(".usage-feedback"))!.isVisible(), false)
    await press(phone, "Send feedback")
    const box = await phone.waitForSelector(".feedback textarea", { visible: true })
    await box!.type("From the phone")
    // With the keyboard up, what is left of the screen holds the field and its Send.
    await phone.setViewport({ width: 390, height: 430, isMobile: true, hasTouch: true })
    assert.ok(
      await phone.evaluate(() =>
        [".feedback textarea", ".feedback button[type=submit]"].every((one) => {
          const at = document.querySelector(one)!.getBoundingClientRect()
          return at.top >= 0 && at.bottom <= innerHeight && at.height > 0
        }),
      ),
      "the field and Send are on the screen",
    )
    await phone.click(".feedback button[type=submit]")
    await shows(phone, "Thank you. It reached us.")
    await phone.click(".feedback .sheet-foot button")
    await phone.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true })
    assert.deepEqual(feedback.got.at(-1)!.said, {
      text: "From the phone",
      page: "settings",
      version: pkg.version,
    })

    const reader = await connectReader(s, site)
    // An assistant is let in from here with one tap, and works on the machine by its own key.
    await page.goto(`${site}/open/connect?request=r1`)
    await shows(page, "Let Claude into Desk?")
    await shows(page, "You go back to claude.example")
    assert.equal(await page.$('input[name="level"]'), null)
    await press(page, "Allow with your passkey")
    await page.waitForFunction(() => location.pathname === "/blank")
    assert.equal(own.taps(), 3)
    assert.equal(allowed[0]!.level, "full")
    const assistant = await connectAssistant(site, allowed[0]!)
    const catalog = (await assistant.request("GET", "/tools")).json<{
      level: string
      tools: unknown[]
    }>()
    assert.equal(catalog.level, "full")
    const params = modernParams({}, { name: "throne-e2e", version: "1" })
    const local = await fetch(`${s.base}/mcp`, {
      method: "POST",
      headers: mcpHeaders("tools/list", params),
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params }),
    })
    const { result } = (await local.json()) as { result: { tools: unknown[] } }
    assert.deepEqual(
      catalog.tools,
      result.tools,
      "the same tools, descriptions and schemas as local MCP",
    )
    await Bun.$`bun ${join(import.meta.dir, "../../cloud/test/compare-mcp.ts")} ${s.base}`
    const call = async (name: string, args: Record<string, unknown>) =>
      (await assistant.request("POST", "/call", { name, arguments: args })).json<{
        content: Array<{ text: string }>
        isError?: boolean
      }>()
    const made = await call("create_agent", { scratch: true, prompt: "Count the gulls" })
    assert.ok(!made.isError, made.content[0]!.text)
    const { address } = JSON.parse(made.content[0]!.text) as { address: string }
    await s.until(
      async () =>
        (await call("read_agent", { agent: address })).content[0]!.text.includes("Count the gulls"),
      "the assistant reads its agent",
    )
    // Full can collect by message id, including a message sent through the local listener.
    const sent = await call("send_agent", { agent: address, message: "And the terns?" })
    assert.ok(!sent.isError, sent.content[0]!.text)
    const mine = JSON.parse(sent.content[0]!.text) as { message_id: string }
    assert.ok(!(await call("get_replies", { message_id: mine.message_id })).isError)
    const persons = await s.tool<{ message_id: string }>("send_agent", {
      agent: address,
      message: "Mine",
    })
    assert.ok(!(await call("get_replies", { message_id: persons.message_id })).isError)
    // A permission that its agent waits for is this one's to give.
    await call("send_agent", {
      agent: address,
      message: "PERMIT: rm -rf gulls",
      expect_reply: false,
    })
    const waiting = await s.until(async () => {
      const { terminals: now } = await s.api<{ terminals: Terminal[] }>("fleet")
      const one = now.find((terminal) => terminal.address === address)
      return one?.status?.kind === "permission" ? one.status : undefined
    }, "the permission prompt")
    const allowed_ = await call("answer_permission", {
      agent: address,
      allow: true,
      expect: waiting.msg,
    })
    assert.ok(!allowed_.isError, allowed_.content[0]!.text)
    await s.until(
      async () =>
        (await call("read_agent", { agent: address })).content[0]!.text.includes(
          "Allowed rm -rf gulls",
        ),
      "the agent went on",
    )
    // Long waits leave room for the next question on the same grant.
    await call("send_agent", { agent: address, message: "PONDER: 4", expect_reply: false })
    await s.until(
      async () =>
        (await s.api<{ terminals: Terminal[] }>("fleet")).terminals.some(
          (one) => one.address === address && one.status?.state === "working",
        ),
      "the agent to be at work",
    )
    const waits = Array.from({ length: 6 }, () =>
      call("wait_agent", { agent: address, seconds: 15 }),
    )
    const first = await Promise.race([
      call("list_agents", {}),
      ...waits.map(async (wait) => {
        await wait
        return null
      }),
    ])
    assert.ok(
      first?.content[0]?.text.includes(address),
      "list_agents must answer while all six waits are open",
    )
    for (const result of await Promise.all(waits))
      assert.ok(!result.isError && result.content[0]?.text.includes(address))
    const started = await call("start_terminal", {})
    assert.ok(!started.isError, started.content[0]!.text)
    const shellAt = JSON.parse(started.content[0]!.text) as { address: string }
    await s.until(
      async () =>
        (await call("list_terminals", {})).content[0]!.text.includes(`"${shellAt.address}"`),
      "the assistant sees the shell",
    )
    assert.ok(!(await call("read_terminal", { address: shellAt.address })).isError)
    const name = "RELAY_TEST"
    await s.tool("set_secret", { name, value: "gulls" })
    const readOnly = (await reader.request("GET", "/tools")).json<{
      level: string
      tools: Array<{ name: string }>
    }>()
    assert.equal(readOnly.level, "read")
    assert.ok(readOnly.tools.some((tool) => tool.name === "list_agents"))
    assert.ok(!readOnly.tools.some((tool) => tool.name === "read_secret"))
    const denied = await reader.request("POST", "/call", {
      name: "read_secret",
      arguments: { name, reveal: true },
      level: "full",
    })
    assert.equal(denied.json<{ isError: boolean }>().isError, true)
    reader.close()
    const revealed = await call("read_secret", { name, reveal: true })
    assert.equal(JSON.parse(revealed.content[0]!.text).value, "gulls")
    const path = join(s.home, "harbor.txt")
    const text = "low tide\n".repeat(70_000)
    const written = await call("write_file", { path, text, base: "" })
    assert.ok(!written.isError, written.content[0]!.text)
    const file = await call("read_file", { path })
    assert.equal(JSON.parse(file.content[0]!.text).text, text)
    const shown = await throne(s, ["throne", "devices"])
    const [, id] = /^(\S+) {2}Claude {2}assistant \(full\)/m.exec(shown.out) ?? []
    assert.ok(id, shown.out)
    assert.equal((await throne(s, ["throne", "devices", "remove", id])).code, 0)
    await assistant.closed
    await page.goto(`${site}/open/connect?request=refused`)
    await press(page, "Allow with your passkey")
    await shows(page, "The site could not connect this assistant. Try connecting again.")
    assert.equal(allowed.length, 2)
    await s.until(async () => {
      const probe = await connectAssistant(site, allowed[1]!).catch(() => undefined)
      probe?.close()
      return !probe
    }, "site refusal discards the pending key")
    assert.doesNotMatch((await throne(s, ["throne", "devices"])).out, /Claude {2}assistant/)

    // Back where it was, without a tap; and so when loaded anew.
    await page.goto(`${site}/open/#/settings/server`)
    await isOpen(page)
    // Loaded anew, it is where it was, without a tap; and so is another tab.
    await page.reload()
    await isOpen(page)
    assert.equal(await page.evaluate(() => location.hash), "#/settings/server")
    assert.equal(own.taps(), 4)

    // Longer times take a tap, and the machine keeps them.
    await page.select('select[aria-label="Lock when untouched for"]', String(24 * 60 * 60_000))
    await s.until(
      async () => /locks after 1 day untouched/.test((await throne(s, ["throne", "devices"])).out),
      "the machine's own times",
    )
    assert.equal(own.taps(), 5)

    // Locked: whoever has the browser, and not the passkey, opens nothing.
    await press(page, "Lock now")
    await shows(page, "Locked")
    await own.chrome.send("WebAuthn.clearCredentials", { authenticatorId: own.authenticatorId })
    await page.reload()
    await shows(page, "The machine checks your passkey itself")
    await Bun.sleep(2000)
    assert.equal(await page.$("#app .app"), null, "nothing of the machine's is drawn")

    // At the shell: which are browsers, and apps only.
    const listed = await throne(s, ["throne", "devices"])
    assert.equal(listed.out.match(/ {2}browser {2}since/g)?.length, 3, listed.out)
    assert.equal((await throne(s, ["throne", "devices", "apps-only", "on"])).code, 0)
    await shows(phone, "takes the throne app only")
    await phone.reload()
    await shows(phone, "takes the throne app only")
    assert.equal((await throne(s, ["throne", "devices", "apps-only", "off"])).code, 0)
    await Bun.sleep(700)
    await phone.reload()
    await isOpen(phone)

    // The site lets the machine in no more, and says why: in place of our guess, with its way out, and
    // for as long as it says so. A page that has the machine open keeps what it shows.
    closed.why = {
      title: "The harbor is closed",
      text: "It opens again on Monday.",
      path: "/blank?hours",
      label: "See the hours",
    }
    relay.down = true
    relay.cut()
    await shows(phone, "The harbor is closed")
    assert.equal(await phone.evaluate(() => document.getElementById("gate")!.dataset.as), "bar")
    await phone.reload()
    await shows(phone, "It opens again on Monday.")
    await Bun.sleep(4000)
    const said = await phone.evaluate(() => document.getElementById("gate")!.innerText)
    assert.ok(!/online yet|Trying again/.test(said), said)
    await press(phone, "Your machines")
    await shows(phone, "It opens again on Monday.")
    await press(phone, "See the hours")
    await phone.waitForFunction(() => location.pathname === "/blank")
    // Put right, that goes by itself, and the machine is there to open.
    await phone.goto(`${site}/open/`)
    await shows(phone, "The harbor is closed")
    delete closed.why
    relay.down = false
    await phone.waitForFunction(
      () => {
        const text = document.getElementById("gate")!.innerText
        return text.includes("Online") && !/harbor|Monday|See the hours/.test(text)
      },
      { timeout: 45_000 },
    )

    // The relay carried all of it and can read none.
    const carried = Buffer.concat(relay.passed.map((one) => one.payload))
    for (const known_ of ["Survey the harbor", "Tide map", code, code.replaceAll("-", "")])
      assert.equal(carried.includes(known_), false, known_)
    assert.deepEqual(mistakes, [])
  } finally {
    relay.stop()
  }
}

export async function sharedMachine(s: System) {
  await installCli(s.home, "agent")
  await installThrone(s.home)
  let guestBrowser: Browser | undefined
  let guestKey: Awaited<ReturnType<typeof register>> | undefined
  const snapshots: Array<{ guests: Array<{ email: string; until: number | null }> }> = []
  const { relay, page, site, own, go, allowed } = await openInBrowser(s, async (request, url) => {
    if (url.pathname === "/api/link/machine/guests") {
      snapshots.push((await request.json()) as (typeof snapshots)[number])
      return Response.json({ ok: true })
    }
    if (!request.headers.get("cookie")?.includes("guest=yes")) return
    if (url.pathname === "/api/me")
      return Response.json({ user: { id: "guest", email: "ann@example.test" } })
    if (url.pathname === "/api/link/passkeys") return Response.json([guestKey])
  })
  try {
    const enabled = await throne(s, ["script", "-qec", "throne people on", "/dev/null"])
    assert.equal(enabled.code, 0, enabled.out + enabled.err)
    await page.reload()
    await isOpen(page)
    await go("#/settings/server")
    await press(page, "People")
    await page.waitForSelector("#gate input[type=email]")
    await page.type("#gate input[type=email]", "ann@example.test")
    const before = own.taps()
    await press(page, "Invite with passkey")
    await shows(page, "Send this link yourself")
    assert.equal(own.taps(), before + 1)
    const url = await page.$eval(
      "#gate input[readonly]",
      (node) => (node as HTMLInputElement).value,
    )
    await s.until(
      async () => snapshots.at(-1)?.guests[0]?.email === "ann@example.test",
      "invitation sent without the fragment",
    )
    assert.ok(!JSON.stringify(snapshots).includes("#join"))
    guestBrowser = await puppeteer.launch({
      executablePath: s.browser.process()!.spawnfile,
      headless: "shell",
      userDataDir: join(s.home, "guest-chrome"),
      args: [
        "--no-sandbox",
        "--disable-gpu",
        "--force-prefers-reduced-motion",
        "--disable-background-networking",
        "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost",
      ],
    })
    const guest = await guestBrowser.newPage()
    await guest.goto(`${site}/blank`)
    await guest.evaluate(() => {
      document.cookie = "guest=yes; path=/"
    })
    const ann = await authenticator(guest)
    guestKey = await register(guest, "ann")
    await guest.goto(url)
    await shows(guest, "Signed in as ann@example.test")
    await press(guest, "Join with your passkey")
    await shows(guest, "Compare these six words")
    assert.equal(ann.taps(), 1)
    await press(page, "Refresh")
    await shows(page, "All six match")
    const six = await words(guest)
    assert.equal(six.length, 6)
    assert.deepEqual(await words(page), six)
    await press(page, "All six match. Let in")
    await shows(page, "1 browser,")
    assert.equal(own.taps(), before + 2)
    await press(guest, "Open shared machine")
    await isOpen(guest)
    await guest.evaluate(() => {
      location.hash = "#/settings/server"
    })
    await shows(guest, "This browser")
    assert.equal(await guest.$(button("People")), null)
    await guest.goto(`${site}/open/connect?request=guest`)
    await shows(guest, "Only the owner can connect an assistant to this machine.")
    assert.equal(allowed.length, 0)
    await guest.goto(`${site}/open/#/settings/server`)
    await isOpen(guest)
    // A shell on a shared machine could be anybody's, including a guest's.
    assert.equal((await s.api<{ owner: boolean }>("throne-updates")).owner, false)
    const denied = await fetch(`${s.base}/api/throne-updates`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "save", enabled: true }),
    })
    assert.equal(denied.status, 403)
    const check = await throne(s, ["throne", "update", "--check"])
    assert.equal(check.code, 1)
    assert.match(check.err, /machine's owner/)
    // Writes travel over each browser's own channel. Each reads what the other wrote.
    for (const [writer, reader, title] of [
      [guest, page, "Guest notes"],
      [page, guest, "Owner notes"],
    ] as const) {
      const status = await writer.evaluate(
        async (title) =>
          (
            await fetch("/api/docs", {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ title }),
            })
          ).status,
        title,
      )
      assert.equal(status, 201)
      assert.ok(
        await reader.evaluate(
          async (title) => (await (await fetch("/api/docs")).text()).includes(title),
          title,
        ),
      )
    }
    assert.equal(
      await guest.evaluate(
        async () =>
          (await fetch("/api/server-settings/access", { method: "PUT", body: "{}" })).status,
      ),
      403,
    )
    assert.deepEqual(
      await guest.evaluate(async () => {
        const path = "/api/throne-updates"
        const { owner } = await (await fetch(path)).json()
        const response = await fetch(path, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ action: "save", enabled: true, owner: true }),
        })
        return { owner, status: response.status }
      }),
      { owner: false, status: 403 },
    )
    await press(page, "Done")
    await page.click('[data-setting="server/admins"] .setting-head')
    const admins = await page.waitForFunction(
      () =>
        Array.from(document.querySelectorAll("label")).find((el) => el.textContent === "Admins")
          ?.htmlFor,
    )
    await page.type(`input[id="${await admins.jsonValue()}"]`, "owner@example.test")
    await page.focus('xpath///button[normalize-space(.)="Save" and not(@disabled)]')
    await page.keyboard.press("Enter")
    await page.waitForFunction(() =>
      document.querySelector('[data-setting="server/admins"]')?.textContent?.includes("1 person"),
    )
    assert.equal(own.taps(), before + 3)
    await press(page, "People")
    const terminal = await throne(
      s,
      [
        "script",
        "-qec",
        "printf 'test-access\\ny\\n' | script -qec 'throne people access THRONE_ACCESS_TEAM' /dev/null",
        "/dev/null",
      ],
      { THRONE_DATABASE_URL: s.database },
    )
    assert.equal(terminal.code, 0, terminal.err)
    assert.match(terminal.out, /Saved/)
    await press(page, "Remove")
    await shows(guest, "no longer lets this browser in", 5000)
    assert.equal(own.taps(), before + 4)
    assert.equal(await page.evaluate(async () => (await fetch("/api/docs")).status), 200)
    await guest.reload()
    await shows(guest, "no longer lets this browser in")
    await s.until(async () => snapshots.at(-1)?.guests.length === 0, "guest removed from site")
  } finally {
    await guestBrowser?.close()
    relay.stop()
  }
}
