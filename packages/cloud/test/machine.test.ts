// The cloud machine as it runs on Cloudflare's own runtime (workerd), spoken to as the site would.
import { afterAll, beforeAll, expect, test } from "bun:test"
import { randomBytes } from "node:crypto"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { build, settings } from "../scripts/build.ts"

const dir = mkdtempSync(join(tmpdir(), "throne-cloud-"))
// Beside the Worker's folder, not in it: wrangler builds again at each change there.
const kept = mkdtempSync(join(tmpdir(), "throne-cloud-state-"))
const key = randomBytes(32).toString("base64")
let running: Bun.Subprocess | undefined
let base = ""

const freePort = () => {
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() })
  const { port } = server
  void server.stop(true)
  return port!
}
async function start(): Promise<void> {
  const port = freePort()
  running = Bun.spawn(
    [
      join(import.meta.dir, "../node_modules/.bin/wrangler"),
      "dev",
      "-c",
      join(dir, "wrangler.json"),
      "--ip",
      "127.0.0.1",
      "--port",
      String(port),
      "--inspector-port",
      String(freePort()),
      "--persist-to",
      join(kept, "state"),
    ],
    {
      cwd: dir,
      stdout: Bun.file(join(kept, "log")),
      stderr: Bun.file(join(kept, "errors")),
      env: { ...process.env, WRANGLER_SEND_METRICS: "false" },
    },
  )
  base = `http://127.0.0.1:${port}`
  for (let tries = 0; tries < 120; tries++) {
    if (await fetch(base).catch(() => undefined)) return
    await Bun.sleep(250)
  }
  throw new Error(`it did not start: ${await Bun.file(join(kept, "errors")).text()}`)
}
async function stop(): Promise<void> {
  running?.kill()
  await running?.exited
}

beforeAll(async () => {
  const [door, throne] = await Promise.all([
    build({ entry: join(import.meta.dir, "door.ts"), mode: "test" }),
    build({ entry: join(import.meta.dir, "../src/machine.ts"), mode: "test" }),
  ])
  writeFileSync(join(dir, "worker.js"), door)
  writeFileSync(join(dir, "throne.txt"), throne)
  writeFileSync(
    join(dir, "wrangler.json"),
    JSON.stringify({
      name: "cloud-test",
      main: "worker.js",
      no_bundle: true,
      ...settings,
      vars: { SEALING_KEY: key },
      services: [{ binding: "DOOR", service: "cloud-test", entrypoint: "Door" }],
      rules: [{ type: "Text", globs: ["throne.txt"], fallthrough: false }],
      worker_loaders: [{ binding: "LOADER" }],
      durable_objects: { bindings: [{ name: "GUARDS", class_name: "Guard" }] },
      migrations: [{ tag: "v1", new_sqlite_classes: ["Guard"] }],
    }),
  )
  await start()
}, 60_000)
afterAll(async () => {
  await stop()
  if (process.env.KEEP)
    console.log(
      (await Bun.file(join(kept, "log")).text()).slice(-3000),
      (await Bun.file(join(kept, "errors")).text()).slice(-3000),
    )
  for (const one of [dir, kept]) rmSync(one, { recursive: true, force: true })
})

const as = (whose: string) => {
  const ask = async (method: string, path: string, body?: unknown) => {
    const got = await fetch(`${base}${path}`, {
      method,
      headers: {
        "x-test-account": whose,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
    return { status: got.status, body: (await got.json().catch(() => undefined)) as any }
  }
  let id = 0
  const rpc = async (method: string, params: object) => {
    const got = await fetch(`${base}/mcp`, {
      method: "POST",
      headers: {
        "x-test-account": whose,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "MCP-Protocol-Version": "2025-06-18",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }),
    })
    const text = await got.text()
    const line = text.split("\n").find((one) => one.startsWith("data:"))
    return JSON.parse(line ? line.slice(5) : text) as { result?: any; error?: any }
  }
  const tool = async (name: string, args: object = {}) => {
    const { result, error } = await rpc("tools/call", { name, arguments: args })
    if (error) throw new Error(error.message)
    return { isError: result.isError === true, text: String(result.content?.[0]?.text) }
  }
  return { ask, rpc, tool }
}
const ann = as("account-ann-1")
const bo = as("account-bo-22")

test("throne's own tools make, change and find a doc, and the page's address reads the same one", async () => {
  const { result } = await ann.rpc("tools/list", {})
  const names = result.tools.map((one: { name: string }) => one.name)
  expect(names).toContain("create_doc")
  expect(names).toContain("ask_user")
  expect(names).toContain("search_log")
  // The secrets' values are for the machine itself, never a caller from elsewhere.
  expect(names).not.toContain("set_secret")

  const made = JSON.parse(
    (await ann.tool("create_doc", { title: "Reef", text: "# Reef\n\nTwo moorings." })).text,
  )
  const id = made.doc?.id ?? made.id
  const { status, body } = await ann.ask("GET", `/api/docs/${id}`)
  expect(status).toBe(200)
  expect(JSON.stringify(body)).toContain("Two moorings.")
})

test("an ask filed over MCP is answered from the page, and read back by whoever asked", async () => {
  const filed = JSON.parse(
    (
      await ann.tool("ask_user", {
        question: "Paint the buoy?",
        options: [
          { id: "red", label: "Red" },
          { id: "blue", label: "Blue" },
        ],
      })
    ).text,
  )
  const answered = await ann.ask("POST", `/api/agent-asks/${filed.ask_id}/answer`, {
    choice: "blue",
  })
  expect(answered.status).toBe(200)
  expect(JSON.parse((await ann.tool("get_ask", { ask_id: filed.ask_id })).text)).toMatchObject({
    state: "answered",
    choice: "blue",
  })
})

test("one account's machine knows nothing of another's", async () => {
  const listed = (await ann.tool("list_docs")).text
  expect(listed).toContain("Reef")
  const id = /"id":\s*"([^"]+)"/.exec(listed)![1]!
  expect((await bo.tool("list_docs")).text).not.toContain("Reef")
  expect((await bo.ask("GET", `/api/docs/${id}`)).status).toBe(404)
  expect((await bo.tool("read_doc", { id })).isError).toBe(true)
})

test("nobody is let in without the site's word, whatever the request says", async () => {
  expect((await fetch(`${base}/api/docs`)).status).toBe(404)
  expect((await fetch(`${base}/account-ann-1/api/docs`)).status).toBe(404)
  const named = { host: "machine.throne.internal", "x-forwarded-host": "machine.throne.internal" }
  expect((await fetch(`${base}/account-ann-1/api/docs`, { headers: named })).status).toBe(404)
  expect((await as("no").ask("GET", "/api/docs")).status).toBe(500)
  expect((await as("../account-ann-1").ask("GET", "/api/docs")).status).toBe(500)
})

test("what it holds is there after it was stopped and started again", async () => {
  await stop()
  await start()
  expect((await ann.tool("list_docs")).text).toContain("Reef")
}, 60_000)

test("two accounts at work at the same moment neither wait for nor see each other", async () => {
  const cy = as("account-cy-333")
  const work = async (who: ReturnType<typeof as>, word: string) => {
    await Promise.all(
      Array.from({ length: 12 }, async (_, n) => {
        const made = await who.ask("POST", "/api/docs", { title: `${word} ${n}`, text: word })
        expect(made.status).toBe(201)
        const read = await who.tool("read_doc", { id: made.body.doc.id })
        expect(read.text).toContain(word)
        expect((await who.ask("GET", "/api/docs/doc_nothere")).status).toBe(404)
      }),
    )
    return (await who.tool("list_docs")).text
  }
  const [cys, bos] = await Promise.all([work(cy, "Kelp"), work(bo, "Barnacle")])
  expect(cys.match(/Kelp \d+/g)).toHaveLength(12)
  expect(cys).not.toContain("Barnacle")
  expect(bos.match(/Barnacle \d+/g)).toHaveLength(12)
  expect(bos).not.toContain("Kelp")
}, 60_000)

test("a doc is edited live, by its own account alone", async () => {
  const { body } = await ann.ask("POST", "/api/docs", { title: "Live", text: "Low tide." })
  const first = (whose: string) =>
    new Promise<string>((resolve) => {
      const socket = new WebSocket(`${base.replace("http", "ws")}/ws/docs/${body.doc.id}`, {
        headers: { "x-test-account": whose },
      } as never)
      socket.binaryType = "arraybuffer"
      const done = (what: string) => {
        socket.close()
        resolve(what)
      }
      socket.addEventListener("message", ({ data }) =>
        done(typeof data === "string" ? data : "bytes"),
      )
      socket.addEventListener("close", ({ code }) => done(`closed ${code}`))
    })
  expect(JSON.parse(await first("account-ann-1"))).toMatchObject({ type: "hello", level: "manage" })
  expect(await first("account-bo-22")).toBe("closed 4404")
})
