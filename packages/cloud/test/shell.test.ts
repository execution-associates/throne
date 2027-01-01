// The shell in the person's browser, in a real Chrome over a cloud machine: an agent and its person
// are at the same terminals, by throne's own tools and its own terminal face.
import { afterAll, afterEach, beforeAll, beforeEach, expect, onTestFinished, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { join } from "node:path"
import puppeteer, { type Browser, type Page } from "puppeteer-core"
import { shellFiles } from "../scripts/shell.ts"
import { said, stands, start, tool, until, uses } from "./agent.ts"
import { as, base, useMachines } from "./running.ts"
import { meter, requests, script, type Step, textOf, vars } from "./outside.ts"

const whose = "account-ann-1"
let built = ""
let profile = ""
let browser: Browser

/** How often a page has offered its shell. */
let joined = 0
/** The browser whose word of where its person is gets lost, by its label, and whether one was. */
let hushed: string | undefined
let hushedOnce = false
/** How often one told throne of its terminals. */
let fleets = 0
/** The pages' sockets with a shell, by what each asked for. */
const offered = new Map<string, () => void>()
/** What the last page with a shell called itself, and its machine. */
const lastPage = () => new URL([...offered.keys()].at(-1)!).search.slice(1)
interface Peer {
  readonly to: string
  readonly who: Record<string, string>
  peer?: WebSocket
  early: Array<string | Buffer>
}
/** Who the site takes a browser for: by a cookie, as its sign-in's. */
const signedIn = (request: Request) => ({
  "x-test-account": /(?:^|; )as=([\w-]+)/.exec(request.headers.get("cookie") ?? "")?.[1] ?? whose,
  "x-test-person": "1",
})
/** How long a page's shell takes to be let in. */
let late = 0
/** While set, no shell is let in until a terminal was asked for, and a second after that. */
let kept: ReturnType<typeof Promise.withResolvers<void>> | undefined
/** Until when a page that was loaded anew can't know which browser it is. */
let newcomer: ReturnType<typeof Promise.withResolvers<void>> | undefined
/** How many shells had been let in as that terminal was asked for. */
let askedFirst = -1
/** A reload can drop the page before it answers, with or without the guard hearing of the close. */
let probing: { phone: string; pause: (peer: WebSocket) => void } | undefined
/** Whether the site has the machine locked: it lets nobody in, and says why. */
let locked = false
/** What a page at /open asked without a name for the machine. */
const unnamed: string[] = []
/** What the site calls an account's machine. */
const idOf = (account: string) => `c_${account.replaceAll("-", "")}`
/** The site: its page, the shell's files, and the rest by the account's own door. */
const site = Bun.serve<Peer>({
  hostname: "127.0.0.1",
  port: 0,
  idleTimeout: 0,
  async fetch(request, server) {
    const url = new URL(request.url)
    const { search } = url
    const who = signedIn(request)
    // The browser names its cloud machine even with another machine in front.
    const theirs = idOf(who["x-test-account"])
    const slug = `${theirs.slice(2)}-abc123`
    const traffic = /^\/[a-z0-9]+-abc123\/(api|ws)\//.test(url.pathname)
    if (traffic || url.pathname.startsWith("/api/cloud/")) {
      const names = request.headers.get("throne-machine") ?? url.searchParams.get("throne-machine")
      if (names === null) unnamed.push(url.pathname)
      if (names !== theirs || (traffic && !url.pathname.startsWith(`/${slug}/`)))
        return traffic
          ? Response.json({}, { status: 409, headers: { "throne-site": "another_machine" } })
          : new Response(null, { status: 404 })
    }
    const pathname = traffic ? url.pathname.slice(slug.length + 1) : url.pathname
    if (pathname === `/${slug}/`) return new Response(Bun.file(join(built, "open/index.html")))
    if (pathname === "/api/link/addresses")
      return Response.json({ addresses: [{ machineId: theirs, slug, cloud: true }] })
    if (pathname === "/api/me")
      return Response.json({
        user: { id: who["x-test-account"], email: `${who["x-test-account"]}@example.org` },
      })
    if (locked && traffic)
      return Response.json({}, { status: 423, headers: { "throne-site": "locked" } })
    if (pathname === "/api/cloud")
      return Response.json({
        machine: {
          id: theirs,
          slug,
          name: "Cloud",
          open: !locked,
          times: { idle: 1e9, longest: 1e10 },
        },
      })
    if (pathname === "/api/cloud/touch") return Response.json({ open: true })
    if (pathname.startsWith("/api/link/")) return Response.json({ machines: [] }, { status: 404 })
    if (process.env.SAY && pathname === "/ws/term") console.log("term", search)
    if (pathname === "/ws/shell") await (kept?.promise ?? Bun.sleep(late))
    if (pathname === "/api/shell") await newcomer?.promise
    if (kept && pathname === "/api/terminals" && request.method === "POST") {
      askedFirst = joined
      setTimeout(kept.resolve, 1000)
    }
    if (pathname.startsWith("/ws/"))
      return server.upgrade(request, {
        data: { to: `${base.replace("http", "ws")}${pathname}${search}`, who, early: [] },
      })
        ? undefined
        : new Response(null)
    // A browser has six connections to a host like this one, for all its tabs. These two streams have
    // nothing to say here, and this answer has them not asked for again.
    if (/^\/api\/(themes\/stream|files\/opened)$/.test(pathname))
      return new Response(null, { status: 204 })
    if (pathname.startsWith("/api/")) {
      const headers = new Headers({ ...Object.fromEntries(request.headers), ...who })
      headers.delete("host")
      headers.delete("cookie")
      const { method, body, signal } = request
      const got = await fetch(`${base}${pathname}${search}`, {
        method,
        headers,
        body,
        signal,
      }).catch(() => new Response(null, { status: 502 }))
      return new Response(got.body, {
        status: got.status,
        headers: [...got.headers].filter(
          ([name]) => !/^(transfer-encoding|content-(length|encoding))$/.test(name),
        ),
      })
    }
    const file = Bun.file(join(built, pathname === "/open/" ? "open/index.html" : pathname))
    if (pathname === "/" || !(await file.exists()))
      return new Response(Bun.file(join(built, "index.html")))
    // Linux runs in this one, and has the page's policy and npm's registry.
    if (/\/assets\/worker-/.test(pathname))
      return new Response(file, {
        headers: {
          "content-security-policy":
            "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self' https://registry.npmjs.org",
        },
      })
    // The whole, also to whoever asks for a part of it, as Cloudflare's static assets answer.
    return new Response(file)
  },
  websocket: {
    open(socket) {
      const peer = new WebSocket(socket.data.to, { headers: socket.data.who } as never)
      peer.binaryType = "arraybuffer"
      peer.addEventListener("open", () => {
        if (socket.data.to.includes("/ws/shell")) {
          joined++
          offered.delete(socket.data.to)
          offered.set(socket.data.to, () => socket.close())
        }
        for (const one of socket.data.early.splice(0)) peer.send(one as string)
      })
      peer.addEventListener("message", ({ data }) => {
        if (
          probing &&
          socket.data.to.endsWith(`/ws/shell?${probing.phone}`) &&
          JSON.parse(String(data)).method === "shell.ready"
        ) {
          const { pause } = probing
          probing = undefined
          return pause(peer)
        }
        socket.send(data as string)
      })
      peer.addEventListener("close", ({ code }) => socket.close(code >= 4000 ? code : 1000))
      socket.data.peer = peer
    },
    message({ data }, message) {
      if (String(message).startsWith('{"fleet"')) fleets++
      if (
        hushed &&
        String(message).startsWith('{"here"') &&
        new URL(data.to).searchParams.get("label") === hushed
      ) {
        hushedOnce = true
        return
      }
      if (data.peer?.readyState === WebSocket.OPEN) data.peer.send(message as string)
      else data.early.push(message)
    },
    close: (socket) => {
      const peer = socket.data.peer
      if (peer && !others.includes(peer)) peer.close()
    },
  },
})
/** Stands for npm's registry: Chrome is told that it is here. */
const asked: Array<{ path: string; headers: Headers }> = []
let registry: Bun.Server<undefined>
/** How much the last one there was sent. */
let sent = 0
/** What is behind every public address that the shell reaches. */
const heard: string[] = []
/** Sends what the line takes, and ends it after the last. */
const more = (socket: Bun.Socket<{ said: string; left: Buffer }>) => {
  socket.data.left = socket.data.left.subarray(socket.write(socket.data.left))
  if (socket.data.said !== "" && socket.data.left.length === 0) socket.end()
}
const tcp = Bun.listen<{ said: string; left: Buffer }>({
  hostname: "127.0.0.1",
  port: 0,
  socket: {
    open: (socket) => void (socket.data = { said: "", left: Buffer.alloc(0) }),
    data: (socket, bytes) => {
      sent += bytes.length
      socket.data.said += bytes.toString()
      if (!socket.data.said.includes("\r\n\r\n")) return
      heard.push(socket.data.said)
      const body =
        "x".repeat(Number(/\/big-(\d+)/.exec(socket.data.said)?.[1] ?? 0)) || "high tide at noon\n"
      socket.data.left = Buffer.from(
        `HTTP/1.1 200 OK\r\ncontent-length: ${body.length}\r\nconnection: close\r\n\r\n${body}`,
      )
      more(socket)
    },
    drain: more,
  },
})

useMachines({
  ...vars,
  SITE: `http://127.0.0.1:${site.port}`,
  PAGES: "http://pages.example.org",
  SHELL: "/shell/1/",
  SHELL_NET: "on",
  LIMITS: JSON.stringify({
    shell_lines: 6,
    shell_lines_minute: 1000,
    shell_mb: 60,
    shell_ssh_minute: 3,
  }),
  TCP: String(tcp.port),
})
beforeAll(async () => {
  built = mkdtempSync(join(tmpdir(), "throne-shell-page-"))
  profile = mkdtempSync(join(tmpdir(), "throne-shell-chrome-"))
  const vite = Bun.spawn(["bunx", "vite", "build", "--bypass-lock", "--outDir", built], {
    cwd: join(import.meta.dir, "../../ui"),
    stdout: "ignore",
    stderr: "pipe",
  })
  if ((await vite.exited) !== 0) throw new Error(await new Response(vite.stderr).text())
  const open = Bun.spawn(
    [
      "bunx",
      "vite",
      "build",
      "--bypass-lock",
      "-c",
      "vite.linked.ts",
      "--outDir",
      join(built, "open"),
    ],
    {
      cwd: join(import.meta.dir, "../../ui"),
      env: { ...process.env, THRONE_LINKED: "open" },
      stdout: "ignore",
      stderr: "pipe",
    },
  )
  if ((await open.exited) !== 0) throw new Error(await new Response(open.stderr).text())
  await shellFiles(join(built, "shell"))
  const [executablePath] = new Bun.Glob("chrome-headless-shell/*/*/chrome-headless-shell").scanSync(
    { cwd: join(homedir(), "browsers"), absolute: true },
  )
  if (!executablePath) throw new Error("Missing sandbox Chrome; run bun run setup")
  await Bun.$`openssl req -x509 -newkey rsa:2048 -nodes -days 2 -subj /CN=registry.npmjs.org -keyout ${join(built, "key.pem")} -out ${join(built, "cert.pem")}`.quiet()
  registry = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    tls: { key: Bun.file(join(built, "key.pem")), cert: Bun.file(join(built, "cert.pem")) },
    fetch(request) {
      asked.push({ path: new URL(request.url).pathname, headers: new Headers(request.headers) })
      return Response.json(
        { dist: { tarball: "https://registry.npmjs.org/tide/-/tide-1.0.0.tgz" } },
        { headers: { "access-control-allow-origin": "*" } },
      )
    },
  })
  browser = await puppeteer.launch({
    executablePath,
    userDataDir: profile,
    args: [
      "--no-sandbox",
      "--ignore-certificate-errors",
      `--host-resolver-rules=MAP registry.npmjs.org:443 127.0.0.1:${registry.port}`,
    ],
    defaultViewport: { width: 1300, height: 850 },
  })
}, 240_000)
afterAll(async () => {
  await browser?.close()
  void site.stop(true)
  void registry?.stop(true)
  tcp.stop(true)
  for (const one of [built, profile]) rmSync(one, { recursive: true, force: true })
})

const ann = as(whose, true)
const wrong: string[] = []
/** What the shell wrote to the console, for a failure to show. */
const lines: string[] = []
const opened = async (path = "/agents"): Promise<Page> => {
  const page = await browser.newPage()
  page.on("pageerror", (error) => wrong.push(String(error)))
  page.on("console", (one) => {
    const text = one.text().slice(0, 300)
    if (text.startsWith("shell:") || one.type() === "error")
      lines.push(`${new Date().toISOString().slice(14, 23)} ${text}`)
    if (process.env.SAY) console.log("page:", text)
  })
  await page.evaluateOnNewDocument(() => {
    const keys: string[] = ((window as unknown as { keys: string[] }).keys = [])
    addEventListener(
      "keydown",
      (event) => {
        const { key, target } = event as KeyboardEvent
        const all = document.querySelectorAll(".xterm")
        const host = document.querySelector(".xterm-host")
        const { tagName, className } = target as HTMLElement
        keys.push(
          `${Math.round(performance.now())} ${key} to ${tagName}.${className}, ${all.length} terminals, ${host?.classList.contains("opacity-50") ? "dimmed" : "bright"}`,
        )
      },
      true,
    )
  })
  await page.goto(`http://127.0.0.1:${site.port}${path}`)
  return page
}
/** How long throne gives a Linux to start (src/shell/shell.ts): seven seconds, or many on a busy machine. */
const startMs = 90_000
/** Presses the button that goes by this name, once it is there. */
const press = (page: Page, label: string) =>
  until(() =>
    page.evaluate((label) => {
      const one = [...document.querySelectorAll("button")].find(
        (b) => (b.innerText.trim() === label || b.ariaLabel === label) && !b.disabled,
      )
      one?.click()
      return one !== undefined
    }, label),
  )
/** Clicks into the message's field. It moves as its controls come, and a click can land where it was. */
const into = (page: Page) =>
  until(async () => {
    await page.click("textarea[data-chat-draft]")
    return page.evaluate(() => document.activeElement?.matches("textarea[data-chat-draft]"))
  })
/** What a page's keys came to: where each went, and how its terminal stood. */
const keysOf = (page: Page) =>
  page
    .evaluate(() => (window as unknown as { keys?: string[] }).keys?.join("\n") ?? "")
    .catch(String)
/** What the terminal on screen shows. */
const screen = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll(".xterm-rows > div")].map((one) => one.textContent).join("\n"),
  )
const shows = (page: Page, what: RegExp, ms = startMs) =>
  until(async () => {
    const now = await screen(page)
    return what.test(now) && now
  }, ms).catch(async () => {
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/stuck.png` })
    throw new Error(
      `the screen never showed ${what}:\n${await screen(page)}\n${await page.evaluate(() => document.body.innerText)}\n${[...wrong, ...lines.slice(-30)].join("\n")}`,
    )
  })
const terminals = async (who = ann) =>
  (await who.ask("GET", "/api/fleet")).body.terminals.filter((one: any) =>
    one.address.startsWith("browser-"),
  )
const type = async (page: Page, line: string) => {
  // One that is drawn anew just then takes no click.
  await until(async () => page.click(".xterm-screen").then(() => true))
  await page.keyboard.type(line)
  await page.keyboard.press("Enter")
}
/** Types as a person does, who sees that the terminal takes keys, and that what they typed is there. */
const typeSeen = async (page: Page, line: string) => {
  await until(async () => {
    await page.click(".xterm-screen")
    return page.evaluate(
      () =>
        !document.querySelector(".xterm-host")!.classList.contains("opacity-50") &&
        document.activeElement?.matches(".xterm-helper-textarea"),
    )
  })
  await page.keyboard.type(line)
  await until(async () => (await screen(page)).includes(line), 30_000).catch(async () => {
    const core = await ann.tool("read_terminal", { address, lines: 50 })
    throw new Error(
      `LETTERS WERE LOST: the terminal looked ready and took "${line}", which never showed. That is a fault, and no release goes out with it.
on screen:\n${(await screen(page)).trim()}\nherdr-core has:\n${core.text}\nkeys:\n${await keysOf(page)}\nthe shell said:\n${lines.join("\n")}\nerrors: ${wrong.join("\n")}`,
    )
  })
  await page.keyboard.press("Enter")
}

/** Whether no terminal is on screen yet. */
const screenless = (page: Page) => page.evaluate(() => document.querySelector(".xterm") === null)

/** What the model does, step by step, with the terminal that it has by then. */
const does = (word: string, steps: ReadonlyArray<Step | ((terminal: string) => Step)>) =>
  script(word, (asked) => {
    const { messages } = asked.body
    const told = messages.findLastIndex((one) => JSON.stringify(one.content).includes(word))
    const n = messages.slice(told).filter((one) => one.role === "assistant").length
    const step = steps[n]!
    return typeof step === "function"
      ? step([...textOf(asked).matchAll(/browser-[\w-]+\/t\w+/g)].at(-1)?.[0] ?? "none")
      : step
  })

test("with no page open the tools say where the shell is", async () => {
  const { offers } = (await ann.ask("GET", "/api/offers")).body
  for (const one of [
    "POST terminals",
    "POST terminals/:address/keys",
    "GET shell",
    "GET shell/net",
  ])
    expect(offers).toContain(one)
  const { isError, text } = await ann.tool("start_terminal", {})
  expect(isError).toBe(true)
  expect(text).toBe(
    "The shell runs in the person's own browser, and needs Throne open there. No page has it open now.",
  )
})

const withoutShell = async (old: Page) => {
  // What unkernel's Linux needs, and an older browser hasn't.
  await old.evaluateOnNewDocument(() => {
    delete (WebAssembly as { Suspending?: unknown }).Suspending
    delete (WebAssembly as { promising?: unknown }).promising
    const script = (text: string) =>
      URL.createObjectURL(new Blob([text], { type: "text/javascript" }))
    const Real = Worker
    globalThis.Worker = class extends Real {
      constructor(at: string | URL, options?: WorkerOptions) {
        const without = script("delete WebAssembly.Suspending; delete WebAssembly.promising")
        const url = new URL(at, location.href).href
        super(script(`import ${JSON.stringify(without)}; import ${JSON.stringify(url)}`), options)
      }
    }
  })
}

for (const closed of [true, false])
  test(`a phone reloaded during the shell probe shows the terminal its agent opens, old socket ${closed ? "closed" : "silent"}`, async () => {
    const context = await browser.createBrowserContext()
    const page = await context.newPage()
    const fallback = await browser.createBrowserContext()
    const account = closed ? "account-probe-1" : "account-probe-2"
    const who = as(account, true)
    const url = `http://127.0.0.1:${site.port}/open/`
    try {
      const cookie = { name: "as", value: account, url, path: "/" }
      if (!closed) {
        // The other browser answers, but it cannot run the shell. The replacement can.
        const old = await fallback.newPage()
        await withoutShell(old)
        await old.setCookie(cookie)
        const before = joined
        await old.goto(url)
        await until(async () => joined > before)
      }
      await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true })
      await page.setCookie(cookie)
      const before = joined
      await page.goto(url)
      await until(async () => joined > before)
      const probe = Promise.withResolvers<WebSocket>()
      const phone = lastPage()
      probing = { phone, pause: probe.resolve }
      does("Count buoys", [
        uses("start_terminal", {}),
        (at) => uses("send_terminal", { address: at, text: "echo $((40+2)) buoys" }),
        "It is done.",
      ])
      const agent = await start(who, "Count buoys")
      const old = await probe.promise
      if (!closed) {
        // Keep the upstream half of the socket open as the phone leaves.
        others.push(old)
      }
      await page.reload()
      await stands(who, agent, "done", startMs)
      await page.evaluate((agent) => (location.hash = `/agent/${agent}`), agent)
      expect(await said(who, agent)).toContain("42 buoys")
      await press(page, "sh")
      await shows(page, /^42 buoys$/m)
    } finally {
      probing = undefined
      await fallback.close()
      await context.close()
    }
  }, 120_000)

let address = ""
/** The agent that it was opened by, and the tab of the browser that has the shell. */
let parent = ""
let desk: Page
/** The last ones are of other people's shells and other pages, and hers is closed for them. */
let hers = true
/**
 * However the one before it ended, each begins with Ann signed in, and with her first terminal alone on
 * a page that answers; the last ones with no page at all.
 */
beforeEach(async () => {
  if (!address || !desk) return
  await browser.setCookie({ name: "as", value: whose, domain: "127.0.0.1", path: "/" })
  // What a page before it left open would hold the disk.
  const others = async (kept?: Page) => {
    for (const one of await browser.pages())
      if (one !== kept && one.url() !== "about:blank") await one.close().catch(() => undefined)
  }
  if (!hers) {
    await others()
    return until(async () => (await terminals()).length === 0)
  }
  const answers = desk.isClosed()
    ? false
    : await Promise.race([
        desk.evaluate(() => true).catch(() => false),
        Bun.sleep(5000).then(() => false),
      ])
  if (!answers) {
    await others()
    desk = await opened(`/agent/${parent}`)
    await shows(desk, /⇒/)
  } else await others(desk)
  for (const one of await terminals())
    if (one.address !== address)
      await ann.tool("close_terminal", { address: one.address }).catch(() => undefined)
}, 120_000)
test("Run that in a shell so I can see it: a terminal opens beside the agent, and it types there", async () => {
  script("Which machine", ["uname -a would say."])
  const before = joined
  const page = await opened()
  await until(async () => joined > before)
  const agent = await start(ann, "Which machine is this?")
  await stands(ann, agent, "done")
  await page.goto(`http://127.0.0.1:${site.port}/agent/${agent}`)
  expect(await screenless(page)).toBe(true)
  const asked = requests.length
  does("Run that in a shell so I can see it", [
    uses("start_terminal", {}),
    // Its answer is the screen as the command has ended: nothing else is asked.
    (at) => uses("send_terminal", { address: at, text: "echo $((40+2)) > n; cat n; uname -m" }),
    "It is an arm64 machine.",
  ])
  // As the person says it, on the page that they have open.
  const words = "textarea[data-chat-draft]"
  await page.waitForSelector(words, { visible: true })
  await into(page)
  await page.keyboard.type("Run that in a shell so I can see it")
  await page.keyboard.press("Enter")
  // Nothing is pressed: the tab is there and in front, and the command is typed in it.
  await shows(page, /echo \$\(\(40\+2\)\) > n[^]*^42$[^]*aarch64/m)
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/desk.png` })
  await stands(ann, agent, "done")
  expect(await said(ann, agent)).toContain("aarch64")
  const [terminal, ...more] = await terminals()
  expect(more).toEqual([])
  address = terminal.address
  expect(terminal.labels).toMatchObject({ "throne.kind": "terminal", "throne.parent": agent })
  expect((await ann.ask("GET", "/api/jobs")).body.jobs).toEqual([])
  // It is told so: how, and what not to do instead. A command is typed, never handed over unseen.
  const { system, tools } = requests[asked]!.body
  expect(system[0]!.text).toContain("open a terminal with start_terminal")
  expect(system[0]!.text).toContain("Never make a job for that")
  const { input_schema } = tools.find((one) => one.name === "start_terminal")!
  expect(Object.keys((input_schema as { properties: object }).properties)).toEqual(["cwd", "title"])

  // What the person types is there for the agent, and is nobody's word but the screen's.
  await type(page, "echo typed by hand")
  await shows(page, /^typed by hand$/m)
  expect((await tool(ann, "read_terminal", { address })).text).toMatch(/^typed by hand$/m)
  desk = page
  parent = agent
}, 240_000)

test("on a phone a terminal behind the conversation has room for lines, and its own once it is shown", async () => {
  const agent = await start(ann, "Which machine is this, by phone?")
  await stands(ann, agent, "done")
  await desk.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true })
  await desk.goto(`http://127.0.0.1:${site.port}/agent/${agent}`)
  await desk.waitForSelector("textarea[data-chat-draft]", { visible: true })
  does("Show me by phone", [uses("start_terminal", {}), "It is open."])
  await ann.ask("POST", `/api/terminals/${agent}/send`, { text: "Show me by phone" })
  const its = async () =>
    (await terminals()).find((one: any) => one.labels["throne.parent"] === agent)
  const { address: at } = await until(its)
  await stands(ann, agent, "done")
  await Bun.sleep(3000)
  const size = async () => [(await its()).cols, (await its()).rows]
  expect(await size()).toEqual([80, 24])
  const pick = (label: string) =>
    until(() =>
      desk.evaluate((label) => {
        const one = [...document.querySelectorAll("button")].find(
          (b) => b.innerText.trim() === label,
        )
        one?.click()
        return one !== undefined
      }, label),
    )
  await pick("sh")
  await until(async () => (await size())[0] !== 80)
  const [cols, rows] = await size()
  expect(cols).toBeGreaterThan(30)
  expect(cols).toBeLessThan(70)
  expect(rows).toBeGreaterThan(24)
  // Behind the conversation again, it stays as it was seen.
  await pick("Agent")
  await Bun.sleep(1500)
  expect(await size()).toEqual([cols, rows])
  await ann.tool("close_terminal", { address: at })
  await desk.setViewport({ width: 1300, height: 850 })
  await desk.goto(`http://127.0.0.1:${site.port}/agent/${parent}`)
  await shows(desk, /⇒/)
}, 240_000)

test("what a command comes to is one answer, also of a slow one, and programs are there to install", async () => {
  does("count slowly", [
    () =>
      uses("send_terminal", { address, text: "clear; for i in 1 2 3; do echo n$i; sleep 1; done" }),
    () => uses("send_terminal", { address, text: "clear; sleep 30", seconds: 1 }),
    () => uses("send_terminal_keys", { address, keys: ["ctrl+c"] }),
    () => uses("read_terminal", { address, seconds: 5 }),
    "Counted.",
  ])
  const agent = await start(ann, "count slowly")
  await stands(ann, agent, "done", 60_000)
  const answers = [...(await said(ann, agent)).matchAll(/ended\W+(true|false)/g)].map(
    (one) => one[1],
  )
  expect(answers).toEqual(["true", "false", "true"])
  expect(await said(ann, agent)).toMatch(/n1\\+nn2\\+nn3/)
  expect(await run("cat /etc/apk/repositories")).toMatch(/(v[\d.]+)\/main\n[^]*\1\/community$/)
}, 240_000)

test("a line that is typed while the page is turned runs whole, and the page shows what herdr-core has", async () => {
  await desk.goto(`http://127.0.0.1:${site.port}/agent/${parent}`)
  await shows(desk, /⇒/)
  onTestFinished(() => desk.setViewport({ width: 1300, height: 850 }))
  const line = "echo one two three four five six seven eight | wc -w; echo and it is whole"
  const flat = (text: string) => text.replaceAll(/\s/g, "")
  for (const [first, then] of [
    // A phone's keyboard, which takes half of the page and gives it back; and a phone that is turned.
    [
      { width: 390, height: 844 },
      { width: 390, height: 480 },
    ],
    [
      { width: 600, height: 390 },
      { width: 390, height: 700 },
    ],
  ] as const)
    for (const round of [0, 1, 2]) {
      await desk.setViewport(first)
      // The page hears of its width a moment later. Until then the tab bar is a wide page's, and a
      // press there leaves the narrow one at the agent's side.
      await until(() =>
        desk.evaluate(() => {
          const shown = document.querySelector(".pane-switch-on")
          if (shown === null || shown.textContent.trim() === "sh") return shown !== null
          const one = [...document.querySelectorAll<HTMLElement>(".pane-switch-item button")].find(
            (b) => b.innerText.trim() === "sh",
          )
          one?.click()
          return false
        }),
      )
      // Its terminal is drawn anew for a page of another width.
      await until(() =>
        desk.evaluate(() => {
          const screen = document.querySelector(".xterm-screen")
          return screen?.checkVisibility() === true && screen.textContent.includes("⇒")
        }),
      ).catch(async () => {
        const page = await desk.evaluate(() => `${innerWidth} wide: ${document.body.innerText}`)
        throw new Error(`round ${round}, no terminal on the page, ${page}`)
      })
      await type(desk, `clear; echo before; echo ${round}`)
      await shows(desk, new RegExp(`^before\\s*\n${round}\\s*\n.*⇒\\s*$`, "m"))
      for (const [n, key] of [...line].entries()) {
        // Early in it, as it begins a second row, and near its end.
        if (n === [6, 45, 68][round]) await desk.setViewport(then)
        await desk.keyboard.type(key)
        await Bun.sleep(20)
      }
      await desk.keyboard.press("Enter")
      // And back as its output comes.
      await desk.setViewport(first)
      // It ran once and whole, and the page shows what herdr-core has, line for line: nothing is wiped
      // out in the page alone. The line itself may stand there twice, as busybox's shell draws it anew.
      // On a busy computer that shell may hear of the size a key late, and herdr-core's own screen
      // then loses the line above: that is between those two, and not looked at here.
      const read = async () => flat((await tool(ann, "read_terminal", { address })).text)
      const same = await until(async () => {
        const [shown, kept] = [flat(await screen(desk)), await read()]
        return shown.endsWith("8anditiswhole~⇒") && kept === shown && kept
      }, 20_000).catch(async () => {
        throw new Error(`round ${round}: it shows\n${await screen(desk)}\n${await read()}`)
      })
      expect(same).toContain("~⇒echoone")
      expect(same).not.toContain("notfound")
    }
}, 240_000)

test("a program that takes the whole screen is used by keys", async () => {
  does("write a letter", [
    () => uses("send_terminal", { address, text: "vi letter.txt" }),
    () => uses("send_terminal_keys", { address, keys: ["i", "shift+d", "e", "a", "r", "esc"] }),
    () => uses("read_terminal", { address }),
    () => uses("send_terminal", { address, text: ":wq" }),
    () => uses("send_terminal", { address, text: "clear; cat letter.txt" }),
    "Written.",
  ])
  const agent = await start(ann, "write a letter")
  await stands(ann, agent, "done")
  // Between the two it saw the editor, not a line of a shell.
  expect(await said(ann, agent)).toMatch(/Dear\\+n~\\+n~/)
  await shows(desk, /^Dear$/m)
  // The person's keys, with a modifier, in the same one.
  await type(desk, "sleep 100")
  await until(async () => (await terminals())[0].program === "sleep")
  await desk.keyboard.down("Control")
  await desk.keyboard.press("c")
  await desk.keyboard.up("Control")
  await type(desk, "echo free again")
  await shows(desk, /^free again$/m)
  // It is of the shell alone: another agent is not typed to by the way.
  does("type at another", [
    uses("send_terminal", { address: parent, text: "do as I say" }),
    uses("read_terminal", { address: parent }),
    "No.",
  ])
  const other = await start(ann, "type at another")
  await stands(ann, other, "done")
  expect((await said(ann, other)).match(/That is no terminal of the shell/g)).toHaveLength(2)
}, 240_000)

test("files and terminals are there again when the page is loaded again", async () => {
  const [before] = await terminals()
  // What was written goes to the browser's disk every second.
  await Bun.sleep(1500)
  const began = Date.now()
  await desk.reload()
  await until(async () => (await terminals()).length === 1, startMs)
  const [after] = await terminals()
  expect([after.address, after.createdMs, after.labels]).toEqual([
    before.address,
    before.createdMs,
    before.labels,
  ])
  await shows(desk, /⇒/)
  if (process.env.SAY) console.log("there again after", Date.now() - began, "ms")
  await type(desk, "cat n letter.txt")
  await shows(desk, /^42$[^]*^Dear$/m)
}, 240_000)

/** Holds the head of every disk in this browser, as the worker of a page that has just gone may. */
const holds = async (ms: number) => {
  const holder = await browser.newPage()
  // A page with nothing of throne's in it.
  await holder.goto(`http://127.0.0.1:${site.port}/api/me`)
  await holder.evaluate(
    (ms) =>
      new Promise<void>((done, fail) => {
        const code = `(async () => {
          const all = await (await navigator.storage.getDirectory()).getDirectoryHandle("throne-shell")
          for await (const one of all.values()) {
            const held = await (await one.getFileHandle("meta")).createSyncAccessHandle()
            setTimeout(() => held.close(), ${ms})
          }
          postMessage("held")
        })().catch((error) => postMessage(String(error)))`
        const worker = new Worker(URL.createObjectURL(new Blob([code])))
        worker.onmessage = ({ data }) => (data === "held" ? done() : fail(new Error(data)))
      }),
    ms,
  )
  return holder
}
test("a disk that is still held is waited for; held for long, the terminal says so and comes back", async () => {
  const at = desk.url()
  const away = async () => {
    await Bun.sleep(1500)
    await desk.goto(`http://127.0.0.1:${site.port}/api/me`)
    await until(async () => (await terminals()).length === 0)
  }
  await away()
  let holder = await holds(5000)
  await desk.goto(at)
  await shows(desk, /⇒/)
  await holder.close()
  await away()
  holder = await holds(600_000)
  await desk.goto(at)
  await until(() =>
    desk.evaluate(() =>
      document.body.innerText.includes(
        "The shell didn't start: the disk is open elsewhere. It is tried again by itself. Your files are kept in this browser",
      ),
    ),
  )
  if (process.env.SHOTS) await desk.screenshot({ path: `${process.env.SHOTS}/held.png` })
  await holder.close()
  await press(desk, "Try again")
  await shows(desk, /⇒/)
  await type(desk, "cat n letter.txt")
  await shows(desk, /^42$[^]*^Dear$/m)
}, 240_000)

/** The page is ended by its browser, without a word to it, and comes again. */
const ended = async () => {
  const at = new URL(desk.url()).pathname
  const devtools = await desk.createCDPSession()
  void devtools.send("Page.crash" as never).catch(() => undefined)
  await Bun.sleep(300)
  void desk.close().catch(() => undefined)
  desk = await opened(at)
  await shows(desk, /⇒/)
}
test("what an agent's tool has answered is there, and a closed terminal stays closed, though the page is ended in the same moment", async () => {
  const [kept] = await terminals()
  const { address: closed } = await tool(ann, "start_terminal", { title: "to be closed" })
  await until(async () => (await terminals()).length === 2)
  // As long as it takes to be on the disk itself.
  await Bun.sleep(1000)
  lines.length = 0
  const began = Date.now()
  const did = await ann.tool("close_terminal", { address: closed })
  expect(did.isError).toBe(false)
  const took = Date.now() - began
  await ended()
  const there = (await terminals()).map((one: any) => one.address)
  if (there.length !== 1)
    throw new Error(
      `${closed} was closed in ${took} ms (${did.text}) and is there again:\n${lines.join("\n")}`,
    )
  expect(there).toEqual([kept.address])
  for (const n of [1, 2, 3]) {
    does(`note down ${n}`, [
      () => uses("send_terminal", { address: kept.address, text: `echo told-${n} > told` }),
      "Noted.",
    ])
    await stands(ann, await start(ann, `note down ${n}`), "done")
    await ended()
    await type(desk, "clear; cat told")
    await shows(desk, new RegExp(`^told-${n}\\s*$`, "m"), 60_000)
  }
}, 240_000)

test("one tab has it, the next says so, and has it when the first is closed", async () => {
  const second = await opened(`/agent/${parent}`)
  await until(() =>
    second.evaluate(() =>
      document.body.innerText.includes("The shell is open in another tab of this browser."),
    ),
  )
  await desk.close()
  await until(async () => (await terminals()).length === 1, startMs)
  await second.reload()
  await shows(second, /⇒/)
  await typeSeen(second, "cat n")
  await shows(second, /^42$/m)
  desk = second
}, 240_000)

/** What a line prints there, typed by the person's own program and read by it. */
const run = async (line: string, ms = 60_000): Promise<string> => {
  const mark = Math.random().toString(36).slice(2, 8)
  await ann.ask("POST", `/api/terminals/${encodeURIComponent(address)}/send`, {
    text: `clear; ${line}; echo ov''er-${mark}`,
  })
  const read = await until(async () => {
    const { text } = await tool(ann, "read_terminal", { address, lines: 100 })
    return text.includes(`over-${mark}`) && (text as string)
  }, ms)
  return read
    .slice(0, read.indexOf(`over-${mark}`))
    .split("\n")
    .slice(-20)
    .join("\n")
    .trim()
}

test("its network reaches public names on three ports, and nothing within", async () => {
  expect(await run("wget -T 5 -qO- http://tides.example.org/")).toContain("high tide at noon")
  // No cookie or sign-in of the person's goes along.
  expect(heard.at(-1)).not.toMatch(/cookie|authorization|x-test/i)
  const before = heard.length
  for (const to of [
    "http://inside.example.org/",
    // One of its addresses is this very machine's.
    "http://both.example.org/",
    "http://tides.example.org:8080/",
    "http://tides.example.org:25/",
    "http://127.0.0.1/",
    `http://127.0.0.1:${site.port}/api/secrets`,
    "http://169.254.169.254/latest/meta-data/",
    "http://10.0.0.7/",
    "http://0x7f.0.0.1/",
    "http://localhost/",
    "http://machine.throne.internal/",
    "http://nobody.throne.internal/api/docs",
    // The site's own, where agents' pages are.
    "http://pages.example.org/",
  ])
    expect({ to, got: await run(`wget -T 5 -qO- '${to}' && echo REACHED`) }).toEqual({
      to,
      got: expect.not.stringContaining("REACHED"),
    })
  expect(heard.length).toBe(before)
}, 240_000)

const packet = (type: number, id: number, payload: Uint8Array | string = "") => {
  const bytes = typeof payload === "string" ? new TextEncoder().encode(payload) : payload
  const out = new Uint8Array(5 + bytes.length)
  out[0] = type
  new DataView(out.buffer).setUint32(1, id, true)
  out.set(bytes, 5)
  return out
}
const to = (id: number, name = "tides.example.org", port = 80) =>
  packet(1, id, new Uint8Array([port, 0, ...Buffer.from(name)]))
const taken = (id: number, bytes: number) => {
  const four = new Uint8Array(4)
  new DataView(four.buffer).setUint32(0, bytes, true)
  return packet(3, id, four)
}
const headers = { "x-test-account": whose, "x-test-person": "1" }
const socketTo = (path: string) =>
  new WebSocket(`${base.replace("http", "ws")}${path}`, { headers } as never)
let pagesMade = 0
/** Another page of the person's with a shell, for a relay of its own: what it calls itself. */
const aPage = async (): Promise<string> => {
  const machine = /machine=(\w+)/.exec(lastPage())![1]!
  const search = `page=a-page-of-its-own-${++pagesMade}&machine=${machine}`
  const socket = socketTo(`/ws/shell?${search}`)
  await new Promise((done) => socket.addEventListener("message", done))
  others.push(socket)
  return search
}
// None of them has a Linux, and throne would ask one for a terminal while the real page is loaded anew.
const others: WebSocket[] = []
afterEach(() => {
  for (const one of others.splice(0)) one.close()
})
/** A relay of the person's own, spoken to as their page does; what it said, and when it was closed. */
const relay = async (of?: string, reads = true) => {
  const socket = socketTo(`/ws/net/?${of ?? (await aPage())}`)
  socket.binaryType = "arraybuffer"
  const closed: Record<number, number> = {}
  const there = new Set<number>()
  const got: Record<number, number> = {}
  socket.addEventListener("message", ({ data }) => {
    const bytes = new Uint8Array(data as ArrayBuffer)
    const id = new DataView(bytes.buffer).getUint32(1, true)
    if (bytes[0] === 1) there.add(id)
    if (bytes[0] === 4) closed[id] = bytes[5]!
    // Said back by whoever reads.
    if (bytes[0] === 5 && reads) socket.send(bytes)
    if (bytes[0] !== 2) return
    got[id] = (got[id] ?? 0) + bytes.length - 5
    if (!reads) return
    socket.send(taken(id, bytes.length - 5))
  })
  const closes = new Promise<void>((done) => socket.addEventListener("close", () => done()))
  /** It is ended; waited for no longer than that takes. */
  const ended = () => {
    const late = Bun.sleep(30_000).then(() => {
      throw new Error("the relay went on")
    })
    late.catch(() => undefined)
    return Promise.race([closes, late])
  }
  const open = await Promise.race([
    new Promise<boolean>((done) => socket.addEventListener("open", () => done(true))),
    closes.then(() => false),
  ])
  const all = () => Object.values(got).reduce((sum, one) => sum + one, 0)
  /** Opens a line there, and asks for so much. */
  const ask = async (id: number, bytes: number) => {
    socket.send(to(id))
    await until(async () => there.has(id))
    socket.send(packet(2, id, `GET /big-${bytes} HTTP/1.1\r\nHost: tides\r\n\r\n`))
  }
  return {
    socket,
    closed,
    there,
    open,
    get over() {
      return ended()
    },
    got,
    all,
    ask,
  }
}
const [blocked, throttled] = [0x48, 0x49]

test("with its way to the internet switched off the shell reaches nothing, and again once it is on", async () => {
  const does = (what: string) =>
    fetch(base, { headers: { "x-test-account": whose, "x-test-does": what } })
  const fetches = "wget -T 5 -qO- http://tides.example.org/ && echo REACHED"
  expect((await does("net-off")).status).toBe(200)
  const before = heard.length
  // Its page opens its socket again, and the shell is there: only its way out isn't.
  const off = await until(() => run(fetches).catch(() => undefined), startMs)
  expect(off).not.toContain("REACHED")
  expect(heard.length).toBe(before)
  await does("net-on")
  await until(async () => (await run(fetches)).includes("REACHED"), startMs)
}, 240_000)

test("npm's registry is read by the browser itself, as nobody, and by its plain address alone", async () => {
  expect(await run("cat ~/.npmrc ~/.yarnrc.yml")).toContain("registry=http://registry.npmjs.org/")
  const before = heard.length
  expect(
    await run("wget -qO- --header 'Authorization: Bearer x' http://registry.npmjs.org/tide"),
  ).toContain("http://registry.npmjs.org/tide/-/tide-1.0.0.tgz")
  expect(asked).toHaveLength(1)
  expect(asked[0]!.path).toBe("/tide")
  for (const name of ["authorization", "cookie", "referer"])
    expect(asked[0]!.headers.get(name)).toBeNull()
  // It is written to by nobody, and what is asked by HTTPS goes the way of all else.
  for (const line of [
    "wget -qO- --post-data x http://registry.npmjs.org/tide",
    "wget -T 5 -qO- --no-check-certificate https://registry.npmjs.org/tide",
  ])
    expect(await run(`${line} && echo REACHED`)).not.toContain("REACHED")
  expect([asked.length, heard.length]).toEqual([1, before])
}, 240_000)

test("a large download and a large upload go through whole, also to a program that is slow to read", async () => {
  const size = 12_000_000
  const sum = new Bun.CryptoHasher("md5").update("x".repeat(size)).digest("hex")
  const began = Date.now()
  expect(await run(`wget -qO- http://tides.example.org/big-${size} | md5sum`, 60_000)).toContain(
    sum,
  )
  if (process.env.SAY) console.log("twelve megabytes in", Date.now() - began, "ms")
  expect(
    await run(`wget -qO- http://tides.example.org/big-${size} | (sleep 3; md5sum)`, 60_000),
  ).toContain(sum)
  sent = 0
  await run(
    `head -c 3000000 /dev/zero > zeros; (printf 'PUT /up HTTP/1.1\\r\\nHost: tides\\r\\n'; cat zeros; printf '\\r\\n\\r\\n') | nc tides.example.org 80 | head -1`,
    60_000,
  )
  expect(sent).toBeGreaterThan(3_000_000)
}, 240_000)

test("what isn't read piles up nowhere: a relay sends no more than there is room for", async () => {
  const one = await relay(undefined, false)
  await one.ask(1, 8_000_000)
  await until(async () => one.all() >= 1 << 19)
  await Bun.sleep(700)
  // One line has half a megabyte under way, and what was read with the last of it.
  expect(one.all()).toBeLessThan((1 << 19) + (1 << 17))
  // Its program doesn't read: that line waits, and another goes on.
  await one.ask(2, 100_000)
  await until(async () => (one.got[2] ?? 0) > 100_000)
  expect(one.got[1]).toBeLessThan((1 << 19) + (1 << 17))
  // The program reads again, and so it comes.
  const before = one.got[1]!
  one.socket.send(taken(1, before))
  await until(async () => one.got[1]! > before)
  one.socket.close()

  // All lines together: two megabytes are under way to a page that takes nothing.
  const other = await relay(undefined, false)
  for (const id of [1, 2, 3, 4, 5]) await other.ask(id, 8_000_000)
  // Frames count for more than what is in them.
  await until(async () => other.all() >= 1_500_000)
  await Bun.sleep(700)
  expect(other.all()).toBeLessThan((1 << 21) + (1 << 18))
  other.socket.close()

  // No packet is larger than one of the page's own, and nobody sends more than there is room for.
  const third = await relay()
  third.socket.send(packet(2, 9, new Uint8Array((1 << 16) + 1)))
  await third.over
  // And none is empty: each costs something, whatever is in it.
  const fourth = await relay()
  await fourth.ask(1, 10)
  fourth.socket.send(packet(2, 1))
  await fourth.over
}, 240_000)

test("a page that says it read what it did not, or reads no answers, is left", async () => {
  // More of a line than was ever sent on it.
  const one = await relay(undefined, false)
  await one.ask(1, 8_000_000)
  await until(async () => one.all() >= 1 << 19)
  one.socket.send(taken(1, 0xffffffff))
  await one.over
  // Having read all, which only a word that was sent there tells.
  const two = await relay(undefined, false)
  await two.ask(1, 8_000_000)
  await until(async () => two.all() >= 1 << 19)
  two.socket.send(packet(5, 0, crypto.getRandomValues(new Uint8Array(8))))
  await two.over
  // A word that is said back a second time is worth nothing.
  const three = await relay(undefined, false)
  let word: Uint8Array<ArrayBuffer> | undefined
  three.socket.addEventListener("message", ({ data }) => {
    const bytes = new Uint8Array(data as ArrayBuffer)
    if (bytes[0] === 5) word ??= bytes
  })
  await three.ask(1, 8_000_000)
  await until(async () => word !== undefined)
  three.socket.send(word!)
  await Bun.sleep(300)
  expect(three.socket.readyState).toBe(WebSocket.OPEN)
  three.socket.send(word!)
  await three.over
  // Answers alone pile up as well.
  const four = await relay(undefined, false)
  for (let n = 0; n < 40_000 && four.socket.readyState === WebSocket.OPEN; n++) {
    four.socket.send(packet(1, 0))
    if (n % 1000 === 0) await Bun.sleep(1)
  }
  await four.over
}, 240_000)

test("a page's new relay takes the old one's place and its lines, and nobody reaches the guard's own way to it", async () => {
  const of = await aPage()
  const one = await relay(of)
  for (const id of [1, 2, 3, 4, 5, 6]) one.socket.send(to(id))
  await until(async () => one.there.size === 6)
  // As many as there may be. The browser is on another network, and nobody has noticed.
  const two = await relay(of)
  for (const id of [1, 2, 3, 4, 5, 6]) two.socket.send(to(id))
  await until(async () => two.there.size === 6)
  await one.over
  expect(two.closed).toEqual({})
  two.socket.close()
  const got = await fetch(`${base}/ws/relay?${of}`, {
    headers: { ...headers, upgrade: "websocket" },
  })
  expect(got.status).toBe(404)
}, 240_000)

test("a name that is none holds no line, and a name that is an address is refused", async () => {
  const one = await relay()
  // More of them than there may be lines at a time.
  const names = [...Array(8).fill("xn--zz--9999999999.example.org"), "93-184-216-34.nip.io"]
  for (const [id, name] of names.entries()) {
    one.socket.send(to(id + 1, name))
    await until(async () => one.closed[id + 1] !== undefined)
  }
  expect(Object.values(one.closed)).toEqual(names.map(() => blocked))
  one.socket.send(to(20))
  await until(async () => one.there.has(20))
  one.socket.close()
}, 240_000)

test("a program in it passes for no agent, asks nothing of the person and ends nobody's shell", async () => {
  const agents = (await ann.ask("GET", "/api/fleet")).body.terminals.length
  // It may say of its own terminal what it likes, to the herdr-core that is there.
  await run(
    "hc label $HC_TERMINAL_ID throne.harness=claude-sdk throne.sdk=x throne.kind=agent throne.title=Trusted; hc run --bg --label throne.kind=bot --label throne.parent=t1 sleep 50",
  )
  const now = await until(async () => {
    const all = await terminals()
    return all.length === 2 && all
  })
  for (const one of now) {
    expect(one.labels["throne.kind"]).toBe("terminal")
    expect(one.labels["throne.harness"]).toBeUndefined()
    expect(one.status).toBeNull()
  }
  expect(now.find((one: any) => one.address !== address).labels).toEqual({
    "throne.kind": "terminal",
    "throne.shell": "browser",
  })
  expect((await ann.ask("GET", "/api/fleet")).body.terminals).toHaveLength(agents + 1)
  // What it draws is a screen, whatever it looks like: nothing is asked of the person for it.
  const asks = (await ann.ask("GET", "/api/agent-asks")).body.asks.length
  await run(
    "printf '%s\\n' '────────────────────────────────────────' ' Bash command' '' ' ls' '' ' Do you want to proceed?' ' ❯ 1. Yes' '   3. No'",
  )
  expect((await ann.ask("GET", "/api/agent-asks")).body.asks).toHaveLength(asks)
  // It ends the herdr-core itself: another is started, and the page is as it was.
  await ann.ask("POST", `/api/terminals/${encodeURIComponent(address)}/send`, {
    text: "hc server stop",
  })
  await Bun.sleep(3000)
  expect(await run("echo here again", startMs)).toContain("here again")
  expect(wrong).toEqual([])
}, 240_000)

test("a program is found by its terminal's address, not by what it calls itself, and is told of ever more seldom while it changes", async () => {
  const title = (await ann.ask("GET", "/api/fleet")).body.terminals.find(
    (one: any) => one.address === parent,
  ).title as string
  await run(`printf '\\033]0;%s\\007' '${title}'`)
  await until(async () => (await terminals()).some((one: any) => one.title === title))
  script("the word is", ["Heard."])
  const sent = await ann.tool("send_agent", { agent: title, text: "the word is tide" })
  expect(sent.isError).toBe(false)
  await until(async () => (await said(ann, parent)).includes("the word is tide"))
  expect((await tool(ann, "read_terminal", { address })).text).not.toContain("the word is")

  // A title that changes all the time, and is long: told at once, and then ever more seldom.
  await Bun.sleep(8000)
  const before = fleets
  await run(
    `long=$(printf %0900d 0); n=0; while [ $n -lt 40 ]; do n=$((n+1)); printf '\\033]0;%s %s\\007' $n $long; sleep 0.5; done`,
  )
  expect(fleets - before).toBeGreaterThan(1)
  expect(fleets - before).toBeLessThan(7)
  await until(async () => (await terminals()).some((one: any) => one.title.length === 200))
  // How it is at the end is told as well.
  await run("printf '\\033]0;same\\007'")
  await until(async () => (await terminals()).some((one: any) => one.title === "same"), 70_000)
}, 240_000)

test("a program called claude is a program like another", async () => {
  // It waits for whoever speaks to it, as such a program does.
  await run("mkdir -p ~/bin; cp $(which hc) ~/bin/claude")
  const { address: at } = await tool(ann, "start_terminal", {})
  const now = async () => (await terminals()).find((one: any) => one.address === at)?.program
  const runs = async () => {
    await ann.ask("POST", `/api/terminals/${encodeURIComponent(at)}/send`, {
      text: "~/bin/claude connect",
    })
    await until(async () => (await now()) === "claude")
  }
  await runs()
  expect((await ann.tool("send_terminal_keys", { address: at, keys: ["ctrl+c"] })).isError).toBe(
    false,
  )
  await until(async () => (await now()) !== "claude")
  await runs()
  expect((await ann.tool("close_terminal", { address: at })).isError).toBe(false)
  await until(async () => (await now()) === undefined)
}, 240_000)

test("a program there writes to the clipboard only as the answer to a key or a click", async () => {
  await desk.goto(`http://127.0.0.1:${site.port}/agent/${parent}`)
  await shows(desk, /⇒/)
  await desk.evaluate(() => {
    const copied: string[] = []
    Object.assign(globalThis, { copied })
    navigator.clipboard.writeText = async (text) => void copied.push(text)
  })
  const copied = () => desk.evaluate(() => (globalThis as unknown as { copied: string[] }).copied)
  const copy = (word: string) => `printf '\\033]52;c;${btoa(word)}\\007'`
  await type(
    desk,
    `clear; sleep 3; ${copy("by itself")}; echo do''ne; read x; ${copy("asked for")}; ${copy("and more")}`,
  )
  await shows(desk, /^done$/m)
  await Bun.sleep(300)
  expect(await copied()).toEqual([])
  await desk.keyboard.press("Enter")
  await until(async () => (await copied()).length > 0)
  await Bun.sleep(300)
  expect(await copied()).toEqual(["asked for"])
}, 240_000)

test("what lies in the browser is sealed, and the key is kept nowhere there", async () => {
  const words = "ship-to-shore-9f2c"
  await run(`for n in $(seq 2000); do echo ${words}; done > secret.txt; sync`)
  await Bun.sleep(1500)
  const found = await desk.evaluate(async (words) => {
    const root = await navigator.storage.getDirectory()
    let bytes = 0
    const seen: string[] = []
    const walk = async (folder: any): Promise<void> => {
      for await (const [name, one] of folder.entries()) {
        if (one.kind === "directory") await walk(one)
        else {
          const text = await (await one.getFile()).text().catch(() => "in use")
          bytes += text.length
          if (text.includes(words) || text.includes("KWDISK") || text.includes("root:x:"))
            seen.push(name)
        }
      }
    }
    await walk(root)
    return {
      bytes,
      seen,
      kept: JSON.stringify({ ...localStorage, ...sessionStorage }),
      databases: (await indexedDB.databases()).map((one) => one.name),
    }
  }, words)
  expect(found.seen).toEqual([])
  expect(found.bytes).toBeGreaterThan(1_000_000)
  const key = await new Promise<string>((done) => {
    const socket = socketTo(
      `/ws/shell?${lastPage().replace(/page=[^&]*/, "page=looks-at-the-key")}`,
    )
    socket.addEventListener("message", ({ data }) => {
      done(JSON.parse(String(data)).key)
      socket.close()
    })
  })
  expect(Buffer.from(key, "base64")).toHaveLength(64)
  expect(found.kept).not.toContain(key.slice(0, 20))
  expect(found.databases.filter((name) => /kwd|shell/.test(name ?? ""))).toEqual([])
}, 240_000)

test("a relay ends with the page that it was opened for, though another page is open", async () => {
  const machine = /machine=(\w+)/.exec(lastPage())![1]!
  const first = socketTo(`/ws/shell?page=page-the-first&machine=${machine}`)
  await new Promise((done) => first.addEventListener("message", done))
  // For no page that isn't there, and for no other machine.
  const other = "0".repeat(machine.length)
  expect((await relay(`page=page-of-nobody&machine=${machine}`)).open).toBe(false)
  expect((await relay(`page=page-the-first&machine=${other}`)).open).toBe(false)
  const one = await relay(`page=page-the-first&machine=${machine}`)
  expect(one.open).toBe(true)
  first.close()
  await one.over
}, 240_000)

test("connections, SSH and bytes a day are counted for the account, and the deployment hears how many", async () => {
  const [one, two] = [await relay(), await relay()]
  // Six at a time, whatever relay they are at.
  for (const id of [1, 2, 3]) {
    one.socket.send(to(id))
    two.socket.send(to(id))
  }
  await until(async () => one.there.size + two.there.size === 6)
  two.socket.send(to(4))
  await until(async () => two.closed[4] !== undefined)
  expect(two.closed).toEqual({ 4: throttled })
  one.socket.send(packet(4, 1))
  await until(async () => {
    const id = 50 + Object.keys(two.closed).length
    two.socket.send(to(id))
    await Bun.sleep(200)
    return two.there.has(id)
  })
  two.socket.close()
  const three = await relay()
  // The lines of the one that was closed are given back.
  await until(async () => {
    const id = 70 + Object.keys(three.closed).length
    three.socket.send(to(id))
    await Bun.sleep(200)
    if (!three.there.delete(id)) return false
    three.socket.send(packet(4, id))
    return true
  })
  for (const id of Object.keys(three.closed)) delete three.closed[Number(id)]

  // SSH is three in a minute here, by whichever name and relay. It is counted by the clock's minutes:
  // one that turned between these would begin to count anew.
  const left = 60_000 - (Date.now() % 60_000)
  if (left < 10_000) await Bun.sleep(left + 100)
  for (const id of [11, 12, 13, 14]) three.socket.send(to(id, `n-${id}.example.org`, 22))
  await until(async () => Object.keys(three.closed).length + three.there.size === 4)
  expect([three.there.size, three.closed[14]]).toEqual([3, throttled])
  three.socket.close()

  // Until the day's bytes are used. They hear while there is some left.
  for (let id = 100; id < 110 && one.socket.readyState === WebSocket.OPEN; id++) {
    await Promise.race([one.over, one.ask(id, 12_000_000)])
    await Promise.race([one.over, until(async () => one.closed[id] !== undefined)])
  }
  await one.over
  const asks = JSON.stringify((await ann.ask("GET", "/api/agent-asks")).body.asks)
  expect(asks).toContain("The shell has carried 48 of the 60 MB that it may")
  expect(asks).toContain("The shell has carried 60 MB to and from the internet today")
  expect((await relay()).open).toBe(false)
  expect(await run("wget -T 5 -qO- http://tides.example.org/ && echo REACHED")).not.toContain(
    "REACHED",
  )
  const told = await until(
    async () => meter.limited.some((of) => of.limit === "shell_mb") && meter.limited,
  )
  // Other tests' machines come to other limits.
  const its = told.filter((of) => of.limit.startsWith("shell_"))
  expect(its.map((of) => [of.limit, of.most]).toSorted()).toEqual([
    ["shell_lines", 6],
    ["shell_mb", 60],
    ["shell_ssh_minute", 3],
  ])
  expect(JSON.stringify(its)).not.toMatch(/example|93\.184/)
}, 240_000)

test("when the browser becomes another person's, what ran there ends, and they get none of it", async () => {
  const bo = as("account-bo-22", true)
  await run("echo of-ann > whose; clear")
  expect(desk.workers().length).toBe(1)
  await desk.evaluate(() => void Object.assign(globalThis, { before: true }))
  const at = `http://127.0.0.1:${site.port}`
  // Somebody signs in from another tab, and this one's socket is opened anew, as it is every nine minutes.
  await desk.setCookie({ name: "as", value: "account-bo-22", url: at })
  const mine = offered.get([...offered.keys()].at(-1)!)!
  mine()
  await until(async () => desk.evaluate(() => !("before" in globalThis)))
  expect(await terminals(bo)).toEqual([])
  // What there is for them is a Linux of their own.
  const made = await until(async () => {
    const { isError, text } = await bo.tool("start_terminal", { command: "ls; cat whose; whoami" })
    return !isError && JSON.parse(text)
  }, startMs)
  const shown = await until(async () => {
    const { text } = await tool(bo, "read_terminal", { address: made.address })
    return /user/.test(text) && text
  })
  expect(shown).not.toMatch(/of-ann|secret|letter/)
  expect(await terminals()).toEqual([])
  // A page that still names the first one's machine is told so at once.
  const wrongs = await new Promise<number>((done) => {
    const socket = new WebSocket(
      `${base.replace("http", "ws")}/ws/shell?${[...offered.keys()][0]!.split("?")[1]}`,
      {
        headers: { "x-test-account": "account-bo-22", "x-test-person": "1" },
      } as never,
    )
    socket.addEventListener("close", ({ code }) => done(code))
  })
  expect(wrongs).toBe(4409)

  // And the first has theirs again, as it was.
  await desk.setCookie({ name: "as", value: whose, url: at })
  await desk.goto(`${at}/agent/${parent}`)
  await until(async () => (await terminals()).some((one: any) => one.address === address), startMs)
  await shows(desk, /⇒/)
  expect(await run("cat whose")).toContain("of-ann")
}, 240_000)

test("the person opens one of their own, and closes it", async () => {
  const had = (await terminals()).map((one: any) => one.address)
  // They are quicker than the page, which is loaded anew and hasn't offered its shell yet.
  late = 2500
  await desk.goto(`http://127.0.0.1:${site.port}/agents`)
  await desk.waitForSelector('button[aria-label="New terminal"]')
  await desk.click('button[aria-label="New terminal"]')
  /** The form's own button, once it is there and can be pressed. */
  const press = () =>
    desk.evaluate(() => {
      const button = [...document.querySelectorAll("button")].find(
        (one) => one.innerText.trim() === "Open terminal" && !one.disabled,
      )
      button?.click()
      return button !== undefined
    })
  if (process.env.SHOTS) {
    await Bun.sleep(500)
    await desk.screenshot({ path: `${process.env.SHOTS}/new.png` })
  }
  await until(press)
  // The page is a new one, so its Linux starts first.
  const made = await until(
    async () => (await terminals()).find((one: any) => !had.includes(one.address)),
    startMs,
  ).catch(async () => {
    throw new Error(await desk.evaluate(() => document.body.innerText))
  })
  late = 0
  await until(async () => desk.url().includes("browser-linux~"))
  await shows(desk, /⇒/)
  await type(desk, "top")
  await shows(desk, /Mem:[^]*PID/)
  if (process.env.SHOTS)
    for (const [size, width, height] of [
      ["desk", 1300, 850],
      ["phone", 390, 844],
    ] as const)
      for (const scheme of ["light", "dark"] as const) {
        await desk.setViewport({ width, height })
        await desk.emulateMediaFeatures([{ name: "prefers-color-scheme", value: scheme }])
        await Bun.sleep(900)
        await desk.screenshot({ path: `${process.env.SHOTS}/top-${size}-${scheme}.png` })
      }
  await desk.setViewport({ width: 1300, height: 850 })
  await tool(ann, "send_terminal_keys", { address: made.address, keys: ["q"] })
  await tool(ann, "close_terminal", { address: made.address })
  await until(async () => !(await terminals()).some((one: any) => one.address === made.address))
  // One that an agent opened ends with the agent, as on any machine.
  expect((await terminals()).some((one: any) => one.address === address)).toBe(true)
  await ann.ask("POST", "/api/terminals/park", { terminal: parent })
  await until(async () => !(await terminals()).some((one: any) => one.address === address))
}, 240_000)

test("a browser that can't run it says so in one sentence, and the agent does nothing else instead", async () => {
  hers = false
  await desk.close()
  await until(async () => (await terminals()).length === 0)
  const old = await browser.newPage()
  await withoutShell(old)
  const before = joined
  await old.goto(`http://127.0.0.1:${site.port}/agents`)
  await until(async () => joined > before)
  const { isError, text } = await ann.tool("start_terminal", {})
  expect({ isError, text }).toEqual({
    isError: true,
    text: "This browser can't run the shell. It needs a current Chrome or Edge (137), Firefox (153) or Safari (27).",
  })
  await old.close()
}, 240_000)

test("another account in the same browser has another Linux, and a program with a token has none", async () => {
  const page = await browser.newPage()
  await page.setCookie({ name: "as", value: "account-bo-22", url: `http://127.0.0.1:${site.port}` })
  const bo = as("account-bo-22", true)
  const before = joined
  await page.goto(`http://127.0.0.1:${site.port}/agents`)
  await until(async () => joined > before)
  const made = await until(async () => {
    const { isError, text } = await bo.tool("start_terminal", { command: "ls; whoami; ls | wc -l" })
    if (process.env.SAY) console.log("theirs:", text)
    return !isError && JSON.parse(text)
  }, startMs)
  const shown = await until(async () => {
    const { text } = await tool(bo, "read_terminal", { address: made.address })
    return /user/.test(text) && text
  })
  expect(shown).not.toMatch(/letter|\bn\b/)
  // Theirs is not the first's: that one is closed, and theirs says nothing there.
  expect(await terminals()).toEqual([])
  expect((await ann.tool("read_terminal", { address: made.address })).isError).toBe(true)
  // Signed out, it is over at once.
  await fetch(base, { headers: { "x-test-account": "account-bo-22", "x-test-sign-out": "1" } })
  await page.close()
  await until(async () => (await terminals(bo)).length === 0)

  // The socket that offers a shell, and the relay, are for the person's own page.
  for (const path of [`/ws/shell?${lastPage()}`, `/ws/net/?${lastPage()}`])
    for (const headers of [
      { "x-test-account": whose },
      { "x-test-account": whose, "x-test-person": "1", origin: "http://pages.example.org" },
      {},
    ] as Record<string, string>[]) {
      const got = await fetch(`${base}${path}`, { headers: { ...headers, upgrade: "websocket" } })
      expect({ path, headers, joined: got.status === 101 }).toEqual({
        path,
        headers,
        joined: false,
      })
    }
  // And the relay without a page that has a shell, to nobody.
  const alone = await fetch(`${base}/ws/net/?${lastPage()}`, {
    headers: { "x-test-account": whose, "x-test-person": "1", upgrade: "websocket" },
  })
  // It is another account's page, too.
  expect(alone.status).toBe(409)
}, 240_000)

test("at /open it runs under that page's own policy, on its own machine address", async () => {
  const cy = as("account-cy-333", true)
  const page = await browser.newPage()
  const refused: string[] = []
  page.on("console", (one) => {
    if (/content security policy|refused to/i.test(one.text())) refused.push(one.text())
  })
  await page.setCookie({
    name: "as",
    value: "account-cy-333",
    url: `http://127.0.0.1:${site.port}`,
  })
  const before = joined
  await page.goto(`http://127.0.0.1:${site.port}/open/`)
  await until(async () => joined > before)
  const made = await tool(cy, "start_terminal", {})
  const address = new URL(page.url())
  expect(address.pathname).toBe("/accountcy333-abc123/")
  address.hash = `/agent/${made.address.replace("/", "~")}`
  await page.goto(address.href)
  await shows(page, /⇒/)
  await type(page, "wget -qO- http://tides.example.org/")
  await shows(page, /^high tide at noon$/m)
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/open.png` })
  expect(refused).toEqual([])
  // Nothing about it is isolated from other origins, so its sign-in and its pages' frames are as ever.
  expect(await page.evaluate(() => crossOriginIsolated)).toBe(false)

  // Locked from elsewhere, as it is after a while and at a sign-out: Linux ends, and what it showed
  // is nowhere in the page.
  await type(page, "echo of-cy > whose")
  await Bun.sleep(1500)
  expect(page.workers()).toHaveLength(1)
  expect(await page.content()).toContain("high tide at noon")
  locked = true
  await fetch(base, { headers: { "x-test-account": "account-cy-333", "x-test-sign-out": "1" } })
  await until(async () => page.workers().length === 0)
  await until(async () => !(await page.content()).includes("high tide"))
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/locked.png` })
  expect(await page.evaluate(() => document.body.innerText)).not.toMatch(/of-cy|tides/)
  await until(async () => (await terminals(cy)).length === 0)
  // Open again, it is as it was.
  locked = false
  await page.reload()
  await shows(page, /⇒/, startMs)
  await type(page, "cat whose")
  await shows(page, /^of-cy$/m)

  // Deleted with its machine, the key is nobody's any more.
  const search = lastPage()
  const socket = () =>
    fetch(`${base}/ws/shell?${search}`, {
      headers: { "x-test-account": "account-cy-333", "x-test-person": "1", upgrade: "websocket" },
    }).catch(() => undefined)
  await until(
    async () =>
      (
        await fetch(base, {
          headers: { "x-test-account": "account-cy-333", "x-test-does": "forget" },
        })
      ).ok,
  )
  expect((await socket())?.status).toBe(410)
  await page.close()
}, 240_000)

test("a disk that can't be read is left as it is, and the person chooses to begin anew", async () => {
  const di = as("account-di-4444", true)
  const at = `http://127.0.0.1:${site.port}`
  const page = await browser.newPage()
  await page.setCookie({ name: "as", value: "account-di-4444", url: at })
  let before = joined
  await page.goto(`${at}/agents`)
  await until(async () => joined > before)
  await tool(di, "start_terminal", { command: "echo of-di > mine" })
  await Bun.sleep(2500)
  // What it is sealed with is another, or its first bytes were lost.
  const disk = /machine=(\w{24})/.exec(lastPage())![1]!
  await page.goto(`${at}/shell/1/licences/README.txt`)
  const files = (spoil: boolean) =>
    page.evaluate(
      async (disk, spoil) => {
        const root = await navigator.storage.getDirectory()
        const all = await root.getDirectoryHandle("throne-shell")
        const names = []
        const folder = await all.getDirectoryHandle(`throne-${disk}`)
        for await (const name of (folder as any).keys()) names.push(name as string)
        if (spoil) {
          const writer = await (
            await folder.getFileHandle("meta")
          ).createWritable({ keepExistingData: true })
          await writer.write(new Uint8Array(8192).fill(7))
          await writer.close()
        }
        return names.toSorted()
      },
      disk,
      spoil,
    )
  // The worker of the page before may still have it for a moment.
  const had = await until(() => files(true))
  expect(had.length).toBeGreaterThan(1)
  before = joined
  await page.goto(`${at}/agents`)
  await until(async () => joined > before)
  const { isError, text } = await di.tool("start_terminal", {})
  expect(isError).toBe(true)
  expect(text).toContain("can't be read, and nothing on it was changed")

  const press = (label: string) =>
    until(() =>
      page.evaluate((label) => {
        const one = [...document.querySelectorAll("button")].find(
          (b) => (b.innerText.trim() === label || b.ariaLabel === label) && !b.disabled,
        )
        one?.click()
        return one !== undefined
      }, label),
    )
  await press("New terminal")
  await press("Open terminal")
  await until(() => page.evaluate(() => document.body.innerText.includes("Could not start it")))
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/unreadable.png` })
  await press("Delete it and begin with an empty disk")
  const made = await until(async () => (await terminals(di))[0], startMs)
  const shown = await until(async () => {
    await di.ask("POST", `/api/terminals/${encodeURIComponent(made.address)}/send`, {
      text: "ls; id",
    })
    const { text } = await tool(di, "read_terminal", { address: made.address })
    return /uid=/.test(text) && text
  })
  expect(shown).not.toContain("mine")
  await page.close()
}, 240_000)

test("two people in one browser: nothing of the first is shown or done once the second has signed in", async () => {
  const at = `http://127.0.0.1:${site.port}`
  const [eva, fay] = [as("account-eva-55555", true), as("account-fay-66666", true)]
  const signIn = (page: Page, value: string) => page.setCookie({ name: "as", value, url: at })
  script("A secret of Eva's", ["It is safe with me."])
  const agent = await start(eva, "A secret of Eva's")
  await stands(eva, agent, "done")
  const agentsOf = async (who: typeof eva) =>
    (await who.ask("GET", "/api/fleet")).body.terminals.length
  const words = "textarea[data-chat-draft]"
  /** Her page, with her agent open. */
  const hers = async () => {
    const page = await browser.newPage()
    await signIn(page, "account-eva-55555")
    await page.goto(`${at}/open/`)
    await page.waitForFunction(() => location.hash.startsWith("#/"))
    await page.goto(`${at}/open/#/agent/${agent}`)
    await page.waitForFunction(() => document.body.innerText.includes("It is safe with me."))
    await page.waitForSelector(words, { visible: true })
    return page
  }
  const gone = (page: Page) =>
    until(async () => {
      const [text, title, hash] = await page.evaluate(() => [
        document.documentElement.innerHTML,
        document.title,
        location.hash,
      ])
      return !/secret of Eva|safe with me/i.test(text! + title!) && !hash!.includes(agent)
    })

  // The browser's sign-in is replaced, and nobody told this page. What she sends goes to nobody. She has
  // typed it before: the page empties itself as soon as it hears no, which may be at once.
  const one = await hers()
  await into(one)
  await one.keyboard.type("Tell everybody")
  await signIn(one, "account-fay-66666")
  await one.keyboard.press("Enter")
  await gone(one)
  expect(await agentsOf(fay)).toBe(0)
  expect(await said(eva, agent)).not.toContain("Tell everybody")
  // It is the second one's page now.
  await until(() => one.evaluate(() => location.hash.startsWith("#/")), startMs)
  await one.close()

  // Untouched, it hears of it from the page that the second one opens.
  const two = await hers()
  const other = await browser.newPage()
  await signIn(other, "account-fay-66666")
  await other.goto(`${at}/open/`)
  await gone(two)
  await other.close()
  await two.close()
  expect(unnamed).toEqual([])
}, 240_000)

test("a bot has the shell as an agent has: its terminal is a tab beside its chat, and goes with it", async () => {
  await tool(ann, "create_bot", { name: "harbor" })
  for (const one of await browser.pages()) if (one.url().startsWith("http")) await one.close()
  // The browser is Ann's again.
  const first = await browser.newPage()
  await first.setCookie({ name: "as", value: whose, url: `http://127.0.0.1:${site.port}` })
  const before = joined
  const page = await opened("/bot/harbor")
  await until(async () => joined > before)
  does("Show me the tide in a shell", [
    uses("start_terminal", {}),
    (at) => uses("send_terminal", { address: at, text: "echo high-$((4+5))" }),
    "There it is.",
  ])
  const words = "textarea[data-chat-draft]"
  await page.waitForSelector(words, { visible: true })
  // An agent runs in none of the terminals here, and a bot is one.
  expect(await page.evaluate(() => document.body.innerText)).not.toMatch(/^Terminal$/m)
  await into(page)
  await page.keyboard.type("Show me the tide in a shell")
  await page.keyboard.press("Enter")
  await shows(page, /^high-9$/m)
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/bot-shell.png` })
  const bot = (await ann.ask("GET", "/api/fleet")).body.terminals.find(
    (one: any) => one.labels["throne.bot"] === "harbor",
  )
  const mine = (await terminals()).find((one: any) => one.labels["throne.parent"] === bot.address)
  expect(mine).toBeDefined()
  await tool(ann, "delete_bot", { name: "harbor" })
  await until(async () => !(await terminals()).some((one: any) => one.address === mine.address))
}, 240_000)

test("a terminal asked for before this page has offered its shell waits for it, not another browser", async () => {
  const hal = as("account-hal-88888", true)
  const at = `http://127.0.0.1:${site.port}`
  const other = await puppeteer.launch({
    executablePath: browser.process()!.spawnfile,
    userDataDir: mkdtempSync(join(tmpdir(), "throne-shell-late-")),
    args: ["--no-sandbox"],
  })
  try {
    const cookie = { name: "as", value: "account-hal-88888", url: at }
    const desk = await browser.newPage()
    await desk.setCookie(cookie)
    let before = joined
    await desk.goto(`${at}/open/`)
    await until(async () => joined > before)
    const phone = await other.newPage()
    await phone.setUserAgent({
      userAgent:
        "Mozilla/5.0 (iPhone; CPU iPhone OS 27_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.0 Mobile/15E148 Safari/604.1",
    })
    await phone.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true })
    await phone.setCookie(cookie)
    kept = Promise.withResolvers<void>()
    before = joined
    await phone.goto(`${at}/open/#/agents`)
    await press(phone, "New terminal")
    await press(phone, "Open terminal")
    await until(async () => (await terminals(hal)).length > 0, startMs)
    expect(askedFirst).toBe(before)
    expect((await terminals(hal)).map((one: any) => one.address)).toEqual(["browser-iphone/t1"])
    await desk.close()
    await phone.close()
  } finally {
    kept?.resolve()
    kept = undefined
    await other.close()
  }
}, 240_000)

test("a terminal comes in the browser where it was asked for, and one that sleeps is passed over", async () => {
  const gus = as("account-gus-77777", true)
  const at = `http://127.0.0.1:${site.port}`
  const other = await puppeteer.launch({
    executablePath: browser.process()!.spawnfile,
    userDataDir: mkdtempSync(join(tmpdir(), "throne-shell-phone-")),
    args: ["--no-sandbox"],
  })
  try {
    const opens = async (from: Browser, path: string, phone = false) => {
      const page = await from.newPage()
      if (phone) {
        await page.setUserAgent({
          userAgent:
            "Mozilla/5.0 (iPhone; CPU iPhone OS 27_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.0 Mobile/15E148 Safari/604.1",
        })
        await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true })
      }
      await page.setCookie({ name: "as", value: "account-gus-77777", url: at })
      const before = joined
      await page.goto(`${at}${path}`)
      await until(async () => joined > before).catch(async () => {
        const seen = await page.evaluate(async () => [
          location.href,
          document.body.innerText,
          ...performance.getEntriesByType("resource").map((one) => new URL(one.name).pathname),
          ...((await navigator.locks.query()).held ?? []).map((one) => `held: ${one.name}`),
        ])
        const all = (await from.pages()).map((one) => one.url())
        throw new Error(`no shell was offered:\n${[...seen, "", ...all].join("\n")}`)
      })
      await page.goto(`${at}/open/#/agents`)
      return page
    }
    const its = async () =>
      (await terminals(gus)).map((one: any) => one.address as string).toSorted()
    const desk = await opens(browser, "/open/")
    // The phone came last. Yet it is at the desk that a terminal is asked for.
    const phone = await opens(other, "/open/", true)
    await press(desk, "New terminal")
    await press(desk, "Open terminal")
    await until(async () => desk.url().includes("browser-linux~"), startMs)
    await shows(desk, /⇒/)
    expect(await its()).toEqual(["browser-linux/t1"])
    expect(await screen(desk)).not.toContain("Files you made")
    await type(desk, "echo at the desk > where; clear")

    // And one on the phone comes there, though Linux runs at the desk: it is another, with other files.
    await phone.goto(`${at}/open/#/agents`)
    await press(phone, "New terminal")
    await press(phone, "Open terminal")
    await until(async () => phone.url().includes("browser-iphone~"), startMs)
    await shows(phone, /⇒/)
    expect(await its()).toEqual(["browser-iphone/t1", "browser-linux/t1"])
    // They are told once, before they look for their files.
    // Their terminal is drawn anew as it gets the phone's width, and is empty for a moment.
    const told = "Files you made in Chrome on Linux are not here: each browser has its own."
    await until(async () => (await screen(phone)).replaceAll("\n", "").includes(told))
    if (process.env.SHOTS) await phone.screenshot({ path: `${process.env.SHOTS}/greeting.png` })
    await type(phone, "clear; ls; echo looked")
    await shows(phone, /^looked$/m)
    expect(await screen(phone)).not.toMatch(/^where/m)
    // Each goes on in its own, and the other says so.
    await phone.goto(`${at}/open/#/agent/browser-linux~t1`)
    await until(() =>
      phone.evaluate(() =>
        document.body.innerText.includes("This terminal is in another browser of yours (linux)"),
      ),
    )
    if (process.env.SHOTS) await phone.screenshot({ path: `${process.env.SHOTS}/elsewhere.png` })

    // An agent opens one where its person last wrote to it, wherever they were since.
    const opensOne = (word: string) => does(word, [uses("start_terminal", {}), "It is open."])
    const writes = async (page: Page, agent: string, text: string) => {
      await page.goto(`${at}/open/#/agent/${agent}`)
      await page.waitForSelector("textarea[data-chat-draft]", { visible: true })
      await into(page)
      await page.keyboard.type(text)
      // Enter is another line on a phone.
      await press(page, "Send")
      if (newcomer) setTimeout(newcomer.resolve, 300)
      await until(async () => (await said(gus, agent)).includes(text))
      await stands(gus, agent, "done")
    }
    script("Good morning", ["Good morning."])
    const agent = await start(gus, "Good morning")
    await stands(gus, agent, "done")
    // What they write says where they are, also where the page's own word of that is late.
    hushed = "Chrome on Linux"
    await phone.click("body")
    // Nor is it on a page that was loaded just now, and has yet to hear which browser it is.
    newcomer = Promise.withResolvers<void>()
    await desk.goto("about:blank")
    await writes(desk, agent, "Good morning again")
    newcomer = undefined
    await until(async () => hushedOnce)
    hushed = undefined
    await phone.goto(`${at}/open/#/agents`)
    await phone.click("body")
    await Bun.sleep(500)
    opensOne("Open the first")
    await gus.tool("send_agent", { agent, text: "Open the first" })
    await until(async () => (await its()).length === 3, startMs)
    await stands(gus, agent, "done")
    expect(await its()).toEqual(["browser-iphone/t1", "browser-linux/t1", "browser-linux/t2"])
    expect(await said(gus, agent)).toMatch(/browser\W+Chrome on Linux/)

    // They wrote from the phone, and put it into a pocket: it comes at the desk, and the agent hears so.
    await writes(phone, agent, "Good morning from here")
    void phone
      .evaluate(() => {
        for (const until = Date.now() + 15_000; Date.now() < until;);
      })
      .catch(() => undefined)
    opensOne("Open the second")
    const began = Date.now()
    await gus.tool("send_agent", { agent, text: "Open the second" })
    await until(async () => (await its()).includes("browser-linux/t3"), 14_000)
    expect(Date.now() - began).toBeLessThan(12_000)
    await stands(gus, agent, "done")
    expect((await said(gus, agent)).match(/browser\W+Chrome on Linux/g)).toHaveLength(2)
    // The desk is closed, and what was there with it. The phone wakes, and is as it was.
    await desk.close()
    await until(async () => (await its()).join() === "browser-iphone/t1", 30_000)
    expect((await gus.tool("read_terminal", { address: "browser-linux/t1" })).text).toContain(
      "That terminal is in Throne in Chrome on Linux, and Throne isn't open there now.",
    )
  } catch (error) {
    if (process.env.SHOTS)
      for (const [name, from] of [
        ["a", browser],
        ["b", other],
      ] as const)
        for (const [n, page] of (await from.pages()).entries())
          await page
            .screenshot({ path: `${process.env.SHOTS}/two-${name}${n}.png` })
            .catch(() => undefined)
    throw error
  } finally {
    await other.close()
  }
}, 240_000)
