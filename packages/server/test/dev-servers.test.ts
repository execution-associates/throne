// The boundaries of what archiving stops, which the agent journey (e2e/agent.ts)
// does not reach: shared folders, stale ports, other kinds of route.
import { expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { Terminal } from "@throne/protocol"
import { DevServers, routesTo, type Sandbox } from "../src/dev-servers.ts"

const terminal = (address: string, cwd: string, more: Partial<Terminal> = {}): Terminal => ({
  address,
  name: null,
  title: "",
  cwd,
  program: "claude",
  live: true,
  status: null,
  statusMs: null,
  turn: 1,
  labels: {},
  cols: 80,
  rows: 24,
  createdMs: 0,
  ...more,
})
const agent = (address = "t1") =>
  terminal(address, "/w/app", { labels: { "throne.checkout": "/w/app" } })
const box = (name: string, source: string, port: number, status = "Running"): Sandbox => ({
  name,
  status,
  devices: {
    root: { type: "disk", source: "a-volume" },
    src: { type: "disk", source },
    web: { type: "proxy", bind: "host", listen: `tcp:127.0.0.1:${port}` },
    back: { type: "proxy", bind: "guest", listen: "tcp:127.0.0.1:8390" },
  },
})
const web = (port: number, ...targets: Array<string>) => ({
  TCP: { [port]: { HTTPS: true } },
  Web: {
    [`h.ts.net:${port}`]: {
      Handlers: Object.fromEntries(targets.map((Proxy, at) => [`/${at}`, { Proxy }])),
    },
  },
})

/** Archives `who` over a machine with these sandboxes and a route to each port; what was changed. */
async function archived(
  who: Terminal,
  boxes: ReadonlyArray<Sandbox>,
  {
    others = [] as Array<Terminal>,
    listening = [] as Array<number>,
    routes = [5001, 5002],
    services = "",
  } = {},
) {
  const did: Array<string> = []
  const servers = new DevServers({
    terminals: () => [who, ...others],
    log: () => {},
    graceMs: 100,
    exec: async (argv) => {
      const line = argv.join(" ")
      if (line === "isb ls --json") return { code: 0, stdout: JSON.stringify(boxes) }
      if (line.startsWith("systemctl --user show")) return { code: 0, stdout: services }
      if (argv[0] === "ss")
        return {
          code: 0,
          stdout: listening.map((one) => `LISTEN 0 511 127.0.0.1:${one} 0.0.0.0:*`).join("\n"),
        }
      if (line === "tailscale serve status --json") {
        const all = routes.map((one) => web(one, `http://127.0.0.1:${one}`))
        const TCP = Object.assign({}, ...all.map((one) => one.TCP))
        const Web = Object.assign({}, ...all.map((one) => one.Web))
        return { code: 0, stdout: JSON.stringify({ TCP, Web }) }
      }
      did.push(line)
      return { code: 0, stdout: "" }
    },
  })
  await (
    await servers.of(who)
  )()
  return did
}

test("a sandbox on a folder inside the agent's own goes; one beside it, or above it, stays", async () => {
  const did = await archived(agent(), [
    box("inner", "/w/app/.render/site", 5001),
    box("beside", "/w/app-2", 5002),
  ])
  expect(did).toEqual(["tailscale serve --https=5001 off", "isb -q stop inner"])
  expect(await archived(agent(), [box("above", "/w", 5001)])).toEqual([])
})

test("nothing in a folder another live terminal works in is touched", async () => {
  const boxes = [box("dev", "/w/app", 5001)]
  const other = terminal("t2", "/w/app/web")
  expect(await archived(agent(), boxes, { others: [other] })).toEqual([])
  // One started to outlive it is still there: it works on.
  expect(await archived(agent(), boxes, { others: [{ ...other, parent: "t1" }] })).toEqual([])
  // A finished terminal works nowhere, and another machine's folder is not this one.
  const gone = [
    { ...other, address: "t3", live: false },
    { ...other, address: "mini/t2" },
  ]
  expect(await archived(agent(), boxes, { others: gone })).toHaveLength(2)
  // A sandbox that also mounts where another works is shared too.
  const shared: Sandbox = {
    ...boxes[0]!,
    devices: { ...boxes[0]!.devices, more: { type: "disk", source: "/w/lib" } },
  }
  expect(await archived(agent(), [shared], { others: [terminal("t2", "/w/lib")] })).toEqual([])
})

test("a transient service in the folder stops before the sandbox it would start again", async () => {
  const unit = (id: string, cwd: string, transient = "yes", state = "active") =>
    `Id=${id}\nWorkingDirectory=${cwd}\nTransient=${transient}\nActiveState=${state}`
  const services = [
    unit("preview.service", "/w/app/site"),
    unit("waiting.service", "/w/app", "yes", "activating"),
    unit("installed.service", "/w/app", "no"),
    unit("over.service", "/w/app", "yes", "failed"),
    unit("beside.service", "/w/app-2"),
    unit("nowhere.service", ""),
  ].join("\n\n")
  const boxes = [box("dev", "/w/app", 5001)]
  expect(await archived(agent(), boxes, { services })).toEqual([
    "systemctl --user stop preview.service",
    "systemctl --user stop waiting.service",
    "tailscale serve --https=5001 off",
    "isb -q stop dev",
  ])
  const others = [terminal("t2", "/w/app")]
  expect(await archived(agent(), boxes, { services, others })).toEqual([])
})

test("an agent in the repository itself, or on another machine, has no sandbox of its own", async () => {
  const boxes = [box("dev", "/w/app", 5001)]
  expect(await archived(terminal("t1", "/w/app"), boxes)).toEqual([])
  expect(await archived(agent("mini/t1"), boxes)).toEqual([])
})

test("a stopped sandbox's dead route goes, but not one its old port now leads elsewhere by", async () => {
  const boxes = [box("dev", "/w/app", 5001, "Stopped")]
  expect(await archived(agent(), boxes)).toEqual(["tailscale serve --https=5001 off"])
  expect(await archived(agent(), boxes, { listening: [5001] })).toEqual([])
})

test("a stopped sandbox's old port that another sandbox publishes too keeps its route", async () => {
  const boxes = [box("dev", "/w/app", 5001, "Stopped"), box("other", "/w/lib", 5001, "Stopped")]
  expect(await archived(agent(), boxes)).toEqual([])
})

test("a deleted worktree's services and sandboxes are found by a path through a link", async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "throne-dev-servers-")))
  try {
    mkdirSync(join(dir, "real/app"), { recursive: true })
    symlinkSync("real", join(dir, "link"))
    const path = join(dir, "link/app")
    const did: Array<string> = []
    const servers = new DevServers({
      terminals: () => [],
      log: () => {},
      exec: async (argv) => {
        const line = argv.join(" ")
        if (line.startsWith("systemctl --user show"))
          return {
            code: 0,
            stdout: `Id=dev.service\nWorkingDirectory=${path}\nTransient=yes\nActiveState=active\n`,
          }
        if (line === "isb ls --json")
          return { code: 0, stdout: JSON.stringify([box("dev", path, 5001)]) }
        if (/ stop /.test(line)) did.push(line)
        return { code: 0, stdout: "" }
      },
    })
    const stop = await servers.of(terminal("t1", path, { labels: { "throne.checkout": path } }))
    rmSync(join(dir, "real/app"), { recursive: true })
    await stop()
    expect(did).toEqual(["systemctl --user stop dev.service", "isb -q stop dev"])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("an agent coming back waits for its cleanup, and one already back keeps what is left", async () => {
  const terminals: Array<Terminal> = []
  const did: Array<string> = []
  const stopping = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const servers = new DevServers({
    terminals: () => terminals,
    log: () => {},
    exec: async (argv) => {
      const line = argv.join(" ")
      if (line === "isb ls --json")
        return { code: 0, stdout: JSON.stringify([box("dev", "/w/app", 5001)]) }
      if (line === "tailscale serve status --json") {
        stopping.resolve()
        await release.promise
        return { code: 0, stdout: JSON.stringify(web(5001, "http://127.0.0.1:5001")) }
      }
      if (argv[0] !== "ss" && !line.startsWith("systemctl")) did.push(line)
      return { code: 0, stdout: "" }
    },
  })
  const over = (await servers.of(agent()))()
  await stopping.promise
  let back = false
  const waiting = servers.settled("/w/app/web").then(() => (back = true))
  await servers.settled("/w/app-2")
  expect(back).toBe(false)
  // Something else starts in the folder meanwhile, without waiting.
  terminals.push(terminal("t2", "/w/app"))
  release.resolve()
  await Promise.all([over, waiting])
  expect(back).toBe(true)
  expect(did).toEqual([])
})

test("a server its terminal started goes with its route in a shared folder too", async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "throne-dev-servers-")))
  const server = Bun.spawn(["sleep", "60"], { cwd: dir, env: { HC_TERMINAL_ID: "t1" } })
  try {
    const did: Array<string> = []
    const servers = new DevServers({
      terminals: () => [terminal("t2", dir)],
      log: () => {},
      exec: async (argv) => {
        const line = argv.join(" ")
        if (argv[0] === "ss")
          return {
            code: 0,
            stdout: `LISTEN 0 5 127.0.0.1:5001 0.0.0.0:* users:(("x",pid=${server.pid},fd=3))`,
          }
        if (line === "tailscale serve status --json")
          return { code: 0, stdout: JSON.stringify(web(5001, "http://127.0.0.1:5001")) }
        did.push(line)
        return { code: 0, stdout: "" }
      },
    })
    await (
      await servers.of(terminal("t1", dir))
    )()
    expect(did).toEqual(["tailscale serve --https=5001 off"])
    expect(await server.exited).not.toBe(0)
  } finally {
    server.kill()
    rmSync(dir, { recursive: true, force: true })
  }
})

test("a route goes only when all of it leads to the agent's ports, by its own kind of flag", () => {
  const ports = new Set([5001, 5002])
  expect(routesTo(web(443, "http://localhost:5001/app"), ports)).toEqual(["--https=443"])
  expect(routesTo(web(443, "http://127.0.0.1:5001", "http://127.0.0.1:9"), ports)).toEqual([])
  expect(routesTo(web(443, "http://10.0.0.2:5001"), ports)).toEqual([])
  expect(routesTo({ TCP: { 22: { TCPForward: "127.0.0.1:5002" } } }, ports)).toEqual(["--tcp=22"])
  expect(
    routesTo({ ...web(80, "http://127.0.0.1:5001"), TCP: { 80: { HTTP: true } } }, ports),
  ).toEqual(["--http=80"])
  expect(routesTo({}, ports)).toEqual([])
})
