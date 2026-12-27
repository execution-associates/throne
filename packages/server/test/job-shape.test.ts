import { expect, test } from "bun:test"
import { shapeOf } from "../src/jobs/shape.ts"
import { checkSpec, importsOf } from "../src/jobs/spec.ts"

test("workflow text cannot make the build install packages", () => {
  expect(
    importsOf(`import { Effect } from "effect"
    import { Script } from "throne"
    import "side-effect"
    export {thing} from "@scope/package/subpath"
    export const workflow = [{id:"skip",description:"Keep the existing import",next:{}}]
    export default Script.make("x", {run: () => Effect.promise(() => import("dynamic/path"))})`),
  ).toEqual(["side-effect", "@scope/package", "dynamic"])
  expect(importsOf("export default Script.make({")).toEqual([])
})

test("bundles must be JavaScript even without a diagram; ordinary jobs retain TypeScript", () => {
  for (const code of [
    "const x: number = 1",
    "import type { Workflow } from 'throne'",
    "const x = [] satisfies string[]",
  ]) {
    expect(() => checkSpec({ code: `// @bun\n${code}` })).toThrow(/plain JavaScript/)
    expect(checkSpec({ code }).code).toBe(code)
  }
  const code = `// @bun\nexport const workflow = [{id:"read",description:"Read as const"}];`
  expect(shapeOf(checkSpec({ code }).code)[0]?.description).toBe("Read as const")
})

test("invalid diagram metadata cannot silently redirect a job's graph", () => {
  const stage = `{id:"read", description:"Read notes"}`
  for (const invalid of [
    stage,
    `{id:"other", description:"Wait", next:"missing"}`,
    `{id:"other", description:input.text}`,
  ]) {
    expect(() => checkSpec({ code: `export const workflow = [${stage}, ${invalid}]` })).toThrow(
      /workflow stage/,
    )
  }
  expect(
    shapeOf(`export const workflow = [${stage}, {id:"end",description:"Stop",next:{}}] as const`),
  ).toEqual([
    { name: "read", kind: "stage", description: "Read notes", next: [{ to: "end", label: "" }] },
    { name: "end", kind: "stage", description: "Stop", next: [] },
  ])
})

/** A main.ts with everything of the library's in reach. */
const main = (code: string) => `import { Effect, Schema } from "effect"
import { agent, Command, Pipeline, push, Script, secret, sleep, Step, tellBot, waitFor } from "throne"
${code}`

test("what the default export uses of its own file is followed, without recursing forever", () => {
  expect(
    shapeOf(
      main(`
    function deliver(batch: string[]) {
      return Step.run("send", {description:"Send notes"}, Effect.succeed(batch))
    }
    const drain = Effect.fn(function* (more: boolean): Effect.fn.Return<void, unknown, unknown> {
      yield* deliver([])
      if (more) yield* drain(false)
    })
    export const work = Effect.fn(function* (more: boolean) {
      yield* drain(more)
      yield* Step.run("finish", Effect.succeed(true))
    })
    export const definition = Script.define("notes", { input: Schema.Boolean, output: Schema.Null })
    const handled = definition.handler((more) => Effect.as(work(more), null))
    export default handled`),
    ),
  ).toEqual([
    { kind: "step", name: "send", description: "Send notes" },
    { kind: "step", name: "finish" },
  ])
})

test("steps for each of a list are drawn once, and a job called for each draws the job", () => {
  expect(
    shapeOf(
      main(`
    const resize = Script.define("resize-image", { input: Schema.String, output: Schema.String })
    export default Script.make("album", { run: Effect.fn(function* () {
      const items = yield* Step.run("list", fetchAll)
      yield* Step.forEach(items, (item) => Step.run("save", Effect.succeed(item)), { concurrency: 8 })
      yield* Step.forEach(items, (item) => resize.call(item))
    }) })`),
    ),
  ).toEqual([
    { kind: "step", name: "list" },
    { kind: "step", name: "save" },
    { kind: "run", name: "resize-image" },
  ])
})

test("only the exported job contributes nodes, not bundled helpers, SQL or text", () => {
  expect(
    shapeOf(`import { Effect } from "effect"
    import { Script as Program, Step as Durable, tellBot as tell } from "throne"
    import { notify, input } from "./parts.ts"
    import { run, sleep } from "./other.ts"
    const unused = Program.make("other", { run: () => Durable.run("other", Effect.succeed(1)) })
    const Step = { run: (name: string, work: unknown) => work }
    function poll() {
      return Effect.fn(function* () {
        // Step.run("comment", work)
        db.run("UPDATE events SET delivered_at = ?")
        log('Step.run("text")')
        Step.run("not throne's", Effect.void)
        run("nor this"); sleep("1 hour")
        yield* Durable.run("window", { retries: 1, description: "Record today's deliveries" }, Effect.succeed(1))
        yield* notify.call({ description: "payload" })
        yield* tell(input.bot, "a name made at run time")
      })
    }
    const inner = poll()
    const current = Program.make("current", { run: () => inner() })
    export { current as default }
  `),
  ).toEqual([
    { kind: "step", name: "window", description: "Record today's deliveries" },
    { kind: "run", name: "notify" },
  ])
})

test("each call is drawn by what its run calls it, with or without a literal description", () => {
  expect(
    shapeOf(
      main(`
    const child = Script.define("child", {})
    export default Script.make("all", { run: Effect.fn(function* (input) {
      yield* Step.run('old', Effect.succeed(1))
      yield* sleep(500)
      yield* sleep("120 minutes")
      yield* sleep(\`90 seconds\`)
      yield* sleep(input.wait)
      yield* waitFor('go', { schema: Schema.String, timeout: '1 hour' })
      yield* tellBot('team', 'hello')
      yield* agent({repo:'scratch', title:'audit', prompt:'review', description:'Review changes'})
      yield* child.call({description:'not a label'})
      yield* child.start({})
      yield* Command.unit("backup.service")
      yield* Command.run(["df", "-h"])
      yield* Step.run('later', {description: input.label}, Effect.succeed(1))
    }) })`),
    ),
  ).toEqual([
    { kind: "step", name: "old" },
    { kind: "sleep", name: "500ms" },
    { kind: "sleep", name: "2h" },
    { kind: "sleep", name: "90s" },
    { kind: "waitFor", name: "go" },
    { kind: "bot", name: "team" },
    { kind: "agent", name: "audit", description: "Review changes" },
    { kind: "run", name: "child" },
    { kind: "start", name: "child" },
    { kind: "step", name: "run backup.service" },
    { kind: "step", name: "later" },
  ])
  expect(shapeOf("export default Script.make({")).toEqual([])
})

test("a push to a bound webhook is a step of the shape, by the name the script has for it", () => {
  const shape = (call: string) =>
    shapeOf(
      main(
        `export default Script.make("x", { run: () => { const list = []; list.push("no"); return ${call} } })`,
      ),
    )
  const expected = [{ kind: "push", name: "ORDERS" }]
  expect(shape(`push("ORDERS", { text: "2 tickets" })`)).toEqual(expected)
  expect(shape(`Effect.andThen(Effect.void, push("ORDERS", { text: "2 tickets" }))`)).toEqual(
    expected,
  )
})
