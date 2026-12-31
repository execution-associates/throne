import { accessListenerWant } from "../src/access-listener.ts"
import { agentLayout, agentPorts, missingSockets } from "../src/agent-layout.ts"
import { checkedLayout } from "../src/agent-update.ts"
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

test("a split install's sockets are all four systemd ones, the Access port's among them", () => {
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
  expect(files.get("/etc/throne.nft")).toContain("tcp dport { 8290, 8096, 8380, 5432 } reject")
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
