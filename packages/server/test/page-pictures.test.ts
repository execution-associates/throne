import { afterEach, expect, test } from "bun:test"
import { mkdtemp, readdir, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { PagePictures } from "../src/page-pictures.ts"

const folders: string[] = []
afterEach(async () => {
  for (const one of folders.splice(0)) await rm(one, { recursive: true })
})

async function setup(fails = false) {
  const folder = await mkdtemp(join(tmpdir(), "throne-pictures-"))
  folders.push(folder)
  const page = { version: "1", taken: 0, read: [] as string[], browser: "http://127.0.0.1:1" }
  const pictures = new PagePictures({
    browser: () => page.browser,
    folder,
    serve: async (request, owner) => {
      if (owner === "address") return new Response("no such page", { status: 404 })
      if (request.method === "HEAD")
        return new Response(null, {
          headers: {
            "Throne-Page-Version": page.version,
            "Throne-Page-Site": "~abc/my%20page.html",
          },
        })
      page.read.push(new URL(request.url).pathname)
      return new Response("<h1>Tides</h1>")
    },
    take: async (_browser, entry, read) => {
      page.taken++
      await read(entry)
      if (fails) throw new Error("no browser")
      return { whole: Buffer.from(`whole ${page.taken}`), card: Buffer.from(`card ${page.taken}`) }
    },
  })
  const get = async (owner: string, size = "whole") => {
    const answer = await pictures.route(
      new Request(`http://throne/api/page-pictures/${owner}/ab1?size=${size}`),
    )
    return answer.ok ? answer.text() : answer.status
  }
  return { page, get, folder }
}

test("a page is drawn once, both sizes, and again only when its files change", async () => {
  const { page, get, folder } = await setup()
  expect(await Promise.all([get("t1"), get("t1", "card")])).toEqual(["whole 1", "card 1"])
  expect(page.read).toEqual(["/api/pages/t1/ab1/~abc/my%20page.html"])
  expect(await get("t1")).toBe("whole 1")
  page.version = "2"
  expect(await get("t1", "card")).toBe("card 2")
  expect(await readdir(folder)).toHaveLength(2)
})

test("an address, a missing browser and a page that fails have no picture", async () => {
  const { page, get } = await setup(true)
  expect(await get("address")).toBe(404)
  expect(page.taken).toBe(0)
  expect([await get("t1"), await get("t1")]).toEqual([404, 404])
  expect(page.taken).toBe(1)
  page.browser = ""
  expect(await get("t2")).toBe(404)
  expect(page.taken).toBe(1)
})
