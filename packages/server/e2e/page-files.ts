import assert from "node:assert/strict"
import { cp, mkdir, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import type { System } from "./system.ts"

const font = resolve(
  import.meta.dir,
  "../../ui/public/fonts/JetBrainsMonoNerdFontMono-Regular.woff2",
)

/** Says "All loaded" once every kind of file the page names has arrived, else what did not. */
const checks = `
import { nested } from "./parts/nested.js"
const failed = []
const check = async (name, run) => {
  try { if (!(await run())) failed.push(name) } catch (error) { failed.push(name + ": " + error) }
}
await check("module", () => nested === "nested")
await check("classic script", () => window.classic === true)
await check("image", () => document.images[0].decode().then(() => true))
await check("stylesheet", () => getComputedStyle(document.body).marginTop === "7px")
await check("font", async () => (await document.fonts.load("16px Tide")).length === 1)
await check("fetch", async () => (await (await fetch("data/tide.json")).json()).high === true)
document.querySelector("h1").textContent = failed.length ? "Missing " + failed.join(", ") : "All loaded"
`

async function writeSite(folder: string, entry: string) {
  for (const dir of ["css", "js/parts", "data"]) await mkdir(join(folder, dir), { recursive: true })
  await cp(font, join(folder, "css/tide.woff2"))
  await writeFile(
    join(folder, "css/look.css"),
    "@font-face { font-family: Tide; src: url(tide.woff2) } body { margin-top: 7px }",
  )
  await writeFile(
    join(folder, "buoy.svg"),
    '<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><rect width="8" height="8"/></svg>',
  )
  await writeFile(join(folder, "js/classic.js"), "window.classic = true")
  await writeFile(join(folder, "js/parts/nested.js"), 'export const nested = "nested"')
  await writeFile(join(folder, "js/checks.js"), checks)
  await writeFile(join(folder, "data/tide.json"), '{ "high": true }')
  await writeFile(join(folder, ".env"), "PRIVATE=1")
  await writeFile(
    join(folder, entry),
    '<!doctype html><link rel="stylesheet" href="css/look.css"><h1>Waiting</h1><img src="buoy.svg"><script src="js/classic.js"></script><script type="module" src="js/checks.js"></script>',
  )
}

/**
 * Cloudflare Access as a browser meets it: a request without its cookie is refused before throne
 * sees it, but on the exempt path, which goes on to the Access listener with nothing to prove who
 * asks. One with the cookie reaches throne as the person.
 */
function accessDoor(s: System, access: string) {
  const refused: string[] = []
  const restored = Promise.withResolvers<void>()
  let attempts = 0
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 0,
    async fetch(request) {
      const { pathname, search } = new URL(request.url)
      const person = request.headers.get("cookie")?.includes("CF_Authorization=person") === true
      if (!person && !pathname.startsWith("/page-files/")) {
        refused.push(pathname)
        return new Response("sign in", { status: 401 })
      }
      // The version check succeeds while the frame gets a gateway error instead of HTML.
      if (pathname.startsWith("/page-files/") && pathname.endsWith("/index.html")) {
        if (++attempts === 1) return new Response(null, { status: 503 })
        await restored.promise
      }
      const headers = new Headers(request.headers)
      headers.delete("cookie")
      headers.set("accept-encoding", "identity")
      return fetch((person ? s.base : access) + pathname + search, {
        method: request.method,
        headers,
        redirect: "manual",
        ...(request.body ? { body: await request.arrayBuffer() } : {}),
      })
    },
  })
  return { server, refused, restore: restored.resolve, base: `http://127.0.0.1:${server.port}` }
}

/** Pages opened from files show whole through Cloudflare Access, and their token opens no more than them. */
export async function run(s: System, access: string, address: string) {
  const door = accessDoor(s, access)
  const context = await s.browser.createBrowserContext()
  try {
    const page = await context.newPage()
    page.setDefaultTimeout(15_000)
    await page.setCookie({
      name: "CF_Authorization",
      value: "person",
      url: door.base,
      httpOnly: true,
      sameSite: "Lax",
    })
    const site = join(s.home, "tide-site")
    await writeSite(site, "index.html")
    const single = join(s.home, "tide-files")
    await writeSite(single, "report.html")
    const said = (path: string): Promise<Array<string | null | undefined>> =>
      s.until(async () => {
        const frame = await (
          await page.$(".pane-page:not(.hidden) iframe.page-frame")
        )?.contentFrame()
        const text: Array<string | null | undefined> | undefined = await frame
          ?.evaluate(() => [location.pathname, document.querySelector("h1")?.textContent, origin])
          .catch(() => undefined)
        return text?.[1] && text[1] !== "Waiting" && text[0]?.endsWith(path) ? text : undefined
      }, `${path} to say what loaded`)

    await page.goto(`${door.base}/agent/${address}`, { waitUntil: "domcontentloaded" })
    await s.tool("open_page", { path: site, terminal: address })
    const notice = ".pane-page:not(.hidden) .page-missing"
    await page.waitForSelector(notice, { visible: true })
    assert.match(await page.$eval(notice, (node) => node.textContent ?? ""), /Trying again/)
    door.restore()
    const [at, text, origin] = await said("/index.html")
    await page.waitForSelector(notice, { hidden: true })
    await page.waitForSelector(".pane-page:not(.hidden) iframe.page-frame", { visible: true })
    assert.equal(text, "All loaded", door.refused.join("\n"))
    assert.equal(origin, "null")
    await s.tool("open_page", { path: join(single, "report.html"), terminal: address })
    assert.equal((await said("/report.html"))[1], "All loaded", door.refused.join("\n"))
    assert.deepEqual(
      door.refused.filter((path) => path.includes("/~")),
      [],
    )

    // What the token opens without a login: GETs of its own page's files, and nothing else.
    const status = async (path: string, init: RequestInit = {}) =>
      (await fetch(access + path, { headers: { origin: "null" }, ...init })).status
    const folder = at!.slice(0, at!.lastIndexOf("/"))
    const [, , owner, id, token] = folder.split("/")
    const as = (dest: string) => ({ headers: { origin: "null", "sec-fetch-dest": dest } })
    assert.equal(await status(`${folder}/buoy.svg`, as("image")), 200)
    // Sent to somebody else, a picture that can hold a form is no page on throne's address.
    for (const dest of ["document", "iframe", "embed", "object"])
      assert.equal(await status(`${folder}/buoy.svg`, as(dest)), 403)
    assert.equal(await status(`${folder}/buoy.svg`), 403)
    assert.equal(await status(`${folder}/buoy.svg`, { method: "POST" }), 403)
    assert.equal(await status(`${folder}/missing.svg`), 404)
    assert.equal(await status(`${folder}/.env`), 404)
    // What the person saved in the page stays theirs: the token alone opens no document, which
    // carries it, and a page shown without it could save over it.
    await s.api(`pages/${owner}/${id}/state`, {
      op: "set",
      scope: "mine",
      key: "ls:draft",
      value: "kept-draft",
    })
    const shown = async (base: string) => (await fetch(`${base}${folder}/index.html`)).text()
    assert.match(await shown(s.base), /kept-draft/)
    assert.equal(await status(`${folder}/index.html`), 403)
    // A part of its HTML that the page itself reads is no page.
    const read = await fetch(`${access}${folder}/index.html`, {
      headers: { "sec-fetch-dest": "empty", "sec-fetch-mode": "cors" },
    })
    assert.equal(read.status, 200)
    assert.doesNotMatch(await read.text(), /kept-draft|__throne/)
    assert.doesNotMatch(await shown(access), /kept-draft|__throne/)
    assert.equal(await status(`${folder}/..%2ftide-files%2fbuoy.svg`), 403)
    assert.equal(await status(`/page-files/${owner}/${id}/~${"0".repeat(64)}/buoy.svg`), 403)
    assert.equal(await status(`/page-files/${owner}/ffffffffffff/${token}/buoy.svg`), 403)
    assert.equal(await status(`/page-files/${owner}/${id}`), 403)
    assert.equal(await status(`/api/pages/${owner}/${id}/${token}/buoy.svg`), 403)
    assert.equal(await status(`/api/pages/${owner}/${id}`, { method: "HEAD" }), 403)
    assert.equal(await status(`/api/fleet?/page-files/${owner}/${id}/${token}/buoy.svg`), 403)
  } finally {
    door.restore()
    await context.close()
    await door.server.stop(true)
  }
}
