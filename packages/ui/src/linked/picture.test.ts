import { afterEach, expect, it, vi } from "@effect/vitest"
import { Effect, Fiber, Layer } from "effect"
import { BrowserHost } from "effect/ui/html"
import { LibraryPage } from "../docs/LibraryPage.ts"

const globals = globalThis as { __throneLinked?: boolean }

afterEach(() => {
  delete globals.__throneLinked
  vi.unstubAllGlobals()
})

it("a page in the app is its picture: no frame, and nothing asked for that the link refuses", async () => {
  globals.__throneLinked = true
  const asked: string[] = []
  const answer = (method: string, path: string): Response => {
    if (path === "/api/library/pages")
      return Response.json({
        pages: [{ page: "t1", id: "ab1", title: "Tide map", owner: "t1", openedAt: 1 }],
      })
    if (method === "HEAD" && path === "/api/pages/t1/ab1")
      return new Response(null, {
        headers: { "throne-page-token": "f".repeat(64), "throne-page-bridge": "secret", etag: "1" },
      })
    // The page's own files are not the link's to serve (routes.ts).
    return Response.json({ error: "refused" }, { status: 403 })
  }
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(
      new URL(String(input instanceof Request ? input.url : input), location.href),
      init,
    )
    const { pathname } = new URL(request.url)
    asked.push(`${request.method} ${pathname}`)
    return answer(request.method, pathname)
  })
  const root = document.createElement("div")
  document.body.append(root)
  const running = Effect.runFork(
    Layer.launch(BrowserHost.mount(LibraryPage, Effect.succeed({ owner: "t1", id: "ab1" }), root)),
  )
  try {
    await vi.waitFor(() =>
      expect(root.textContent).toContain(
        "This page runs on the machine's own throne only. This is its picture.",
      ),
    )
    expect(root.querySelector(".page img")?.getAttribute("src")).toBe(
      "/api/page-pictures/t1/ab1?size=whole",
    )
    expect(root.querySelectorAll("iframe, frame, object, embed")).toHaveLength(0)
    expect(asked.filter((one) => one.includes("/api/pages/"))).toEqual(["HEAD /api/pages/t1/ab1"])
  } finally {
    await Effect.runPromise(Fiber.interrupt(running))
    root.remove()
  }
})
