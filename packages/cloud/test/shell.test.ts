// The shell in the person's browser, in a real Chrome over a cloud machine: an agent and its person
// are at the same terminals, by throne's own tools and its own terminal face.
import { afterAll, beforeAll, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { join } from "node:path"
import puppeteer, { type Browser, type Page } from "puppeteer-core"
import { shellFiles } from "../scripts/shell.ts"
import { allow, answer, lines, said, stands, start, tool, until, uses } from "./agent.ts"
import { as, base, printed, useMachines } from "./running.ts"
import { requests, script, type Step, textOf, vars } from "./outside.ts"

const whose = "account-ann-1"
let built = ""
let profile = ""
let browser: Browser

/** How often a page has offered its shell. */
let joined = 0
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
/** The site: its page, the shell's files, and the rest by the account's own door. */
const site = Bun.serve<Peer>({
  hostname: "127.0.0.1",
  port: 0,
  idleTimeout: 0,
  async fetch(request, server) {
    const { pathname, search } = new URL(request.url)
    const who = signedIn(request)
    if (pathname.startsWith("/ws/"))
      return server.upgrade(request, {
        data: { to: `${base.replace("http", "ws")}${pathname}${search}`, who, early: [] },
      })
        ? undefined
        : new Response(null)
    if (/^\/api\//.test(pathname)) {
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
    const file = Bun.file(join(built, pathname))
    if (pathname === "/" || !(await file.exists()))
      return new Response(Bun.file(join(built, "index.html")))
    const range = /^bytes=(\d+)-(\d*)$/.exec(request.headers.get("range") ?? "")
    if (!range) return new Response(file, { headers: { "accept-ranges": "bytes" } })
    const from = Number(range[1])
    const to = Math.min(range[2] ? Number(range[2]) : file.size - 1, file.size - 1)
    return new Response(file.slice(from, to + 1), {
      status: 206,
      headers: { "content-range": `bytes ${from}-${to}/${file.size}`, "accept-ranges": "bytes" },
    })
  },
  websocket: {
    open(socket) {
      const peer = new WebSocket(socket.data.to, { headers: socket.data.who } as never)
      peer.binaryType = "arraybuffer"
      peer.addEventListener("open", () => {
        if (socket.data.to.includes("/ws/shell")) joined++
        for (const one of socket.data.early.splice(0)) peer.send(one as string)
      })
      peer.addEventListener("message", ({ data }) => void socket.send(data as string))
      peer.addEventListener("close", ({ code }) => socket.close(code >= 4000 ? code : 1000))
      socket.data.peer = peer
    },
    message({ data }, message) {
      if (data.peer?.readyState === WebSocket.OPEN) data.peer.send(message as string)
      else data.early.push(message)
    },
    close: (socket) => socket.data.peer?.close(),
  },
})
/** What is behind every public address that the shell reaches. */
const heard: string[] = []
const tcp = Bun.listen<{ said: string }>({
  hostname: "127.0.0.1",
  port: 0,
  socket: {
    open: (socket) => void (socket.data = { said: "" }),
    data: (socket, bytes) => {
      socket.data.said += bytes.toString()
      if (!socket.data.said.includes("\r\n\r\n")) return
      heard.push(socket.data.said)
      const big = socket.data.said.includes("/big")
      const body = big ? "x".repeat(700_000) : "high tide at noon\n"
      socket.write(
        `HTTP/1.1 200 OK\r\ncontent-length: ${body.length}\r\nconnection: close\r\n\r\n${body}`,
      )
      if (!big) socket.end()
    },
  },
})

useMachines({
  ...vars,
  SITE: `http://127.0.0.1:${site.port}`,
  SHELL: "/shell/1/",
  SHELL_NET: JSON.stringify({ lines: 2, bytes: 3_000_000 }),
  TCP: String(tcp.port),
})
beforeAll(async () => {
  built = mkdtempSync(join(tmpdir(), "throne-shell-page-"))
  profile = mkdtempSync(join(tmpdir(), "throne-shell-chrome-"))
  const vite = Bun.spawn(["bunx", "vite", "build", "--outDir", built], {
    cwd: join(import.meta.dir, "../../ui"),
    stdout: "ignore",
    stderr: "pipe",
  })
  if ((await vite.exited) !== 0) throw new Error(await new Response(vite.stderr).text())
  await shellFiles(join(built, "shell"))
  const [executablePath] = new Bun.Glob("chrome-headless-shell/*/*/chrome-headless-shell").scanSync(
    { cwd: join(homedir(), "browsers"), absolute: true },
  )
  if (!executablePath) throw new Error("Missing sandbox Chrome; run bun run setup")
  browser = await puppeteer.launch({
    executablePath,
    userDataDir: profile,
    args: ["--no-sandbox"],
    defaultViewport: { width: 1300, height: 850 },
  })
}, 120_000)
afterAll(async () => {
  await browser?.close()
  void site.stop(true)
  tcp.stop(true)
  for (const one of [built, profile]) rmSync(one, { recursive: true, force: true })
})

const ann = as(whose, true)
const wrong: string[] = []
const opened = async (path = "/agents"): Promise<Page> => {
  const page = await browser.newPage()
  page.on("pageerror", (error) => wrong.push(String(error)))
  if (process.env.SAY) page.on("console", (one) => console.log("page:", one.text().slice(0, 300)))
  await page.goto(`http://127.0.0.1:${site.port}${path}`)
  return page
}
/** What the terminal on screen shows. */
const screen = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll(".xterm-rows > div")].map((one) => one.textContent).join("\n"),
  )
const shows = (page: Page, what: RegExp, ms = 30_000) =>
  until(async () => {
    const now = await screen(page)
    return what.test(now) && now
  }, ms).catch(async () => {
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/stuck.png` })
    throw new Error(
      `the screen never showed ${what}:\n${await screen(page)}\n${await page.evaluate(() => document.body.innerText)}`,
    )
  })
const terminals = async (who = ann) =>
  (await who.ask("GET", "/api/fleet")).body.terminals.filter((one: any) =>
    one.address.startsWith("browser/"),
  )
const type = async (page: Page, line: string) => {
  await page.click(".xterm-screen")
  await page.keyboard.type(line)
  await page.keyboard.press("Enter")
}

/** What the model does, step by step, with the terminal that it has by then. */
const does = (word: string, steps: ReadonlyArray<Step | ((terminal: string) => Step)>) =>
  script(word, (asked) => {
    const n = asked.body.messages.filter((one) => one.role === "assistant").length
    const step = steps[n]!
    return typeof step === "function"
      ? step([...textOf(asked).matchAll(/browser\/t\w+/g)].at(-1)?.[0] ?? "none")
      : step
  })

test("with no page open the tools say where the shell is", async () => {
  const { isError, text } = await ann.tool("start_terminal", {})
  expect(isError).toBe(true)
  expect(text).toBe(
    "The shell runs in the person's own browser, and needs Throne open there. No page has it open now.",
  )
})

let address = ""
test("an agent opens a terminal, types in it and reads it; the person is in the same one", async () => {
  const page = await opened()
  await until(async () => joined > 0)
  does("look around", [
    uses("start_terminal", {}),
    (at) => uses("send_terminal", { address: at, text: "echo $((40+2)) > n; cat n; uname -m" }),
    (at) => uses("read_terminal", { address: at }),
    "It is an arm64 machine.",
  ])
  const agent = await start(ann, "look around")
  // Each is asked about, with all that it types.
  expect((await stands(ann, agent, "blocked")).status.permission.title).toContain("start_terminal")
  await answer(ann, agent, true)
  const typing = await stands(ann, agent, "blocked")
  expect(typing.status.permission.title).toContain("send_terminal")
  expect(typing.status.permission.body).toContain("echo $((40+2)) > n; cat n; uname -m")
  const [terminal] = await terminals()
  address = terminal.address
  expect(terminal.labels).toMatchObject({ "throne.kind": "terminal", "throne.parent": agent })
  // The person has it open, as a tab beside the agent.
  await page.goto(`http://127.0.0.1:${site.port}/agent/${agent}`)
  await shows(page, /⇒/)
  await answer(ann, agent, true)
  await shows(page, /^42$[^]*aarch64/m)
  await stands(ann, agent, "done")
  expect(await said(ann, agent)).toContain("aarch64")

  // What the person types is there for the agent, and is nobody's word but the screen's.
  await type(page, "echo typed by hand")
  await shows(page, /^typed by hand$/m)
  expect((await tool(ann, "read_terminal", { address })).text).toMatch(/^typed by hand$/m)
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/desk.png` })
  await page.close()
}, 120_000)
