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
