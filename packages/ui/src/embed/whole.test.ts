import { describe, expect, it } from "vitest"
import { whole } from "./whole.ts"

const src = "/api/pages/t1/ab1/~token/tides.html?v=3"
const files: Record<string, [string, string]> = {
  "/api/pages/t1/ab1/~token/art/buoy.svg": ["image/svg+xml", "<svg/>"],
  "/api/pages/t1/ab1/~token/art/page.css": ["text/css", "b{background:url(buoy.svg)}"],
}

describe("a page made whole for Claude's panel", () => {
  it("carries the files beside it, and asks for nothing else of throne's", async () => {
    const asked: string[] = []
    const page = await whole(
      `<!doctype html><title>Tides</title><link rel="stylesheet" href="art/page.css" id="theme" media="print">
<noscript>Turn scripts on</noscript><p style="background:url(art/buoy.svg)">
<img src="art/buoy.svg" srcset="art/buoy.svg 2x"><img src="/api/secrets/values"><img src="../../../../fleet"><img src="https://a.test/x.png">`,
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
    expect(page!.match(/data:image\/svg\+xml/g)).toHaveLength(4)
    expect(page).toContain('src="/api/secrets/values"')
    expect(page).toContain('<style id="theme" media="print">')
    expect(page).not.toContain("Turn scripts on")
  })

  it("gives up on a page that has to load more to be itself, and only on that", async () => {
    const none = () => Promise.resolve(new Response("", { status: 404 }))
    for (const html of [
      '<script src="https://cdn.test/a.js"></script>',
      '<script src="//cdn.test/a.js"></script>',
      '<script type="importmap">{"imports":{"three":"https://a.test/three.js"}}</script>',
      '<script type="module">import a from "https://esm.sh/a"</script>',
      '<script type="module">import "./b.js"</script>',
      '<script>fetch("data.json").then(draw)</script>',
      '<link rel="stylesheet" href="https://a.test/a.css">',
    ])
      expect(await whole(html, src, none), html).toBeUndefined()
    for (const html of [
      '<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=X">',
      '<a href="https://a.test">x</a><img src="https://a.test/x.png"><script>go()</script>',
      "<pre>import a from 'https://esm.sh/a'</pre>",
    ])
      expect(await whole(html, src, none), html).toBeDefined()
  })
})
