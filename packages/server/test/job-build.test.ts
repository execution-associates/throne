// A job's folder as throne installs it: npm has packages named like Node's own
// modules, and none of them may be fetched for a script that means the module.
// And what a build refuses: what does not type-check, and what has no contract.
import { afterAll, expect, test } from "bun:test"
import { existsSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { buildRevision, dependenciesOf } from "../src/jobs/build.ts"
import { formerModules } from "../src/jobs/former-name.ts"

const root = mkdtempSync(join(tmpdir(), "throne-build-"))
afterAll(() => rmSync(root, { recursive: true, force: true }))

const code = `import { readFileSync } from "fs"
import path from "path"
import { createHash } from "node:crypto"
import { Effect, Schema } from "effect"
import { Script } from "throne"
export default Script.make("built-ins", {
  output: Schema.Finite,
  run: () => Effect.succeed([readFileSync, path, createHash].length),
})
`

test("a script's built-in modules are not installed from npm", async () => {
  const dir = join(root, "r1")
  const built = await buildRevision(dir, { code })
  expect(built).toMatchObject({ ok: true, resolved: {} })
  // Its contract is kept with it: what throne holds the pipelines it is in to.
  expect(built.contract).toMatchObject({ output: { schema: { type: "number" } } })
  expect(existsSync(join(dir, "node_modules", "fs"))).toBe(false)
  expect(existsSync(join(dir, "node_modules", "path"))).toBe(false)
  // And it builds again from the lock it wrote.
  expect(await buildRevision(dir, { code }, built.lock)).toMatchObject({ ok: true })
})

test("a revision locked with such packages keeps them, so its lock still matches", () => {
  expect(dependenciesOf({ code }, `"dependencies": { "fs": "latest", "path": "latest" }`)).toEqual({
    fs: "latest",
    path: "latest",
  })
  expect(dependenciesOf({ code })).toEqual({})
})

test("what its types say is wrong is refused by file and line, before anything runs", async () => {
  const ran = join(root, "ran")
  const head = `import { Effect, Schema } from "effect"
import { Pipeline, Script, Service, Step } from "throne"
await Bun.write(${JSON.stringify(ran)}, "x")
class Away extends Schema.TaggedError<Away>()("Away", { host: Schema.String }) {}
const Item = Schema.Struct({ id: Schema.String, amount: Schema.Finite })
const till = Service.define("till", { emits: Item })
const sum = Script.define("sum", { input: Schema.Array(Item), output: Item })
void [Effect, Away, till, sum, Step, Pipeline]
`
  const line = head.split("\n").length
  for (const [name, last, says] of [
    [
      "an answer its contract does not have",
      `export default sum.handler(() => Effect.succeed({ id: "a", amount: "3" }))`,
      /amount/,
    ],
    [
      "a step that answers what is no JSON",
      `export default Script.make("x", { run: () => Effect.as(Step.run("now", Effect.succeed(new Date(0))), 1) })`,
      /Date/,
    ],
    [
      "a step that does not say how it fails",
      `export default Script.make("x", { run: () => Step.run("look", Effect.fail(new Away({ host: "crm" }))) })`,
      /Away/,
    ],
    [
      "a part that does not take what comes to it",
      `export default Pipeline.make("x", [Pipeline.from(till).to(sum)])`,
      /this script does not take what comes to it/,
    ],
    [
      "a field no item has",
      `export default Pipeline.make("x", [Pipeline.from(till).where({ field: "amonut", op: "exists" }).to(Pipeline.duet("a"))])`,
      /amonut/,
    ],
  ] as const) {
    const pipeline = last.includes("Pipeline.make")
    const built = await buildRevision(join(root, name.replaceAll(" ", "-")), {
      code: head + last,
      ...(pipeline ? { pipeline } : {}),
    })
    expect({ name, ok: built.ok }).toEqual({ name, ok: false })
    expect(built.error).toContain(`main.ts(${line},`)
    expect(built.error).toMatch(says)
  }
  expect(existsSync(ran)).toBe(false)
}, 60_000)

test("a main.ts with no contract, or written with the modules from before, is refused", async () => {
  const bare = await buildRevision(join(root, "bare"), { code: "export default { run: () => 1 }" })
  expect(bare.error).toContain("export default Script")
  for (const name of formerModules) {
    const files = { "lib/old.ts": `import { job } from "${name}"\nexport const old = job\n` }
    const built = await buildRevision(join(root, "former"), {
      code: `import "./lib/old.ts"`,
      files,
    })
    expect(built.ok).toBe(false)
    expect(built.error).toStartWith("lib/old.ts: ")
    expect(built.error).toContain('from "throne"')
  }
})
