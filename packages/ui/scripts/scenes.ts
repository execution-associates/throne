// `bun run scenes`: throne itself at work, for the site's landing page to play (its `bun run
// look:sync` takes them). Throne's own page is opened on the made-up fleet of scenes/world.ts, once
// for each moment of each scene, and what it draws is kept: the first moment's HTML, what each later
// one changes, and the rules of throne's stylesheet that they use. So the landing shows throne's own
// components, and a change to those reaches it at the next run; nothing there is drawn by hand.
// Runs in the sandbox, whose headless Chrome does the drawing. Writes .dev/scenes/<name>.{html,css,json}.
import { mkdir, rm } from "node:fs/promises"
import { homedir } from "node:os"
import { join, resolve } from "node:path"
import puppeteer, { type Page } from "puppeteer-core"
import { edits } from "./scenes/edits.ts"
import { grab } from "./scenes/grab.ts"
import {
  assistant,
  chat,
  connections,
  desk,
  type Frame,
  now,
  phone,
} from "./scenes/world.ts"

const ui = resolve(import.meta.dirname, "..")
const out = resolve(ui, "../../.dev/scenes")
const pictures = process.argv.includes("--pictures")

/**
 * Each scene's moments and the part of throne that is kept. Its HTML is the same at every width, so
 * a scene that is wide on a desk is throne's phone layout on a phone, by the other sheet.
 */
type Width = keyof typeof widths
const widths = { wide: [1180, 640], narrow: [390, 700] } as const
const scenes = {
  desk: { frames: desk, first: "ask", at: ["wide", "narrow"], root: ".app" },
  phone: { frames: phone, first: "ask", at: ["narrow"], root: ".app" },
  assistant: { frames: assistant, first: "leads", at: ["wide", "narrow"], root: ".app" },
  chat: { frames: chat, first: "claude", at: ["narrow"], root: ".chat-view" },
  connections: { frames: connections, first: "signin", at: ["narrow", "wide"], root: ".app" },
} as const satisfies Record<
  string,
  { frames: Record<string, Frame>; first: string; at: ReadonlyArray<Width>; root: string }
>

let frame: Frame = desk.ask!
const stream = (text: string) =>
  new Response(new ReadableStream({ start: (to) => to.enqueue(new TextEncoder().encode(text)) }), {
    headers: { "content-type": "text/event-stream" },
  })
/** What throne's server would say of the frame's fleet; anything else it asks is not set up here. */
const answers: Record<string, () => unknown> = {
  "/api/agent-asks": () => ({ asks: frame.asks ?? [] }),
  "/api/chat/asks": () => ({ asks: [] }),
  "/api/bots": () => ({ bots: [] }),
  "/api/seen": () => ({ seen: {} }),
  "/api/pins": () => ({ pins: [] }),
  "/api/projects": () => ({ projects: [] }),
  "/api/gateway/servers": () => ({ servers: frame.apps ?? [] }),
  "/api/parked": () => ({ parked: [] }),
  "/api/machines": () => ({ machines: [] }),
  "/api/usage": () => ({ providers: [], host: { cpu: 31, ram: 42, disk: 18 } }),
  "/api/ui-state": () => ({
    folded: { bots: true },
    agentOrder: "priority",
    newAgentView: "chat",
    agentView: { t4: "chat" },
  }),
  "/api/terminals/t4/transcript": () => ({
    records: frame.transcript ?? [],
    cursor: "end",
    older: null,
  }),
}
const server = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  idleTimeout: 0,
  async fetch(request) {
    const { pathname, searchParams } = new URL(request.url)
    if (pathname === "/api/fleet") return stream(`data: ${JSON.stringify(frame.fleet)}\n\n`)
    if (pathname === "/api/chat/stream") return stream('event: hello\ndata: {"rev":0}\n\n')
    if (pathname.startsWith("/api/")) {
      if (searchParams.get("state") === "closed") return Response.json({ asks: [] })
      if (pathname.endsWith("/transcript") && searchParams.has("after"))
        return Response.json({ records: [], cursor: "end" })
      const answer = answers[pathname]
      return answer ? Response.json(answer()) : new Response("{}", { status: 404 })
    }
    return new Response(
      Bun.file(join(ui, "dist", /\.\w+$/.test(pathname) ? pathname : "index.html")),
    )
  },
})

const [executablePath] = [
  ...new Bun.Glob("chrome-headless-shell/*/*/chrome-headless-shell").scanSync({
    cwd: join(homedir(), "browsers"),
    absolute: true,
  }),
]
const browser = await puppeteer.launch({
  executablePath: executablePath!,
  args: [
    "--no-sandbox",
    "--use-angle=swiftshader",
    "--enable-unsafe-swiftshader",
    "--force-prefers-reduced-motion",
  ],
})

const open = async (one: Frame, [width, height]: readonly [number, number], light: boolean) => {
  frame = one
  const page = await browser.newPage()
  await page.emulateMediaFeatures([
    { name: "prefers-color-scheme", value: light ? "light" : "dark" },
  ])
  await page.setViewport({ width, height })
  await page.evaluateOnNewDocument((then) => {
    const real = Date.now
    const from = real()
    Date.now = () => then + real() - from
  }, now)
  await page.goto(`http://127.0.0.1:${server.port}${one.route ?? "/now"}`)
  await page.waitForSelector(
    one.ready ?? (one.transcript ? ".chat-text, .chat-turn, .prose" : ".list-panel"),
    { timeout: 10_000 },
  )
  await Bun.sleep(700)
  if (one.without !== undefined)
    await page.evaluate((heading) => {
      for (const one of document.querySelectorAll("h3"))
        if (one.textContent === heading) one.parentElement!.remove()
    }, one.without)
  return page
}
const shoot = async (page: Page, name: string) => {
  if (pictures) await page.screenshot({ path: `${out}/${name}.png` as `${string}.png` })
}

await rm(out, { recursive: true, force: true })
await mkdir(out, { recursive: true })
try {
  const sheets: Record<Width, { css: ReadonlyArray<string>; used: Set<number>; own: string }> = {
    wide: { css: [], used: new Set(), own: "" },
    narrow: { css: [], used: new Set(), own: "" },
  }
  for (const width of ["wide", "narrow"] as const) {
    const own = []
    for (const light of [false, true]) {
      const page = await open(desk.ask!, widths[width], light)
      const style = await page.evaluate(() =>
        document
          .querySelector(".app")!
          .getAttribute("style")!
          // the grain is drawn in this browser, and too fine to be missed
          .replace(/--fx-grain:[^;]*;/, "--fx-grain:none;"),
      )
      own.push(light ? `@media (prefers-color-scheme:light){.app{${style}}}` : `.app{${style}}`)
      await page.close()
    }
    sheets[width].own = own.join("\n")
  }
  const weigh = (text: string) => `${(Bun.gzipSync(Buffer.from(text)).length / 1024).toFixed(1)} KB`
  for (const [name, { at, first, frames, root }] of Object.entries(scenes)) {
    const moments: Record<string, string> = {}
    for (const [moment, one] of Object.entries(frames as Record<string, Frame>))
      for (const width of at) {
        const page = await open(one, widths[width], false)
        await shoot(page, `${name}-${moment}-${width}`)
        const got = await page.evaluate(grab, root)
        moments[moment] = got.html
        sheets[width].css = got.css
        for (const rule of got.used) sheets[width].used.add(rule)
        await page.close()
      }
    const html = moments[first]!
    const later = Object.fromEntries(
      Object.entries(moments).map(([moment, text]) => [moment, edits(html, text)]),
    )
    await Bun.write(join(out, `${name}.html`), html)
    await Bun.write(join(out, `${name}.json`), JSON.stringify(later))
    console.log(`${name}: ${weigh(html)}, and ${weigh(JSON.stringify(later))} for what follows`)
  }
  for (const [width, { css, own, used }] of Object.entries(sheets)) {
    // A scene is out of sight until its sheet is there (the landing hides it), so it is never seen bare.
    // What is registered comes first, under everything that sets it.
    const registered = css.filter(
      (rule, at) => used.has(at) && rule.startsWith("*,::before,::after,::backdrop{--"),
    )
    const text = [
      ":host{visibility:visible!important}",
      own,
      `@layer properties{${registered.join("")}}`,
      ...css.filter((rule, at) => used.has(at) && !registered.includes(rule)),
    ].join("\n")
    await Bun.write(join(out, `${width}.css`), text)
    console.log(`${width}.css: ${weigh(text)}`)
  }
} finally {
  await browser.close()
  await server.stop(true)
}
