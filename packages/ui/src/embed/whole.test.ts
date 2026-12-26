import { describe, expect, it } from "vitest"
import { needsInternet, whole } from "./whole.ts"

const src = "/api/pages/t1/ab1/~token/tides.html?v=3"
const files: Record<string, [string, string]> = {
  "/api/pages/t1/ab1/~token/art/buoy.svg": ["image/svg+xml", "<svg/>"],
  "/api/pages/t1/ab1/~token/art/page.css": ["text/css", "b{background:url(buoy.svg)}"],
}

describe("a page made whole for Claude's panel", () => {
  it("carries the files beside it, and asks for nothing else of throne's", async () => {
    const asked: string[] = []
    const page = await whole(
      `<!doctype html><title>Tides</title><link rel="stylesheet" href="art/page.css">
<img src="art/buoy.svg"><img src="/api/secrets/values"><img src="../../../../fleet"><img src="https://a.test/x.png">`,
      src,
      (path) => {
        asked.push(path)
        const found = files[path]
        return Promise.resolve(
          found
            ? new Response(new Blob([found[1]], { type: found[0] }))
            : new Response("", { status: 404 }),
        )
      },
    )
    expect(new Set(asked)).toEqual(new Set(Object.keys(files)))
    expect(page).toMatch(/^<!doctype html>/)
    expect(page.match(/data:image\/svg\+xml/g)).toHaveLength(2)
    expect(page).toContain('src="/api/secrets/values"')
  })

  it("knows a page that needs the internet to be itself", () => {
    expect(needsInternet('<script src="https://cdn.test/a.js"></script>')).toBe(true)
    expect(needsInternet('<script type="module">import a from "https://esm.sh/a"</script>')).toBe(
      true,
    )
    expect(needsInternet('<link rel="stylesheet" href="https://a.test/a.css">')).toBe(true)
    expect(
      needsInternet(
        '<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=X"><a href="https://a.test">x</a><img src="https://a.test/x.png"><script>go()</script>',
      ),
    ).toBe(false)
  })
})
