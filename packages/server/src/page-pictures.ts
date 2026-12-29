// Still pictures of the Library's pages, for where a page itself cannot be framed
// (throne inside Claude). A page is an agent's HTML, so it is drawn by a sandboxed
// Chrome that is given over DevTools (Settings, THRONE_PICTURE_BROWSER), in a
// context of its own that is thrown away after: no cookie, no login, nothing kept.
//
// The browser never reaches throne. Each request the page makes is caught and
// answered here from the page's own files, a few public libraries' addresses go
// on to the internet, and everything else fails: no event, message, form, WebSocket or
// address of the page's leads anywhere, so taking its picture changes nothing. WebRTC is
// not caught by any of it: what is in the page's files its script can still send out.
import { createHash } from "node:crypto"
import { mkdir, readdir, rename, rm, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { pageVersionHeader } from "./pages.ts"

/** Where pages load fonts and libraries from, by plain GETs that change nothing. */
const libraries = [
  "https://fonts.googleapis.com",
  "https://fonts.gstatic.com",
  "https://cdn.jsdelivr.net",
  "https://unpkg.com",
  "https://cdnjs.cloudflare.com",
  "https://cdn.tailwindcss.com",
  "https://esm.sh",
]
/** Holds what interception does not see, a WebSocket above all, and any frame or form. */
const policy = [
  `default-src 'self' data: blob: 'unsafe-inline' 'unsafe-eval' ${libraries.join(" ")}`,
  "frame-src 'none'",
  "form-action 'none'",
  "object-src 'none'",
].join("; ")

/** Where a page thinks it is: a name that leads nowhere. */
const origin = "http://page.invalid"
export const pictureSize = { width: 1280, height: 800 }
const loadMs = 8000
/** What a page draws after it has loaded: its first data, its entrance. */
const drawMs = 900
const wholeMs = 20_000

interface Told {
  readonly id?: number
  readonly method?: string
  readonly sessionId?: string
  readonly params?: Record<string, any>
  readonly result?: Record<string, any>
  readonly error?: { readonly message: string }
}

/**
 * The page's picture, whole and card-sized, as WebP. `read` answers one of the
 * page's own files by its name beside the entry.
 */
export async function takePicture(
  browser: string,
  entry: string,
  read: (relative: string) => Promise<Response>,
): Promise<{ readonly whole: Buffer; readonly card: Buffer }> {
  const about = (await (
    await fetch(new URL("/json/version", browser), { signal: AbortSignal.timeout(5000) })
  ).json()) as { webSocketDebuggerUrl: string }
  // The browser names itself by the address it knows; it is reached at the one given.
  const address = new URL(about.webSocketDebuggerUrl)
  address.host = new URL(browser).host
  const socket = new WebSocket(address)
  const waiting = new Map<number, { ok: (value: any) => void; no: (error: Error) => void }>()
  let next = 1
  let session: string | undefined
  const send = (method: string, params: object = {}, sessionId = session) =>
    new Promise<Record<string, any>>((ok, no) => {
      const id = next++
      waiting.set(id, { ok, no })
      socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }))
    })
  const loaded = Promise.withResolvers<void>()

  const answer = async (request: { url: string; method: string }, requestId: string) => {
    const url = new URL(request.url)
    if (url.protocol === "data:" || url.protocol === "blob:")
      return send("Fetch.continueRequest", { requestId })
    if (request.method === "GET" && libraries.includes(url.origin))
      return send("Fetch.continueRequest", { requestId })
    if (request.method !== "GET" || url.origin !== origin)
      return send("Fetch.failRequest", { requestId, errorReason: "BlockedByClient" })
    const file = await read(decodeURIComponent(url.pathname.slice(1)))
    const body = Buffer.from(await file.arrayBuffer())
    return send("Fetch.fulfillRequest", {
      requestId,
      responseCode: file.status,
      responseHeaders: [
        { name: "Content-Type", value: file.headers.get("content-type") ?? "text/plain" },
        { name: "Content-Security-Policy", value: policy },
      ],
      body: body.toString("base64"),
    })
  }
  socket.addEventListener("message", ({ data }) => {
    const told = JSON.parse(String(data)) as Told
    if (told.id !== undefined) {
      const one = waiting.get(told.id)
      waiting.delete(told.id)
      if (told.error) one?.no(new Error(told.error.message))
      else one?.ok(told.result ?? {})
    } else if (told.method === "Fetch.requestPaused")
      void answer(told.params!.request, told.params!.requestId).catch(() => undefined)
    else if (told.method === "Page.loadEventFired") loaded.resolve()
    else if (told.method === "Page.javascriptDialogOpening")
      void send("Page.handleJavaScriptDialog", { accept: false }).catch(() => undefined)
  })
  const lost = new Promise<never>((_, no) => {
    const end = (why: string) => () => {
      const error = new Error(why)
      for (const one of waiting.values()) one.no(error)
      waiting.clear()
      no(error)
    }
    socket.addEventListener("close", end("the picture browser went away"))
    socket.addEventListener("error", end("the picture browser did not answer"))
    setTimeout(end("the page took too long to picture"), wholeMs).unref()
  })
  lost.catch(() => undefined)

  const take = async () => {
    await new Promise<void>((ok) => socket.addEventListener("open", () => ok(), { once: true }))
    const { browserContextId } = await send("Target.createBrowserContext", {
      disposeOnDetach: true,
    })
    try {
      const { targetId } = await send("Target.createTarget", {
        url: "about:blank",
        browserContextId,
        ...pictureSize,
      })
      ;({ sessionId: session } = (await send("Target.attachToTarget", {
        targetId,
        flatten: true,
      })) as { sessionId: string })
      await send("Fetch.enable", { patterns: [{ urlPattern: "*" }] })
      await send("Page.enable")
      await send("Emulation.setDeviceMetricsOverride", {
        ...pictureSize,
        deviceScaleFactor: 1,
        mobile: false,
      })
      await send("Emulation.setEmulatedMedia", {
        features: [{ name: "prefers-reduced-motion", value: "reduce" }],
      })
      await send("Page.navigate", { url: `${origin}/${encodeURIComponent(entry)}` })
      await Promise.race([loaded.promise, Bun.sleep(loadMs)])
      await Bun.sleep(drawMs)
      const shot = async (scale: number, quality: number) => {
        const { data } = await send("Page.captureScreenshot", {
          format: "webp",
          quality,
          clip: { x: 0, y: 0, ...pictureSize, scale },
        })
        return Buffer.from(data, "base64")
      }
      return { whole: await shot(1, 75), card: await shot(0.5, 70) }
    } finally {
      await send("Target.disposeBrowserContext", { browserContextId }, "").catch(() => undefined)
    }
  }
  try {
    return await Promise.race([take(), lost])
  } finally {
    socket.close()
  }
}

interface PagePicturesDeps {
  /** The browser's DevTools address, or "" for none: then there are no pictures. */
  readonly browser: () => string
  readonly folder: string
  /** One of a page's addresses, as pages.ts serves it. */
  readonly serve: (request: Request, page: string, id: string) => Promise<Response>
  readonly take?: typeof takePicture
}
type Size = "whole" | "card"

/** A failed picture is not tried again for this long: a page's cards ask often. */
const failedMs = 5 * 60_000
const atOnce = 2

export class PagePictures {
  private readonly taking = new Map<string, Promise<void>>()
  private readonly failed = new Map<string, number>()
  private running = 0
  private readonly queue: Array<() => void> = []

  constructor(private readonly deps: PagePicturesDeps) {}

  /** A page's picture as it is now, taken when its files have changed since the last. */
  async answer(page: string, id: string, size: Size): Promise<Response> {
    const none = () => new Response("no picture of this page", { status: 404 })
    const browser = this.deps.browser()
    if (browser === "") return none()
    const at = `http://throne/api/pages/${encodeURIComponent(page)}/${encodeURIComponent(id)}`
    // An address, and a page that is gone, are not served: neither has a picture.
    const head = await this.deps.serve(new Request(at, { method: "HEAD" }), page, id)
    const version = head.headers.get(pageVersionHeader)
    const site = head.headers.get("Throne-Page-Site")
    const token = head.headers.get("Throne-Page-Token")
    const under = site ?? (token ? `~${token}/index.html` : null)
    if (!head.ok || version === null || under === null) return none()
    const name = createHash("sha256").update(`${page}\n${id}`).digest("hex").slice(0, 24)
    const stamp = createHash("sha256").update(version).digest("hex").slice(0, 16)
    const file = (one: Size) => join(this.deps.folder, `${name}-${stamp}-${one}.webp`)
    const key = `${name}-${stamp}`
    if (!(await Bun.file(file(size)).exists())) {
      if ((this.failed.get(key) ?? 0) > Date.now()) return none()
      const folder = under.slice(0, under.indexOf("/") + 1)
      const entry = decodeURIComponent(under.slice(folder.length))
      const taking =
        this.taking.get(key) ??
        this.turn(async () => {
          const got = await (this.deps.take ?? takePicture)(browser, entry, (relative) => {
            const path = relative.split("/").map(encodeURIComponent).join("/")
            return this.deps.serve(new Request(`${at}/${folder}${path}`), page, id)
          })
          await mkdir(this.deps.folder, { recursive: true, mode: 0o700 })
          const old = (await readdir(this.deps.folder)).filter((one) => one.startsWith(`${name}-`))
          for (const one of ["whole", "card"] as const) {
            await writeFile(`${file(one)}.new`, got[one], { mode: 0o600 })
            await rename(`${file(one)}.new`, file(one))
          }
          for (const one of old)
            if (!one.startsWith(key)) await rm(join(this.deps.folder, one), { force: true })
        })
          .catch((error: unknown) => {
            this.failed.set(key, Date.now() + failedMs)
            console.warn(`page picture: ${error instanceof Error ? error.message : String(error)}`)
          })
          .finally(() => this.taking.delete(key))
      this.taking.set(key, taking)
      await taking
      if (!(await Bun.file(file(size)).exists())) return none()
    }
    return new Response(await Bun.file(file(size)).bytes(), {
      headers: {
        "Content-Type": "image/webp",
        "Cache-Control": "private, no-cache",
        "X-Content-Type-Options": "nosniff",
      },
    })
  }

  async route(request: Request): Promise<Response> {
    const url = new URL(request.url)
    const match = /^\/api\/page-pictures\/([^/]+)\/([a-z0-9]+)$/.exec(url.pathname)
    if (!match) return new Response("no such page", { status: 404 })
    if (request.method !== "GET") return new Response("not allowed", { status: 405 })
    const size = url.searchParams.get("size") === "card" ? "card" : "whole"
    return this.answer(decodeURIComponent(match[1]!), match[2]!, size)
  }

  /** A few at a time: a Library opened for the first time asks for a screenful. */
  private async turn(work: () => Promise<void>) {
    if (this.running >= atOnce) await new Promise<void>((resolve) => this.queue.push(resolve))
    this.running++
    try {
      await work()
    } finally {
      this.running--
      this.queue.shift()?.()
    }
  }
}
