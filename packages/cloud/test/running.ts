// The cloud machine as it runs on Cloudflare's own runtime (workerd), spoken to as the site would.
import { afterAll, beforeAll } from "bun:test"
import { Database } from "bun:sqlite"
import { randomBytes } from "node:crypto"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { build, settings } from "../scripts/build.ts"
import { jobKit } from "../scripts/job-kit.ts"
import { freePort } from "./port.ts"

// Each test file's own, whether it shares its process or not: the Worker's folder, and what is
// kept beside it, as wrangler builds again at each change in the first.
let dir = ""
let kept = ""
const key = randomBytes(32).toString("base64")
let running: Bun.Subprocess | undefined
export let base = ""
/** What its deployment gives the Worker. */
let given: Readonly<Record<string, string>> = {}

/** Who is on the internet of a test (door.ts), by host name: each answers as a server of its own. */
export const hosts = new Map<string, (request: Request) => Response | Promise<Response>>()
/** And those that take a WebSocket: how many words came over it, and whether it is open still. */
export const sockets = new Map<string, { words: number; open: boolean }>()
const outside = Bun.serve<{ host: string }, never>({
  hostname: "127.0.0.1",
  port: 0,
  idleTimeout: 30,
  fetch: (request, server) => {
    const host = request.headers.get("x-test-host") ?? ""
    if (sockets.has(host) && request.headers.get("upgrade") === "websocket")
      return server.upgrade(request, { data: { host } })
        ? undefined
        : new Response("no socket", { status: 500 })
    return hosts.get(host)?.(request) ?? new Response("nobody", { status: 502 })
  },
  websocket: {
    open: (socket) => void (sockets.get(socket.data.host)!.open = true),
    message: (socket) => void sockets.get(socket.data.host)!.words++,
    close: (socket) => void (sockets.get(socket.data.host)!.open = false),
  },
})
outside.unref()

const configured = (site: string) =>
  JSON.stringify({
    name: "cloud-test",
    main: "worker.js",
    no_bundle: true,
    ...settings,
    vars: {
      SEALING_KEY: key,
      SITE: site,
      HOSTS: `http://127.0.0.1:${outside.port}`,
      ...given,
      // The same server by its other name, which is another origin.
      ...(given.PAGES === "apart" ? { PAGES: site.replace("127.0.0.1", "localhost") } : {}),
    },
    services: [
      { binding: "DOOR", service: "cloud-test", entrypoint: "Door" },
      ...(given.OUTSIDE
        ? [{ binding: "METER", service: "cloud-test", entrypoint: given.METER_OF ?? "TestMeter" }]
        : []),
      ...(given.CHROME
        ? [{ binding: "BROWSER", service: "cloud-test", entrypoint: "TestBrowsers" }]
        : []),
      ...(given.SHARED
        ? [{ binding: "SHARES", service: "cloud-test", entrypoint: "TestShares" }]
        : []),
    ],
    // As a deployment sets them, but smaller.
    ...(given.LIMITED
      ? {
          ratelimits: ["HOOKS_LIMIT", "FRAMES_LIMIT"].map((name, at) => ({
            name,
            namespace_id: String(at + 1),
            simple: { limit: at === 0 ? 20 : 200, period: 60 },
          })),
        }
      : {}),
    rules: [{ type: "Text", globs: ["*.txt"], fallthrough: false }],
    worker_loaders: [{ binding: "LOADER" }],
    // Containers where a test asks for them: `stand` for its own of box.ts, or an image's folder.
    durable_objects: {
      bindings: [
        { name: "GUARDS", class_name: "Guard" },
        { name: "BROWSERS", class_name: "Browser" },
        ...(given.TEST_QUEUE ? [{ name: "MODEL_QUEUE", class_name: "TestQueue" }] : []),
        ...(given.CONTAINERS
          ? [{ name: "BOXES", class_name: given.CONTAINERS === "stand" ? "StandBox" : "Box" }]
          : []),
      ],
    },
    ...(given.CONTAINERS && given.CONTAINERS !== "stand"
      ? {
          containers: [
            {
              class_name: "Box",
              scheduling_policy: "durable_object",
              images: {
                box: {
                  dockerfile: join(given.CONTAINERS, "Dockerfile"),
                  build_context: given.CONTAINERS,
                },
              },
            },
          ],
        }
      : {}),
    migrations: [
      { tag: "v1", new_sqlite_classes: ["Guard", "Browser"] },
      { tag: "v2", new_sqlite_classes: ["Box", "StandBox"] },
      ...(given.TEST_QUEUE ? [{ tag: "v3", new_sqlite_classes: ["TestQueue"] }] : []),
    ],
  })
/** Where the runtime tells of the isolate that the deployment's own Worker is in. */
let inspector = 0
export interface Heap {
  /** Of its own memory, in bytes: what is in use, and what buffers have beside it. */
  readonly used: number
  readonly buffers: number
}
/** Asks how much memory that isolate has in use, `swept` first or as it is; until `end`. */
export async function heap() {
  const socket = new WebSocket(`ws://127.0.0.1:${inspector}/ws`)
  const waits = new Map<number, (said: any) => void>()
  await new Promise<void>((done, fail) => {
    socket.onopen = () => done()
    socket.onerror = () => fail(new Error("the inspector is not there"))
  })
  socket.onmessage = ({ data }) => {
    const { id, result } = JSON.parse(String(data))
    waits.get(id)?.(result)
    waits.delete(id)
  }
  let n = 0
  const ask = (method: string) =>
    new Promise<any>((done) => {
      waits.set(++n, done)
      socket.send(JSON.stringify({ id: n, method }))
    })
  await ask("Runtime.enable")
  return {
    now: async (swept = false): Promise<Heap> => {
      if (swept) await ask("HeapProfiler.collectGarbage")
      const { usedSize, backingStorageSize = 0 } = await ask("Runtime.getHeapUsage")
      return { used: usedSize, buffers: backingStorageSize }
    },
    end: () => socket.close(),
  }
}
export async function start(): Promise<void> {
  const port = freePort()
  writeFileSync(join(dir, "wrangler.json"), configured(`http://127.0.0.1:${port}`))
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
      String((inspector = freePort())),
      "--persist-to",
      join(kept, "state"),
    ],
    {
      cwd: dir,
      // In a group of its own, so that it can be ended with what it started.
      detached: true,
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
export async function stop(): Promise<void> {
  running?.kill()
  await running?.exited
}
/** The power goes: nothing gets to finish. */
export async function cut(): Promise<void> {
  if (!running) return
  process.kill(-running.pid, "SIGKILL")
  await running.exited
}
/** What the Workers printed since they last started. */
export const printed = () => readFileSync(join(kept, "log"), "utf8")

/** What went wrong there, by their own word. */
export const complained = () => readFileSync(join(kept, "errors"), "utf8")

/** The runtime closes a machine's database when it likes, and for that moment its files can't be opened. */
function reading(at: string): Database {
  for (let tried = 1; ; tried++) {
    try {
      return new Database(at, { readonly: true })
    } catch (error) {
      if (tried === 40 || (error as { code?: string }).code !== "SQLITE_CANTOPEN") throw error
      Bun.sleepSync(25)
    }
  }
}

/** What the machines' databases hold in `table`, as whoever got at the disk would read it. */
export function onDisk(table: string): Record<string, unknown>[] {
  const state = join(kept, "state")
  return [...new Bun.Glob("**/*.sqlite").scanSync({ cwd: state, absolute: true })].flatMap((at) => {
    const db = reading(at)
    try {
      return db.query(`SELECT * FROM ${table}`).all() as Record<string, unknown>[]
    } catch {
      // Not a machine's.
      return []
    } finally {
      db.close()
    }
  })
}

/**
 * All that every database holds, a line for each row. Not the traces that `wrangler dev` keeps of each
 * request for its own pages: a deployment says whether Cloudflare keeps any.
 */
export function everyRow(): string {
  const state = join(kept, "state")
  return [...new Bun.Glob("**/*.sqlite").scanSync({ cwd: state, absolute: true })]
    .flatMap((at) => {
      const db = reading(at)
      try {
        const tables = db.query("SELECT name FROM sqlite_master WHERE type='table'").all()
        return (tables as Array<{ name: string }>).flatMap(({ name }) => {
          try {
            const rows = db.query(`SELECT * FROM "${name}"`).all()
            if (rows.some((row) => "trace_id" in (row as object))) return []
            return rows.map((row) =>
              JSON.stringify(row, (_, value) =>
                value?.type === "Buffer" ? Buffer.from(value.data).toString("latin1") : value,
              ),
            )
          } catch {
            return []
          }
        })
      } finally {
        db.close()
      }
    })
    .join("\n")
}

/** The alarms that are set, of every machine: what wakes one that nobody asks anything. */
export const alarms = () => onDisk("_cf_ALARM")

/** Writes to every machine's database, as it may stand from before; only while none is running. */
export function change(...statements: string[]): void {
  changeWith("cloud_sessions", ...statements)
}
/** The same for each database that has a table of this name: a guard's own has others. */
export function changeWith(table: string, ...statements: string[]): void {
  const state = join(kept, "state")
  for (const at of new Bun.Glob("**/*.sqlite").scanSync({ cwd: state, absolute: true })) {
    const db = new Database(at)
    // What was cut off may hold it for a moment longer on a busy machine.
    db.run("PRAGMA busy_timeout=5000")
    if (db.query("SELECT 1 FROM sqlite_master WHERE name=?").get(table))
      for (const one of statements) db.run(one)
    db.close()
  }
}

/** Holds every database that has this table, so that nobody else opens it, until what it answers is called. */
export function locked(table: string): () => void {
  const held = [
    ...new Bun.Glob("**/*.sqlite").scanSync({ cwd: join(kept, "state"), absolute: true }),
  ].flatMap((at) => {
    const db = new Database(at)
    // What was cut off may hold it for a moment longer on a busy machine.
    db.run("PRAGMA busy_timeout=5000")
    if (!db.query("SELECT 1 FROM sqlite_master WHERE name=?").get(table)) return (db.close(), [])
    db.run("PRAGMA locking_mode=EXCLUSIVE")
    db.run("BEGIN EXCLUSIVE")
    return [db]
  })
  return () => {
    for (const db of held) {
      db.run("ROLLBACK")
      db.close()
    }
  }
}

/** What their deployment gives them from their next start on. */
export const deploy = (more: Readonly<Record<string, string>>): void => {
  given = { ...given, ...more }
}

/** Builds them and starts them, with what their deployment gives them; `over` ends them and takes away what they kept. */
export async function begin(vars: Readonly<Record<string, string>> = {}): Promise<void> {
  given = vars
  dir = mkdtempSync(join(tmpdir(), "throne-cloud-"))
  kept = mkdtempSync(join(tmpdir(), "throne-cloud-state-"))
  const [door, throne, kit] = await Promise.all([
    build({ entry: join(import.meta.dir, "door.ts"), mode: "test" }),
    build({ entry: join(import.meta.dir, "../src/machine.ts"), mode: "test" }),
    jobKit(),
  ])
  writeFileSync(join(dir, "worker.js"), door)
  writeFileSync(join(dir, "throne.txt"), throne)
  writeFileSync(join(dir, "job-kit.txt"), kit)
  await start()
}
export async function over(): Promise<void> {
  await stop()
  if (process.env.KEEP)
    console.log(printed().slice(-6000), readFileSync(join(kept, "errors"), "utf8").slice(-3000))
  for (const one of [dir, kept]) rmSync(one, { recursive: true, force: true })
}
/** Runs them for the length of a test file. Called once, at its top. */
export function useMachines(vars: Readonly<Record<string, string>> = {}): void {
  beforeAll(() => begin(vars), 60_000)
  afterAll(over)
}

/** An account, as the site speaks for it; `person`, at their own page, by a browser. */
export const as = (whose: string, person = false, level: string | null = "full") => {
  const who = {
    "x-test-account": whose,
    ...(person ? { "x-test-person": "1", "sec-fetch-site": "same-origin" } : {}),
  }
  const ask = async (method: string, path: string, body?: unknown) => {
    const got = await fetch(`${base}${path}`, {
      method,
      headers: {
        ...who,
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
        ...who,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        ...(level === null ? {} : { "x-throne-mcp-level": level }),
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
  /** As a browser asks: whatever it answers, whole. */
  const get = (path: string, init: RequestInit = {}) =>
    fetch(`${base}${path}`, {
      redirect: "manual",
      ...init,
      headers: { ...who, ...(init.headers as Record<string, string>) },
    })
  return { whose, ask, rpc, tool, get }
}
