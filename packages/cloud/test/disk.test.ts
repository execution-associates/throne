// What is written in the browser's Linux is there again, however its page goes: the page's own Linux
// (ui/src/linux) in a real Chrome, whose page is ended again and again while files are being written.
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { join } from "node:path"
import puppeteer, { type Browser, type Page } from "puppeteer-core"
import { shellFiles } from "../scripts/shell.ts"

const linux = join(import.meta.dir, "../../ui/src/linux")
let folder = ""
let browser: Browser
/** A page with nothing but that Linux, as throne's page starts it: one tab at a time has the disk. */
const page = `import { startLinux } from ${JSON.stringify(join(linux, "boot.ts"))}
const key = new Uint8Array(64).map((_, n) => n + 1)
await new Promise((mine) => void navigator.locks.request("disk", () => (mine(), new Promise(() => {}))))
const linux = await startLinux({ files: "/shell/1/", disk: "files", key, anew: location.search === "?anew", relay: undefined }).catch((error) => {
  globalThis.failed = error.message
  throw error
})
const hc = await linux.hc()
const begin = async (script) => (await hc.call("terminal.run", { argv: ["sh", "-c", script], cols: 200, rows: 50 })).address
globalThis.begin = begin
globalThis.run = async (script) => {
  const terminal = await begin(script)
  while ((await hc.call("terminal.get", { terminal })).state === "live")
    await new Promise((done) => setTimeout(done, 20))
  const { text } = await hc.call("terminal.read", { terminal, lines: 2000 })
  await linux.settle()
  return text
}
globalThis.shown = async (terminal) => (await hc.call("terminal.read", { terminal })).text
globalThis.mended = linux.mended
globalThis.ready = true
`
/** Changes the first block of that disk while no Linux has it: ext4's own, with its sum. */
const changer = `import { folderOf, sealed } from ${JSON.stringify(join(linux, "disk.ts"))}
const key = new Uint8Array(64).map((_, n) => n + 1)
const sumOf = (bytes) => {
  let c = 0xffffffff
  for (const one of bytes) { c ^= one; for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0x82f63b78 : c >>> 1 }
  return c >>> 0
}
self.onmessage = async ({ data }) => {
  try {
    const unkernel = await import(location.origin + "/shell/1/web.mjs")
    const module = await WebAssembly.compileStreaming(fetch("/shell/1/unkernel.wasm"))
    const disk = await unkernel.openDataDisk({
      template: unkernel.bundledBoot(module).datadisk, name: "files", log() {}, backend: "opfs",
      dir: sealed(await folderOf("files"), key),
    })
    const block = new Uint8Array(1024)
    await disk.read(1024, [block])
    const of = new DataView(block.buffer)
    const way = of.getUint32(0x100, true)
    if (data === "damaged") block[0x68] ^= 255
    else {
      if ((way & 0x60) !== 0x20 || sumOf(block.subarray(0, 0x3fc)) !== of.getUint32(0x3fc, true))
        throw new Error("the block is not as it is to be: " + way.toString(16))
      of.setUint32(0x100, way & ~0x60, true)
      // The first half is new and the sum is old, or the other way about.
      if (data === "old sum") {
        of.setUint32(0x3fc, sumOf(block.subarray(0, 0x3fc)), true)
        of.setUint32(0x100, way, true)
      }
    }
    await disk.write(1024, [block])
    await disk.flush()
    self.postMessage("done")
  } catch (error) {
    self.postMessage(String(error))
  }
}
`
const site = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(request) {
    const { pathname } = new URL(request.url)
    if (pathname === "/")
      return new Response('<!doctype html><script type="module" src="/page.js"></script>', {
        headers: { "content-type": "text/html" },
      })
    if (pathname === "/bare")
      return new Response("<!doctype html>", { headers: { "content-type": "text/html" } })
    // The page names its worker by its source.
    const file = Bun.file(join(folder, pathname.replace(/^\/worker\.ts$/, "/worker.js")))
    return (await file.exists())
      ? new Response(file, { headers: { "content-type": file.type } })
      : new Response("no", { status: 404 })
  },
})
beforeAll(async () => {
  folder = mkdtempSync(join(tmpdir(), "throne-disk-"))
  await shellFiles(join(folder, "shell"))
  await Bun.write(join(folder, "page.ts"), page)
  await Bun.write(join(folder, "changer.ts"), changer)
  const built = await Bun.build({
    entrypoints: [join(folder, "page.ts"), join(folder, "changer.ts"), join(linux, "worker.ts")],
    outdir: folder,
    naming: "[name].[ext]",
    target: "browser",
    format: "esm",
  })
  if (!built.success) throw new AggregateError(built.logs)
  const [executablePath] = new Bun.Glob("chrome-headless-shell/*/*/chrome-headless-shell").scanSync(
    { cwd: join(homedir(), "browsers"), absolute: true },
  )
  if (!executablePath) throw new Error("Missing sandbox Chrome; run bun run setup")
  browser = await puppeteer.launch({
    executablePath,
    userDataDir: join(folder, "chrome"),
    args: ["--no-sandbox"],
  })
}, 60_000)
afterAll(async () => {
  await browser?.close()
  void site.stop(true)
  rmSync(folder, { recursive: true, force: true })
})

/** The next test has the disk only once this one's pages are gone, however it ended. */
afterEach(async () => {
  const blank = await browser.newPage()
  for (const one of await browser.pages())
    if (one !== blank) await one.close().catch(() => undefined)
})

const opened = async (): Promise<Page> => {
  const page = await browser.newPage()
  if (process.env.SAY) page.on("console", (one) => console.log("page:", one.text().slice(0, 300)))
  await page.goto(`http://127.0.0.1:${site.port}/`)
  return page
}
const ready = (page: Page) =>
  page.waitForFunction(() => (globalThis as any).ready === true, { timeout: 60_000 })
const run = (page: Page, script: string) =>
  page.evaluate((script) => (globalThis as any).run(script) as Promise<string>, script)
const words = (text: string) => text.replaceAll(/\s+/g, " ").trim()

/** How a page goes, without having been asked. */
const ends: Record<string, (page: Page) => Promise<Page>> = {
  "loaded anew": async (page) => {
    await page.reload()
    return page
  },
  "loaded anew twice": async (page) => {
    await page.reload()
    await Bun.sleep(Math.random() * 700)
    await page.reload()
    return page
  },
  "closed by the browser": async (page) => {
    await page.close({ runBeforeUnload: false })
    return opened()
  },
  "broken down": async (page) => {
    const devtools = await page.createCDPSession()
    void devtools.send("Page.crash" as never).catch(() => undefined)
    await Bun.sleep(300)
    void page.close().catch(() => undefined)
    return opened()
  },
  "another tab takes over": async (page) => {
    const next = await opened()
    await page.close()
    return next
  },
}

/** It says when it wrote each: `at` is the time of Linux in hundredths of a second. */
const writer = (round: number) => `mkdir -p ~/r${round}; cd ~/r${round}; i=0
while :; do i=$((i+1)); read at _ < /proc/uptime; k="r${round}-$i-$at"
echo "$k" > $i; { echo "$k"; echo between; echo "$k"; } > ../over
{ echo "$k"; echo between; echo "$k"; } > ../.new; mv ../.new ../renamed
echo "$k" >> ../added; echo "$k"; sleep 0.02; done`
const lossMs = 1000 * Number(process.env.LOSS ?? 0.6)

test("files are there again, whole, but for the last moment, however the page goes", async () => {
  let page = await opened()
  await ready(page)
  // As ext4 itself says it: a mount lists only what is other than the disk's own way.
  expect(await run(page, "cat /proc/fs/ext4/*/options")).toMatch(/^data=journal\s*$/m)
  // There from the start, so that what is written over always has something before it.
  await run(
    page,
    'cd ~; read at _ < /proc/uptime; k="r0-0-$at"; for f in over renamed; do { echo $k; echo between; echo $k; } > $f; done; echo $k > added',
  )
  const lost: number[] = []
  const rounds = Number(process.env.ROUNDS ?? 10)
  const kept: number[] = []
  let cut = 0
  for (let round = 1; round <= rounds; round++) {
    const terminal = await page.evaluate((s) => (globalThis as any).begin(s), writer(round))
    expect(terminal).toBeString()
    await Bun.sleep(400 + Math.random() * 1600)
    // As far as its person has seen it come.
    const shown = await page.evaluate(
      (t) => (globalThis as any).shown(t) as Promise<string>,
      terminal,
    )
    const now = Number(shown.trim().split("\n").at(-1)!.split("-")[2])
    const [how, end] = Object.entries(ends)[round % Object.keys(ends).length]!
    page = await end(page)
    await ready(page)
    const said = await run(
      page,
      `cd ~; for r in $(seq 1 ${round}); do last=$(ls r$r | sort -n | tail -n 1); echo "r$r $(ls r$r | wc -l) $last $(find r$r -size 0 ! -name $last | wc -l)"; done
for f in over renamed; do echo "$f" $(head -n 1 $f) $(tail -n 1 $f) $(wc -l < $f); done; tail -n 1 added; tr -dc '\\000' < added | wc -c`,
    )
    const lines = said.split("\n").map(words).filter(Boolean)
    if (lines.length !== round + 4 || lines.at(-1) !== "0")
      throw new Error(`${how}, round ${round}, it said:\n${said}`)
    for (let r = 1; r <= round; r++) {
      const [, count, last, empty] = lines[r - 1]!.split(" ").map((one, n) => (n ? Number(one) : 0))
      // None is missing before the last, and none goes later. One that was just being written may be
      // there with nothing in it yet, and that is the last.
      expect({ how, r, missing: last! - count!, empty }).toEqual({ how, r, missing: 0, empty: 0 })
      if (r < round) expect(last).toBe(kept[r]!)
      else kept[r] = last!
    }
    const since = (line: string) => Math.round((now - Number(line.split("-")[2])) * 1000)
    const [over, renamed, added] = lines.slice(round)
    lost.push(since(added!))
    // One that is written anew beside the old and then takes its name is whole, always.
    const [, first, last, count] = renamed!.split(" ")
    expect({ how, count, same: first === last }).toEqual({ how, count: "3", same: true })
    expect(since(first!)).toBeLessThan(lossMs)
    // One that is written over in its place can be met in the middle of that, and only then.
    if (over!.split(" ").at(-1) !== "3") cut++
  }
  expect(cut).toBeLessThanOrEqual(Math.ceil(rounds / 4))
  if (process.env.SAY) console.log("lost, in ms:", lost.join(" "), "cut:", cut)
  for (const one of lost) expect(one).toBeLessThan(lossMs)
}, 300_000)

test("what was answered as done is there, though the page is ended in the same moment", async () => {
  let page = await opened()
  await ready(page)
  for (let n = 0; n < 6; n++) {
    await run(page, `echo "the answer ${n}" > ~/answered; echo "${n}" > ~/answered-${n}`)
    page = await ends[n % 2 === 0 ? "broken down" : "closed by the browser"]!(page)
    await ready(page)
    expect(words(await run(page, `cat ~/answered ~/answered-${n}`))).toBe(`the answer ${n} ${n}`)
  }
}, 120_000)

test("a first block that is half written is finished; one that is damaged is left, and no empty home is shown", async () => {
  const page = await opened()
  await ready(page)
  await run(page, "echo here > ~/before")
  const change = async (how: string) => {
    await page.goto(`http://127.0.0.1:${site.port}/bare`)
    // The worker of the page before may still have it for a moment.
    for (let tries = 0; ; tries++) {
      const said = await page.evaluate(
        (how) =>
          new Promise<string>((done) => {
            const worker = new Worker("/changer.js", { type: "module" })
            worker.addEventListener("message", ({ data }) => {
              worker.terminate()
              done(data)
            })
            worker.addEventListener("error", (event) => done(event.message))
            worker.postMessage(how)
          }),
        how,
      )
      if (said === "done") break
      if (tries > 20) throw new Error(said)
      await Bun.sleep(200)
    }
    await page.goto(`http://127.0.0.1:${site.port}/`)
  }
  for (const how of ["old sum", "old way"]) {
    await change(how)
    await ready(page)
    expect(await run(page, "cat /proc/fs/ext4/*/options")).toMatch(/^data=journal\s*$/m)
    expect(words(await run(page, "cat ~/before"))).toBe("here")
  }
  await change("damaged")
  await page.waitForFunction(() => (globalThis as any).failed !== undefined, { timeout: 60_000 })
  expect(await page.evaluate(() => (globalThis as any).failed)).toContain(
    "couldn't be opened, and none of your files on it was changed",
  )
  // The same once more puts it right again: nothing else was written to it meanwhile.
  await change("damaged")
  await ready(page)
  expect(words(await run(page, "cat ~/before"))).toBe("here")
  // The person may give it up all the same, and has an empty one.
  await change("damaged")
  await page.goto(`http://127.0.0.1:${site.port}/?anew`)
  await ready(page)
  expect(words(await run(page, "[ -e ~/before ] || echo gone"))).toBe("gone")
}, 180_000)

test("a Linux whose own files are broken is as new again, with the home folder as it was", async () => {
  const page = await opened()
  await ready(page)
  await run(page, "echo mine > ~/kept; echo changed | sudo tee /etc/changed")
  await run(page, "sync; sudo rm -f /bin/sh")
  await page.reload()
  await ready(page)
  const mended = () => page.evaluate(() => (globalThis as any).mended as boolean)
  expect(await mended()).toBe(true)
  const looks =
    "cat ~/kept; [ -e /etc/changed ] && echo there || echo gone; grep upper /run/kw-base"
  expect(words(await run(page, looks))).toBe("mine gone upper=data")
  // Nothing was thrown away.
  expect(words(await run(page, "sudo cat /data/distros/*/set-aside-*/etc/changed"))).toBe("changed")
  await page.reload()
  await ready(page)
  expect(await mended()).toBe(false)
  expect(words(await run(page, looks))).toBe("mine gone upper=data")
}, 180_000)
