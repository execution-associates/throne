import type { Terminal } from "@throne/protocol"
import { expect, test } from "vitest"
import type { Ask } from "./chat.ts"
import { aimed, askOn, offMachine, onMachine, terminalOn } from "./machineId.ts"

const titan = "m_titan0000000001"
const cloud = "c_cloud0000000001"

const terminal: Terminal = {
  address: "t7",
  name: "ship",
  title: "",
  cwd: "/",
  program: "claude",
  live: true,
  status: null,
  statusMs: null,
  turn: 0,
  labels: { "throne.kind": "agent", "throne.parent": "t2" },
  cols: 80,
  rows: 24,
  createdMs: 1,
}

test("the same address on two machines is two things", () => {
  const [a, b] = [terminalOn(titan, terminal), terminalOn(cloud, terminal)]
  expect(a.address).not.toBe(b.address)
  expect(offMachine(a.address)).toEqual({ machine: titan, local: "t7" })
  expect(a.labels["throne.parent"]).toBe(`${titan}!t2`)
  // A name both may use would be one id again.
  expect([a.name, a.title]).toEqual([null, "ship"])
})

test("a computer reached by ssh is not another Throne", () => {
  expect(offMachine("laptop/t7")).toEqual({ machine: undefined, local: "laptop/t7" })
  expect(offMachine(onMachine(titan, "laptop/t7"))).toEqual({ machine: titan, local: "laptop/t7" })
})

test("a machine is not said twice, nor by its name", () => {
  expect(() => onMachine(titan, onMachine(cloud, "t7"))).toThrow()
  expect(() => onMachine("titan", "t7")).toThrow()
})

test("a request goes to the machine its things are on, in that machine's words", () => {
  expect(
    aimed(`/api/agent-asks/${encodeURIComponent(onMachine(titan, "aask_1"))}/answer`, {
      choice: "yes",
    }),
  ).toEqual({ machine: titan, path: "/api/agent-asks/aask_1/answer", body: { choice: "yes" } })
  expect(
    aimed("/api/permission", { terminal: onMachine(cloud, "a7"), allow: true, expect: "x" }),
  ).toEqual({
    machine: cloud,
    path: "/api/permission",
    body: { terminal: "a7", allow: true, expect: "x" },
  })
  expect(
    aimed(`/api/changes?t=${encodeURIComponent(onMachine(titan, "laptop/t7"))}`, undefined),
  ).toEqual({
    machine: titan,
    path: "/api/changes?t=laptop%2Ft7",
    body: undefined,
  })
})

test("one for the machine in front is left as it is", () => {
  const path = "/api/file?path=%2Fa%20b&t=t7"
  expect(aimed(path, { terminal: "t7", text: "x" })).toEqual({
    machine: undefined,
    path,
    body: { terminal: "t7", text: "x" },
  })
})

test("what a person typed never sends it elsewhere", () => {
  const text = onMachine(titan, "t7")
  expect(aimed("/api/answer", { terminal: "t7", text })).toEqual({
    machine: undefined,
    path: "/api/answer",
    body: { terminal: "t7", text },
  })
})

test("things of two machines in one request go nowhere", () => {
  const answers = [{ ask: onMachine(titan, "aask_1") }, { ask: onMachine(cloud, "aask_1") }]
  expect(() => aimed("/api/agent-asks/answers", { answers })).toThrow()
  expect(() =>
    aimed("/api/agent-asks/answers", { answers: [answers[0], { ask: "aask_1" }] }),
  ).toThrow()
})

test("an ask's agent is its machine's too", () => {
  const ask = { id: "aask_1", bot: "", agent: { address: "t7", title: "Ship", page: "/agent/t7" } }
  const on = askOn(titan, ask as unknown as Ask)
  expect(on.id).toBe(`${titan}!aask_1`)
  expect(on.agent?.address).toBe(`${titan}!t7`)
  expect(on.agent?.page).toBe(`/agent/${encodeURIComponent(`${titan}!t7`)}`)
})
