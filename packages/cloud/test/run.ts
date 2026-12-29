// Runs throne's own store tests inside a Durable Object, on its SQLite: the test files and the
// modules they test are throne's, untouched; only the database under them is another.
//   bun packages/cloud/test/run.ts pipeline docs docs-merge
import { mkdirSync, rmSync, writeFileSync } from "node:fs"
import { builtinModules } from "node:module"
import { dirname, join, resolve } from "node:path"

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
export class Tests extends DurableObject {
  async fetch() {
    setStorage(this.ctx.storage)
    ${files.map((name) => `file(); await import(${JSON.stringify(join(server, "test", `${name}.test.ts`))})`).join("\n    ")}
    const results = []
    const mine = tests.filter((one) => !(one.name in ${JSON.stringify(notHere)}))
    const begun = new Set()
    for (const [at, one] of mine.entries()) {
      const began = Date.now()
      let error
      const late = new Promise((_, no) => setTimeout(() => no(new Error("took over 3 seconds")), 3000))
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
const built = await Bun.build({
  entrypoints: [join(out, `tests-${files.join("-")}.ts`)],
  target: "node",
  format: "esm",
  external: ["cloudflare:*", "node:*"],
  define: { "process.env.NODE_ENV": '"test"' },
  plugins: [
    {
      name: "a durable object's",
      setup(build) {
        build.onResolve({ filter: /^(@throne\/docs|yjs)$/ }, ({ path, importer }) =>
          importer.endsWith("cloud/src/thread.ts")
            ? { path: Bun.resolveSync(path, server) }
            : undefined,
        )
        build.onResolve({ filter: /^@throne\/chat-server\/pg$/ }, ({ importer }) =>
          importer.includes("/packages/server/test/") ? { path: local("pg.ts") } : undefined,
        )
        build.onResolve({ filter: /^bun:test$/ }, () => ({ path: local("bun-test.ts") }))
        build.onResolve({ filter: /\/store\.ts$/ }, ({ path, importer }) =>
          resolve(dirname(importer), path) === join(server, "src/store.ts")
            ? { path: local("store.ts") }
            : undefined,
        )
        // The MCP SDK's is a default only: it is given with `new`, as Ajv is.
        build.onResolve({ filter: /^ajv(\/dist\/2020\.js)?$/ }, () => ({
          path: local("../src/ajv.ts"),
        }))
        build.onResolve({ filter: /^ajv-formats$/ }, () => ({
          path: local("../src/ajv-formats.ts"),
        }))
        build.onResolve({ filter: /\/schema-isolate\.ts$/ }, () => ({
          path: local("../src/schema-isolate.ts"),
        }))
        // Loaded and never used: Postgres's client, and Bun's SQLite.
        build.onResolve({ filter: /^(pg|bun:sqlite)$/ }, () => ({
          path: local("../src/nothing.ts"),
        }))
        build.onResolve({ filter: /^[a-z_/0-9]+$/ }, ({ path }) =>
          builtinModules.includes(path) ? { path: `node:${path}`, external: true } : undefined,
        )
      },
    },
  ],
})
if (!built.success) throw new AggregateError(built.logs)
const dir = join(out, `db-${files.join("-")}`)
rmSync(dir, { recursive: true, force: true })
mkdirSync(dir, { recursive: true })
writeFileSync(
  join(dir, "tests.js"), // The few of Bun's globals that are named as modules load; one that is used is said.
  (await Bun.file(local("serve.js")).text()) +
    `globalThis.BuildMessage ??= class BuildMessage extends Error {}; globalThis.Bun ??= new Proxy({ sleep: (ms) => new Promise((done) => setTimeout(done, ms)), env: {}, serve: serveHere }, { get: (has, name) => has[name] ?? class { constructor() { return new Proxy({}, { get: () => { throw new BuildMessage("Bun." + String(name) + " is not here") } }) } } });\n` +
    (await built.outputs[0]!.text()),
)
writeFileSync(
  join(dir, "wrangler.jsonc"),
  JSON.stringify({
    name: "db-tests",
    main: "tests.js",
    no_bundle: true,
    compatibility_date: "2026-12-17",
    compatibility_flags: ["nodejs_compat", "fetch_redirect_error"],
    durable_objects: { bindings: [{ name: "TESTS", class_name: "Tests" }] },
    migrations: [{ tag: "v1", new_sqlite_classes: ["Tests"] }],
  }),
)
const port = 8900 + (process.pid % 90)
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
    String(port + 1000),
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
// It never outlives its minute, whatever hangs: what each test came to is in the log.
setTimeout(() => {
  console.log("not done after 60 seconds")
  server_.kill()
  setTimeout(() => process.exit(1), 1000)
}, 60_000)
let answer: Response | undefined
for (let tries = 0; !answer && tries < 60; tries++) {
  await Bun.sleep(500)
  answer = await fetch(`http://127.0.0.1:${port}/`).catch(() => undefined)
}
if (!answer)
  throw new Error(
    (await Bun.file(join(out, `errors-${files.join("-")}`)).text()) +
      (await Bun.file(join(out, `log-${files.join("-")}`)).text()),
  )
if (!answer.ok) console.log(await answer.text())
else {
  const { results, spent } = (await answer.json()) as {
    results: Array<{ name: string; ms: number; error?: string }>
    spent: Record<string, number>
  }
  for (const one of results)
    if (one.error) console.log(`(fail) ${one.name} [${one.ms}ms]\n${one.error}\n`)
  const bad = results.filter((one) => one.error).length
  console.log(
    `${results.length - bad} pass, ${bad} fail; ${JSON.stringify(spent)}; ${results.reduce((ms, one) => ms + one.ms, 0)} ms`,
  )
}
server_.kill()
rmSync(`/dev/shm/throne-db-${process.pid}`, { recursive: true, force: true })
process.exit(0)
