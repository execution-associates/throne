import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { llmHealth } from "../src/llm-service.ts"
import { coreArchive, packCores } from "../../../scripts/core-asset.ts"
import { accessListenerWant } from "../src/access-listener.ts"
import {
  agentLayout,
  agentPorts,
  agentSockets,
  missingSockets,
  updateFolder,
  updateState,
} from "../src/agent-layout.ts"
import { checkedLayout, orAfter, owned, refusal, switchReady } from "../src/agent-update.ts"
import { NoCore } from "../src/update-download.ts"
import { join } from "node:path"
import { expect, test } from "bun:test"
import { agentLauncher, localWrite, supervisedWork, workParams } from "../src/agent-machine.ts"
import { supervise } from "../src/commands.ts"

test("only a split install redirects local work to the agents' core", () => {
  const params = { argv: ["git", "status"] }
  for (const method of ["machine.exec", "terminal.run", "file.read", "file.write"]) {
    expect(workParams(method, params, null)).toBe(params)
    expect(workParams(method, params, "home")).toEqual({ ...params, on: "home" })
    const remote = { ...params, on: "elsewhere" }
    expect(workParams(method, remote, "home")).toBe(remote)
  }
  for (const method of ["machine.list", "terminal.send", "terminal.attach", "terminal.list"])
    expect(workParams(method, params, "home")).toBe(params)
})

test("the split launcher receives job values only through stdin and changes directory after sudo", async () => {
  const value = "a '$HOME'\nsecond line\n"
  const work = supervisedWork(
    supervise,
    'printf %s "$value$command$line$VALUE"',
    "/",
    { value: "a", command: "b", line: "c", VALUE: value },
    "home",
  )
  expect(work.argv.slice(0, -1)).toEqual(agentLauncher.split(" "))
  expect(work.argv.join(" ")).not.toContain(value)
  const child = Bun.spawn([process.execPath, join(import.meta.dir, "../src/work-supervisor.ts")], {
    stdin: "pipe",
    stdout: "pipe",
    detached: true,
  })
  try {
    child.stdin.write(work.start)
    await child.stdin.flush()
    expect(await child.exited).toBe(0)
    expect(await new Response(child.stdout).text()).toBe("abc" + value)
  } finally {
    child.stdin.end()
  }
  expect(supervisedWork(supervise, "true", "/here", {}, null)).toEqual({
    argv: ["/bin/sh", "-c", "read -r start || exit 1\n" + supervise, "throne", "true"],
    cwd: "/here",
    start: "start\n",
  })
})

test("only the owner can write to local terminals on a split machine", () => {
  for (const method of [
    "terminal.send",
    "terminal.attach",
    "terminal.keys",
    "terminal.kill",
    "terminal.interrupt",
    "terminal.rm",
    "terminal.label",
  ]) {
    expect(localWrite(method, { terminal: "t4" }, false, "home")).toBe(true)
    expect(localWrite(method, { terminal: "home/t4" }, false, "home")).toBe(false)
    expect(localWrite(method, { terminal: "t4" }, true, "home")).toBe(false)
    expect(localWrite(method, { terminal: "t4" }, false, null)).toBe(false)
  }
})

test("a split install's sockets are all systemd ones, the Access port's among them", () => {
  expect(missingSockets(() => true)).toEqual([])
  expect(missingSockets((unit) => unit !== "throne-access-proxy.socket")).toEqual([
    "throne-access-proxy.socket",
  ])
  const files = new Map(agentLayout("1001", "1002").map((file) => [file.path, file.content]))
  for (const [role, port] of Object.entries(agentPorts)) {
    const socket = files.get(`/etc/systemd/system/throne-${role}-proxy.socket`)!
    expect(socket).toContain(`ListenStream=127.0.0.1:${port}\n`)
    expect(socket).toContain(`ListenStream=[::1]:${port}\n`)
  }
  const nft = files.get("/etc/throne.nft")!
  expect(nft).toContain('meta skuid != { 0, 1001 } oifname "lo" tcp dport 8290 reject')
  expect(nft).toContain('meta skuid != { 0, 1001, 1002 } oifname "lo" tcp dport 8380 reject')
  // The tap passes agents' connections on: the kernel keeps it off this machine.
  const tap = files.get("/etc/systemd/system/throne-tap.service")!
  expect(tap).toContain("User=throne\n")
  expect(tap).toContain("StartLimitIntervalSec=0\n")
  expect(tap).toContain("MemoryMax=40%\n")
  expect(tap).toContain("IPAddressDeny=localhost link-local\n")
  expect(tap).toContain("Environment=THRONE_TAP_TRUST_DIR=/var/lib/throne-tap\n")
  expect(tap).toContain("StateDirectory=throne-tap\n")
  expect(tap).toContain("ExecStart=/usr/local/bin/throne tap\n")
  expect(files.get("/etc/systemd/system/throne.service")).toContain("Wants=throne-tap.service\n")
  // What the updater accepts from a release is what the release writes.
  const layout = { version: "1.2.3", build: "a.b.c", files: agentLayout("1001", "1002") }
  expect(checkedLayout(JSON.stringify(layout), "1.2.3")).toEqual(layout)
  const elsewhere = [{ path: "/etc/passwd", mode: 0o644, content: "" }]
  for (const bad of [
    { ...layout, version: "1.2.4" },
    { ...layout, files: elsewhere },
  ])
    expect(() => checkedLayout(JSON.stringify(bad), "1.2.3")).toThrow()
})

test("with two accounts Access listens on the port systemd holds, whatever is asked", () => {
  const split = { THRONE_AGENT_MACHINE: "home" }
  const fixed = { hostname: "127.0.0.1", port: 8096 }
  expect(accessListenerWant({ ...split, THRONE_ACCESS_PORT: "8096" }, true, true)).toEqual({
    at: fixed,
    from: "settings",
    configured: true,
  })
  const moved = accessListenerWant({ ...split, THRONE_ACCESS_PORT: "9000" }, true, true)
  expect(moved.at).toEqual(fixed)
  expect(moved.note).toContain("8096")
  expect(accessListenerWant(split, true, true).at).toBeUndefined()
  expect(accessListenerWant({ THRONE_ACCESS_PORT: "9000" }, true, true).at?.port).toBe(9000)
})

// The updater already on a machine installs the next release. A change to any
// of these strands those machines: docs/development.md lists them.
test("a later release keeps what the installed updater relies on", () => {
  expect(agentPorts).toEqual({ local: 8290, bots: 8390, models: 8381, access: 8096, tap: 8380 })
  expect(agentSockets).toEqual([
    "throne-local-proxy.socket",
    "throne-bots-proxy.socket",
    "throne-models-proxy.socket",
    "throne-access-proxy.socket",
    "throne-tap-proxy.socket",
  ])
  expect([updateFolder, updateState]).toEqual([
    "/usr/local/lib/throne-update",
    "/var/lib/throne-update",
  ])
  expect(llmHealth("x")).toStartWith("throne-llm ")
  for (const file of agentLayout("1001", "1002")) {
    expect(file.path).toMatch(owned)
    expect([0o644, 0o755, 0o440]).toContain(file.mode)
  }
  const root = join(import.meta.dir, "../../..")
  const printed = Bun.spawnSync(
    [process.execPath, join(root, "packages/server/src/cli.ts"), "agent-layout", "1", "2"],
    { env: { PATH: process.env.PATH, HOME: process.env.HOME } },
  )
  expect(Object.keys(JSON.parse(printed.stdout.toString()))).toEqual(["version", "build", "files"])
  expect(coreArchive("1.2.3", "linux-x64")).toBe("throne-core-1.2.3-linux-x64")
  const workflow = readFileSync(join(root, ".github/workflows/release.yml"), "utf8")
  expect(workflow).toContain('bun scripts/core-asset.ts "$version" out')
  expect(workflow).toContain("for core in archives/throne-core-*.tar.gz; do")
})

test("a herdr-core that can't be had leaves the release without both, after three tries", async () => {
  let asked = 0
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () => {
      asked++
      return new Response("gone", { status: 502 })
    },
  })
  const out = mkdtempSync(join(tmpdir(), "throne-cores-"))
  try {
    const base = server.url.origin
    expect(await packCores("1.2.3", out, { base, waitMs: 1 })).toBe(false)
    expect(asked).toBe(3)
    expect(readdirSync(out)).toEqual([])
  } finally {
    rmSync(out, { recursive: true, force: true })
    await server.stop(true)
  }
  expect(refusal(new NoCore())).toContain("isn't ready for machines with two accounts yet")
  expect(refusal(new Error("x/throne agent-layout 1 2: unknown"))).toContain("can't update")
})

test("a half-done update holds throne and its gateway, a finished one holds nothing", () => {
  const files = new Map(agentLayout("1001", "1002").map((file) => [file.path, file.content]))
  for (const unit of ["throne", "throne-llm", "throne-tap"]) {
    const text = files.get(`/etc/systemd/system/${unit}.service`)!
    // Either is enough: no journal, or the updater's own word since this boot.
    expect(text).toContain(`ConditionPathExists=|!${updateFolder}/journal.json\n`)
    expect(text).toContain("ConditionPathExists=|/run/throne-update-go\n")
  }
})

test("the switch waits unless throne says it may", async () => {
  expect(await switchReady(async () => Response.json({ ready: true }))).toBe("ready")
  const young = Response.json({ ready: false, young: true })
  expect(await switchReady(async () => young)).toBe("young")
  for (const answer of [Response.json({ ready: false }), new Response("no"), undefined])
    expect(await switchReady(async () => answer)).toBe("later")
})

test("a socket that will not start is tried once more, after its port is cleared", () => {
  const done: string[] = []
  let taken = true
  orAfter(
    () => {
      done.push("start")
      if (taken) throw new Error("Address already in use")
    },
    () => {
      done.push("clear")
      taken = false
    },
  )
  expect(done).toEqual(["start", "clear", "start"])
  expect(() =>
    orAfter(
      () => {
        throw new Error("still")
      },
      () => {},
    ),
  ).toThrow("still")
})
