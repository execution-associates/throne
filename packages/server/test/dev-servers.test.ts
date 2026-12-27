// The boundaries of what archiving stops, which the agent journey (e2e/agent.ts)
// does not reach: shared folders, stale ports, other kinds of route.
import { expect, test } from "bun:test"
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
  // Its own split ends with it, a finished terminal works nowhere, and another machine's folder is not this one.
  const gone = [
    { ...other, parent: "t1" },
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
