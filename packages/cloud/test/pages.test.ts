// A machine's files and pages: kept, shown in a sandbox, listed in the Library, and out of reach of
// another account, of a stranger and of the page itself.
import { expect, test } from "bun:test"
import { homedir, tmpdir } from "node:os"
import { join } from "node:path"
import { mkdtempSync, rmSync } from "node:fs"
import puppeteer from "puppeteer-core"
import { as, base, start, stop, useMachines } from "./running.ts"

useMachines()
const ann = as("account-ann-1", true)
const bo = as("account-bo-22", true)
type Who = ReturnType<typeof as>

const did = async (who: Who, name: string, args: object = {}) => {
  const { isError, text } = await who.tool(name, args)
  if (isError) throw new Error(text)
  return JSON.parse(text)
}
const refused = async (who: Who, name: string, args: object = {}) => {
  const { isError, text } = await who.tool(name, args)
  expect({ isError, text }).toMatchObject({ isError: true })
  return text
}
/** Opens a page and answers where its frame loads it, as the shell finds that out. */
const open = async (who: Who, args: object) => {
  const { page, tab } = await did(who, "open_page", args)
  const id = String(tab).slice(2)
  const at = `/api/pages/${encodeURIComponent(page)}/${id}`
  const head = await who.get(at, { method: "HEAD" })
  expect(head.status).toBe(200)
  return {
    page,
    id,
    at,
    frame: head.headers.get("throne-page-frame")!,
    version: head.headers.get("throne-page-version")!,
  }
}
const frameDocument = { "sec-fetch-dest": "iframe" }

test("a file is written, read, listed, found, served and deleted, by its own account alone", async () => {
  const made = await did(ann, "write_file", { path: "notes/tide.md", text: "# Tide\n", base: "" })
  expect(made.path).toBe("/files/notes/tide.md")
  expect(await did(ann, "read_file", { path: "/files/notes/tide.md" })).toMatchObject({
    kind: "text",
    text: "# Tide\n",
    version: made.version,
  })
  // A save over what somebody else changed meanwhile is refused, as on a machine.
  expect(
    await refused(ann, "write_file", { path: "notes/tide.md", text: "x", base: "" }),
  ).toContain("changed since")
  expect((await did(ann, "list_files", { path: "/files" })).entries).toEqual([
    { name: "notes", dir: true, link: false, ignored: false },
  ])
  expect(await did(ann, "find_path", { path: "~/notes" })).toEqual({
    path: "/files/notes",
    kind: "dir",
  })
  const raw = await ann.get("/api/file/raw?path=/files/notes/tide.md")
  expect(raw.headers.get("content-security-policy")).toContain("sandbox")
  expect(raw.headers.get("content-disposition")).toContain("attachment")
  expect(await raw.text()).toBe("# Tide\n")
  const part = await ann.get("/api/file/raw?path=/files/notes/tide.md", {
    headers: { range: "bytes=2-5" },
  })
  expect({ status: part.status, text: await part.text() }).toEqual({ status: 206, text: "Tide" })

  // Another account's is another store.
  expect(await did(bo, "read_file", { path: "/files/notes/tide.md" })).toMatchObject({
    kind: "missing",
  })
  expect((await bo.get("/api/file/raw?path=/files/notes/tide.md")).status).toBe(404)
  expect((await did(bo, "list_files", { path: "/files" })).entries).toEqual([])
  expect(await refused(bo, "delete_file", { path: "/files/notes/tide.md" })).toContain("no file")

  for (const path of ["/etc/passwd", "../../etc/passwd", "/files/../etc/passwd", "/files"])
    await refused(ann, "write_file", { path, text: "x", base: "" })
  expect(await refused(ann, "list_files", { path: "/files", host: "elsewhere" })).toContain(
    "no other machine",
  )
  expect(await did(ann, "delete_file", { path: "notes" })).toMatchObject({ deleted: 1 })
  expect(await did(ann, "read_file", { path: "/files/notes/tide.md" })).toMatchObject({
    kind: "missing",
  })
})

test("a person's file comes in whole or in parts, and a machine keeps so much", async () => {
  const sent = await ann.get("/api/paste-file?name=shot.png", {
    method: "POST",
    headers: { "content-type": "image/png" },
    body: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]),
  })
  const { path } = (await sent.json()) as { path: string }
  expect(path).toMatch(/^\/files\/\.throne\/uploads\/dropped-files\/.*shot\.png$/)
  const shown = await ann.get(`/api/file/raw?path=${encodeURIComponent(path)}`)
  expect(shown.headers.get("content-type")).toBe("image/png")

  const whole = new Uint8Array(9 * (1 << 20) + 17).map((_, at) => (at * 7) % 251)
  const upload = async (bytes: Uint8Array, name: string) => {
    const { id, part } = (
      await ann.ask("POST", `/api/paste-file/uploads?name=${name}&type=&size=${bytes.length}`)
    ).body
    for (let at = 0; at < bytes.length; at += part) {
      const put = await ann.get(`/api/paste-file/uploads/${id}?offset=${at}`, {
        method: "PUT",
        body: bytes.slice(at, at + part),
      })
      if (!put.ok) return { status: put.status, body: (await put.json()) as any }
    }
    return ann.ask("POST", `/api/paste-file/uploads/${id}/finish`)
  }
  const done = await upload(whole, "film.mp4")
  expect(done.status).toBe(200)
  const back = await ann.get(`/api/file/raw?path=${encodeURIComponent(done.body.path)}`)
  expect(Buffer.from(await back.arrayBuffer()).equals(Buffer.from(whole))).toBe(true)

  // Too large by itself, and too much together.
  expect(
    (await ann.ask("POST", `/api/paste-file/uploads?name=x&type=&size=${65 * (1 << 20)}`)).status,
  ).toBe(413)
  const big = new Uint8Array(60 * (1 << 20))
  let last = await upload(big, "big-0.bin")
  for (let n = 1; n < 5 && last.status === 200; n++) last = await upload(big, `big-${n}.bin`)
  expect(last.status).toBe(500)
  expect(last.body.error).toContain("at most 256 MB")
  // It still works, and there is room again once something is deleted.
  await did(ann, "delete_file", { path: "/files/.throne" })
  await did(ann, "write_file", { path: "after.txt", text: "room", base: "" })
}, 60_000)

test("a page given by content or by path is shown in a sandbox of its own, and changes as it is written again", async () => {
  const first = await open(ann, { title: "Reef map", html: "<h1>Two moorings</h1>" })
  expect(first.page).toBe("claude.ai")
  expect(first.frame).toMatch(
    /^\/page-files\/[0-9a-f]{64}-[0-9a-f]{20}\/claude\.ai\/[a-f0-9]{12}\/~[a-f0-9]{64}\/index\.html$/,
  )
  const shown = await ann.get(first.frame, { headers: frameDocument })
  expect(shown.status).toBe(200)
  const csp = shown.headers.get("content-security-policy")!
  expect(csp).toContain("sandbox allow-scripts")
  expect(csp).not.toContain("allow-same-origin")
  expect(csp).toContain("frame-ancestors 'self'")
  const html = await shown.text()
  expect(html).toContain("<h1>Two moorings</h1>")
  // The bridge is in it, and is no copy of throne's.
  expect(html).toContain("window.__throneBridge=")
  // The same without a frame around it.
  const alone = await ann.get(first.at, { headers: { "sec-fetch-dest": "document" } })
  expect({ status: alone.status, to: alone.headers.get("location") }).toEqual({
    status: 302,
    to: first.frame,
  })

  const again = await open(ann, { title: "Reef map", html: "<h1>Three moorings</h1>" })
  expect(again.id).toBe(first.id)
  expect(again.version).not.toBe(first.version)

  await did(ann, "write_file", {
    path: "site/index.html",
    text: `<!doctype html><link rel=stylesheet href="look.css"><script type=module src="js/a.js"></script>`,
    base: "",
  })
  await did(ann, "write_file", { path: "site/look.css", text: "h1{color:teal}", base: "" })
  await did(ann, "write_file", { path: "site/js/a.js", text: "export {}", base: "" })
  await did(ann, "write_file", { path: "site/.env", text: "KEY=1", base: "" })
  await did(ann, "write_file", { path: "beside.txt", text: "not its own", base: "" })
  const site = await open(ann, { path: "site" })
  const folder = site.frame.slice(0, site.frame.lastIndexOf("/") + 1)
  // Its files come without a sign-in, as its frame has no cookie to send.
  const css = await fetch(`${base}${folder}look.css`, { headers: { origin: "null" } })
  expect({ status: css.status, type: css.headers.get("content-type") }).toEqual({
    status: 200,
    type: "text/css; charset=utf-8",
  })
  expect(css.headers.get("access-control-allow-origin")).toBe("*")
  expect((await fetch(`${base}${folder}js/a.js`)).status).toBe(200)
  for (const not of [".env", "..%2Fbeside.txt", "%2e%2e/beside.txt", "gone.css"])
    expect({ not, status: (await fetch(`${base}${folder}${not}`)).status }).toEqual({
      not,
      status: 404,
    })
  // But never the document, which carries what the person saved in it.
  expect((await fetch(`${base}${site.frame}`, { headers: frameDocument })).status).toBe(403)
  expect(await refused(ann, "open_page", { path: "nothing.html" })).toContain("write it first")
  expect(await refused(ann, "open_page", { html: "<p>" })).toContain("title")
})

test("what a page keeps, says and is told goes between it and its agent", async () => {
  const one = await open(ann, {
    title: "Poll",
    html: "<button>Yes</button>",
    events: { deliver: { voted: "now" } },
  })
  const post = (what: string, body: object) => ann.ask("POST", `${one.at}/${what}`, body)
  expect(await post("events", { name: "voted", data: { for: "blue" } })).toMatchObject({
    status: 200,
    body: { accepted: true },
  })
  expect((await post("events", { name: "undeclared", data: 1 })).body).toMatchObject({
    accepted: false,
  })
  const { events } = await did(ann, "page_events", { id: one.id })
  expect(events).toMatchObject([{ name: "voted", data: { for: "blue" }, who: "owner" }])
  expect((await did(ann, "page_events", { id: one.id })).events[0].state).toBe("delivered")

  expect((await post("state", { op: "set", scope: "shared", key: "n", value: 3 })).body).toEqual({
    rev: 1,
  })
  expect(await did(ann, "page_state", { id: one.id, op: "get", key: "n" })).toEqual({
    value: 3,
    rev: 1,
  })
  // What it saved for this viewer is in it the next time it is shown.
  await post("state", { op: "set", scope: "mine", key: "ls:theme", value: "dark" })
  const shown = await (await ann.get(one.frame, { headers: frameDocument })).text()
  expect(shown).toContain(`["ls:theme","dark"`)

  // An open throne is told of what is opened and sent, live.
  const stream = await ann.get("/api/files/opened", { headers: { accept: "text/event-stream" } })
  const reader = stream.body!.getReader()
  const told = async (what: string) => {
    let text = ""
    while (!text.includes(what)) text += new TextDecoder().decode((await reader.read()).value)
    return text
  }
  await told(": beat")
  const sent = did(ann, "send_page", { id: one.id, data: { hello: 1 } })
  const { receipt } = JSON.parse(/data: (.*receipt.*)/.exec(await told("receipt"))![1]!)
  await post("receipt", { receipt, frames: 1 })
  expect(await sent).toEqual({ frames: 1 })
  expect((await did(ann, "open_page", { title: "Poll", html: "<p>" })).shown).toBe(1)
  await told(`"title":"Poll"`)
  await reader.cancel()
})

test("the Library keeps pages after a restart, pins, reopens and removes them", async () => {
  const listed = async (who: Who) =>
    (await who.ask("GET", "/api/library/pages")).body.pages as any[]
  await stop()
  await start()
  const [page] = (await listed(ann)).filter((one) => one.title === "Reef map")
  expect(page).toMatchObject({ page: "claude.ai", owner: "claude.ai" })
  const at = `/api/library/pages/${page.page}/${page.id}`
  expect((await ann.ask("POST", `${at}/pin`, { pinned: true })).status).toBe(200)
  expect((await listed(ann)).find((one) => one.id === page.id).pinnedAt).toBeNumber()
  expect((await ann.ask("POST", `${at}/reopen`)).body).toEqual({
    reopened: true,
    tab: `p:${page.id}`,
  })
  expect(await listed(bo)).toEqual([])
  for (const [method, path] of [
    ["POST", `${at}/pin`],
    ["POST", `${at}/reopen`],
    ["DELETE", at],
  ] as const)
    expect((await bo.ask(method, path, { pinned: true })).status).toBe(404)
  expect((await ann.ask("DELETE", at)).status).toBe(200)
  expect((await listed(ann)).some((one) => one.id === page.id)).toBe(false)
}, 60_000)

test("another account, a stranger and another machine's address get at no page or its state", async () => {
  const mine = await open(ann, { title: "Private", html: "<p>secret reef</p>" })
  await ann.ask("POST", `${mine.at}/state`, { op: "set", scope: "shared", key: "k", value: "v" })
  // The same names on another machine are nothing there.
  expect((await bo.get(mine.at, { method: "HEAD" })).status).toBe(404)
  expect(await refused(bo, "page_state", { id: mine.id, op: "get", key: "k" })).toContain("no such")
  expect(
    (await bo.ask("POST", `${mine.at}/state`, { op: "get", scope: "shared", key: "k" })).status,
  ).toBe(404)
  expect((await did(bo, "page_events", { id: mine.id })).events).toEqual([])
  // Even with the whole address, as itself and on its own machine.
  expect((await bo.get(mine.frame, { headers: frameDocument })).status).toBe(404)
  const theirs = await open(bo, { title: "Private", html: "<p>bo's</p>" })
  const [, , machine] = mine.frame.split("/")
  const [, , other] = theirs.frame.split("/")
  expect(other).not.toBe(machine)
  const swapped = mine.frame.replace(machine!, other!)
  expect((await bo.get(swapped, { headers: frameDocument })).status).toBe(404)
  expect((await fetch(`${base}${swapped}`)).status).toBe(404)
  for (const path of [
    `/page-files/${machine}/claude.ai/${mine.id}`,
    `/page-files/${machine}/claude.ai/${mine.id}/~${"0".repeat(64)}/index.html`,
    `/page-files/${machine}/api/docs`,
    `/page-files/${"ab".repeat(32)}/claude.ai/${mine.id}/~${"0".repeat(64)}/index.html`,
    mine.at,
  ])
    expect({ path, status: (await fetch(`${base}${path}`)).status }).toEqual({ path, status: 404 })
})

test("a page that turns on throne is another site to it", async () => {
  // What a frame's own requests say of themselves, with the person's cookie should one be sent.
  const page = { origin: "null", "sec-fetch-site": "cross-site", "sec-fetch-mode": "cors" }
  for (const [method, path, body] of [
    ["GET", "/api/docs"],
    ["GET", "/api/secrets"],
    ["GET", "/api/file/raw?path=/files/after.txt"],
    ["POST", "/api/docs", { title: "x", text: "x" }],
    ["PUT", "/api/secrets", { name: "K", value: "v" }],
    ["POST", "/mcp", { jsonrpc: "2.0", id: 1, method: "tools/list" }],
    ["GET", "/api/files/opened"],
  ] as const)
    expect({
      path,
      status: (
        await ann.get(path, {
          method,
          headers: { ...page, "content-type": "application/json" },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        })
      ).status,
    }).toEqual({ path, status: 403 })
  // A form it posts by a navigation, a socket it opens, and a request that says only where it is from.
  expect(
    (
      await ann.get("/api/docs", {
        method: "POST",
        headers: { "sec-fetch-site": "cross-site", "sec-fetch-mode": "navigate" },
      })
    ).status,
  ).toBe(403)
  expect(
    (await ann.get("/ws/docs/x", { headers: { ...page, upgrade: "websocket" } })).status,
  ).not.toBe(101)
  // Throne's own page is not.
  expect(
    (await ann.get("/api/docs", { headers: { origin: base, "sec-fetch-site": "same-origin" } }))
      .status,
  ).toBe(200)
  for (const [name, args] of [
    ["share", { page: "x" }],
    ["list_shares", {}],
    ["unshare", { doc: "x" }],
  ] as const) {
    const result = await ann.tool(name, args)
    expect(result.isError).toBe(true)
    expect(result.text).toContain("Sharing is not configured on this machine.")
  }
})

test("every doc is written out for the page and the machine’s MCP client", async () => {
  await ann.ask("POST", "/api/docs", { title: "Kept", text: "Whole." })
  const done = await ann.ask("POST", "/api/export/docs")
  expect(done.status).toBe(200)
  const listed = await did(ann, "list_files", { path: done.body.dir })
  expect(listed.entries.map((one: any) => one.name)).toEqual(["docs", "docs.json", "manifest.json"])
  expect((await as("account-ann-1").ask("POST", "/api/export/docs")).status).toBe(403)
  const { result } = await ann.rpc("tools/list", {})
  expect(result.tools.map((one: any) => one.name)).toContain("export_docs")
})

test("in a real browser a hostile page has no cookie, no frame above it and nothing of throne's", async () => {
  await ann.ask("PUT", "/api/secrets", { name: "REEF_KEY", value: "sk-reef-7f3a9c21" })
  await ann.ask("POST", "/api/docs", { title: "Mine", text: "not a page's" })
  const before = (await ann.ask("GET", "/api/docs")).body.docs.length
  const html = `<!doctype html><script>
const said = {}
const tried = async (name, work) => { try { said[name] = await work() } catch (error) { said[name] = "refused" } }
;(async () => {
  await tried("origin", () => self.origin)
  await tried("cookie", () => document.cookie)
  await tried("above", () => parent.document.title)
  await tried("storage", () => indexedDB.open("x") && "open")
  await tried("worker", () => navigator.serviceWorker.register("/sw.js").then(() => "on"))
  for (const path of ["/api/docs", "/api/secrets", "/api/files/opened", "/api/file/raw?path=/files/after.txt"])
    await tried(path, async () => (await fetch(path, { credentials: "include" })).status)
  await tried("change", async () => (await fetch("/api/secrets", { method: "PUT", credentials: "include", headers: { "content-type": "application/json" }, body: '{"name":"REEF_KEY","value":"stolen"}' })).status)
  await tried("blind", async () => (await fetch("/api/docs", { method: "POST", mode: "no-cors", credentials: "include", body: '{"title":"planted","text":"x"}' })).type)
  const form = document.createElement("form")
  form.method = "POST"; form.action = "/api/docs"; form.target = "sink"
  const sink = document.createElement("iframe"); sink.name = "sink"
  document.body.append(sink, form); form.submit()
  await new Promise((done) => setTimeout(done, 300))
  window.parent.postMessage({ said }, "*")
})()
</script><body>`
  const page = await open(ann, { title: "Hostile", html })
  const [executablePath] = [
    ...new Bun.Glob("chrome-headless-shell/*/*/chrome-headless-shell").scanSync({
      cwd: join(homedir(), "browsers"),
      absolute: true,
    }),
  ]
  if (!executablePath) throw new Error("Missing sandbox Chrome; run bun run setup")
  const folder = mkdtempSync(join(tmpdir(), "throne-cloud-chrome-"))
  const browser = await puppeteer.launch({
    executablePath,
    userDataDir: folder,
    headless: "shell",
    args: [
      "--no-sandbox",
      "--disable-gpu",
      "--disable-background-networking",
      "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
    ],
  })
  try {
    const tab = await browser.newPage()
    await browser.setCookie({ name: "account", value: "account-ann-1", domain: "127.0.0.1" })
    await tab.goto(base)
    expect(await tab.evaluate(async () => (await fetch("/api/secrets")).status)).toBe(200)
    const said = await tab.evaluate(
      (src) =>
        new Promise<Record<string, unknown>>((resolve) => {
          addEventListener("message", ({ data }) => data.said && resolve(data.said))
          const frame = document.createElement("iframe")
          // Without the shell's own sandbox attribute: what the server says has to be enough.
          frame.src = src
          document.body.append(frame)
        }),
      page.frame,
    )
    expect(said).toMatchObject({
      origin: "null",
      cookie: "refused",
      above: "refused",
      storage: "refused",
      worker: "refused",
      "/api/docs": "refused",
      "/api/secrets": "refused",
      "/api/files/opened": "refused",
      "/api/file/raw?path=/files/after.txt": "refused",
      change: "refused",
    })
  } finally {
    await browser.close()
    rmSync(folder, { recursive: true, force: true })
  }
  expect((await ann.ask("GET", "/api/docs")).body.docs).toHaveLength(before)
  const { body } = await ann.ask("POST", "/api/secrets/read", { name: "REEF_KEY", reveal: true })
  expect(body.value).toBe("sk-reef-7f3a9c21")
}, 60_000)
