import { expect, test } from "bun:test"
import { workParams } from "../src/agent-machine.ts"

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
