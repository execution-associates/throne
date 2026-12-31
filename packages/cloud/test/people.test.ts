// A cloud machine has its one person. People are let in to a machine of one's own only
// (server/src/people.ts), and nothing here can name, add or keep a second one.
import { expect, test } from "bun:test"
import { join } from "node:path"
import { machineOf, machineUrl } from "../src/address.ts"
import { said, stands, start } from "./agent.ts"
import { script, vars } from "./outside.ts"
import { as, onDisk, useMachines } from "./running.ts"

useMachines(vars)

test("nothing here says who asks, so throne takes every request of a cloud machine for its one person's", async () => {
  const src = join(import.meta.dir, "../src")
  const names = /server\/src\/people(\.ts)?["']/
  const naming: string[] = []
  for (const file of new Bun.Glob("**/*.ts").scanSync(src))
    if (names.test(await Bun.file(join(src, file)).text())) naming.push(file)
  expect(naming).toEqual([])
})

test("no address names anybody beside the account's own person", () => {
  const made = new URL(machineUrl("account-ann-1", "https://site/api/docs", { person: true }))
  expect(machineOf(made.href)).toBeDefined()
  for (const before of ["c".repeat(20), "owner", "ann"]) {
    const other = new URL(made.href)
    other.host = `${before}.${made.host}`
    expect(machineOf(other.href)).toBeUndefined()
  }
})

test("what is done there is written down for nobody", async () => {
  const ann = as("account-ann-1", true)
  script("begin the tide", ["Begun."])
  const agent = await start(ann, "begin the tide")
  await stands(ann, agent, "done")
  expect(await said(ann, agent)).toContain("Begun.")
  expect([onDisk("people"), onDisk("works_for")]).toEqual([[], []])
}, 60_000)
