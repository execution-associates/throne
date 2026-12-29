// Runs throne's own store tests inside a Durable Object, on its SQLite: the test files and the
// modules they test are throne's, untouched; only the database under them is another.
//   bun packages/cloud/test/run.ts pipeline docs docs-merge
import { mkdirSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { build, settings } from "../scripts/build.ts"
import { freePort } from "./port.ts"

const out = join(import.meta.dir, "../.out")
const server = join(import.meta.dir, "../../server")
const files = process.argv.slice(2)
/** What a test is about that a Durable Object has not, so it is not run there. */
const notHere: Record<string, string> = {
  "a read made while a change commits is not kept past it":
    "one connection: a read waits for the change to end",
  "a kept value is sealed in the database; one kept in the clear is sealed when read":
    "writes a value from before sealing with SQL of Postgres's; no cloud machine is that old",
}
mkdirSync(out, { recursive: true })
writeFileSync(
  join(out, `tests-${files.join("-")}.ts`),
  `import { DurableObject } from "cloudflare:workers"
import { file, tests } from "bun:test"
import { setStorage } from "../test/store.ts"
import { spent } from "../src/db/sqlite.ts"
import "../src/thread.ts"
import { schemasOn } from "../src/schema-isolate.ts"
import { checkSchemas } from "../../server/src/gateway/events/schema-check.ts"
// There is no loader here to make an isolate apart with (apps/schema.ts).
schemasOn({ schema: async (text) => { try { return checkSchemas(JSON.parse(text)) } catch { return false } } })
export class Tests extends DurableObject {
  async fetch() {
    setStorage(this.ctx.storage)
    ${files.map((name) => `file(); await import(${JSON.stringify(name.includes(".") ? join(import.meta.dir, name) : join(server, "test", `${name}.test.ts`))})`).join("\n    ")}
    const results = []
    const mine = tests.filter((one) => !(one.name in ${JSON.stringify(notHere)}))
    const begun = new Set()
    for (const [at, one] of mine.entries()) {
      const began = Date.now()
      let error
      const late = new Promise((_, no) => setTimeout(() => no(new Error("took over 15 seconds")), 15000))
      try {
        for (const suite of one.suites) if (!begun.has(suite)) {
          begun.add(suite)
          for (const work of suite.first) await work()
        }
        for (const suite of one.suites) for (const work of suite.before) await work()
        await Promise.race([one.work(), late])
      } catch (thrown) { error = String(thrown?.stack ?? thrown).slice(0, 1200) }
      try { for (const suite of [...one.suites].reverse()) {
        for (const work of suite.after) await work()
        if (!mine.slice(at + 1).some((later) => later.suites.includes(suite))) for (const work of suite.last) await work()
      } }
      catch (thrown) { error ??= "after: " + String(thrown?.stack ?? thrown).slice(0, 800) }
      console.log((error ? "bad " : "ok ") + (Date.now() - began) + "ms " + one.name + " " + String(error ?? "").slice(0, 300)); results.push({ name: one.name, ms: Date.now() - began, error })
    }
    return Response.json({ results, spent })
  }
}
export default { fetch: (request, env) => env.TESTS.getByName("one").fetch(request) }
`,
)
const local = (path: string) => join(import.meta.dir, path)
const text = await build({
  entry: join(out, `tests-${files.join("-")}.ts`),
  mode: "test",
  // In a block of its own: its names are not the tests'.
  head: `{\n${await Bun.file(local("serve.js")).text()}\n}\n`,
  plugins: [
    {
      name: "a test's",
      setup(on) {
        on.onResolve({ filter: /^@throne\/chat-server\/pg$/ }, ({ importer }) =>
          importer.includes("/packages/server/test/") ? { path: local("pg.ts") } : undefined,
        )
        on.onResolve({ filter: /^bun:test$/ }, () => ({ path: local("bun-test.ts") }))
        // The tests of what writes files read them back with node's own.
        on.onResolve({ filter: /\/disk\.ts$/ }, ({ path, importer }) => ({
          path: resolve(dirname(importer), path),
        }))
        on.onResolve({ filter: /\/store\.ts$/ }, ({ path, importer }) =>
          resolve(dirname(importer), path) === join(server, "src/store.ts")
            ? { path: local("store.ts") }
            : undefined,
        )
      },
    },
  ],
})
const dir = join(out, `db-${files.join("-")}`)
rmSync(dir, { recursive: true, force: true })
mkdirSync(dir, { recursive: true })
writeFileSync(join(dir, "tests.js"), text)
writeFileSync(
  join(dir, "wrangler.jsonc"),
  JSON.stringify({
    name: "db-tests",
    main: "tests.js",
    no_bundle: true,
    ...settings,
    durable_objects: { bindings: [{ name: "TESTS", class_name: "Tests" }] },
    migrations: [{ tag: "v1", new_sqlite_classes: ["Tests"] }],
  }),
)
const port = freePort()
for (const kind of ["log", "errors"])
  rmSync(join(out, `${kind}-${files.join("-")}`), { force: true })
const server_ = Bun.spawn(
  [
    "bunx",
    "wrangler",
    "dev",
    "-c",
    join(dir, "wrangler.jsonc"),
    "--ip",
    "127.0.0.1",
    "--port",
    String(port),
    "--inspector-port",
    String(freePort()),
    "--persist-to",
    `/dev/shm/throne-db-${process.pid}`,
  ],
  {
    cwd: dir,
    stdout: Bun.file(join(out, `log-${files.join("-")}`)),
    stderr: Bun.file(join(out, `errors-${files.join("-")}`)),
    env: { ...process.env, WRANGLER_SEND_METRICS: "false" },
  },
)
// It never outlives this, whatever hangs: what each test came to is in the log.
setTimeout(() => {
  console.log("not done after 100 seconds")
  server_.kill()
  setTimeout(() => process.exit(1), 1000)
}, 100_000)
let failed = true
let answer: Response | undefined
for (let tries = 0; !answer && tries < 120; tries++) {
  await Bun.sleep(500)
  const said = await Bun.file(join(out, `errors-${files.join("-")}`)).text()
  if (said.includes("Build failed")) break
  answer = await fetch(`http://127.0.0.1:${port}/`).catch(() => undefined)
}
if (!answer) {
  server_.kill()
  throw new Error(
    (await Bun.file(join(out, `errors-${files.join("-")}`)).text()) +
      (await Bun.file(join(out, `log-${files.join("-")}`)).text()),
  )
}
if (!answer.ok) console.log(await answer.text())
else {
  const { results, spent } = (await answer.json()) as {
    results: Array<{ name: string; ms: number; error?: string }>
    spent: Record<string, number>
  }
  for (const one of results)
    if (one.error) console.log(`(fail) ${one.name} [${one.ms}ms]\n${one.error}\n`)
  const bad = results.filter((one) => one.error).length
  failed = bad > 0 || results.length === 0
  console.log(
    `${results.length - bad} pass, ${bad} fail; ${JSON.stringify(spent)}; ${results.reduce((ms, one) => ms + one.ms, 0)} ms`,
  )
}
server_.kill()
rmSync(`/dev/shm/throne-db-${process.pid}`, { recursive: true, force: true })
process.exit(failed ? 1 : 0)
