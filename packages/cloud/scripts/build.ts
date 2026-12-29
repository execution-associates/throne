// Builds a Worker out of throne's own server code. What a Worker can't have is another thing here:
// each of those is named below, and everything else is the same file a machine runs.
import { builtinModules } from "node:module"
import { dirname, join, resolve } from "node:path"

const cloud = join(import.meta.dir, "..")
const server = join(cloud, "../server/src")

/** Throne's modules that hold a disk, a process or Postgres, and the cloud's own of each. */
const instead: Readonly<Record<string, string>> = {
  [join(server, "disk.ts")]: join(cloud, "src/files/disk.ts"),
  [join(server, "gateway/codemode-sandbox.ts")]: join(cloud, "src/apps/codemode-sandbox.ts"),
  [join(server, "gateway/events/schema-isolate.ts")]: join(cloud, "src/schema-isolate.ts"),
  [join(server, "jobs/build.ts")]: join(cloud, "src/jobs/build.ts"),
  [join(server, "jobs/process.ts")]: join(cloud, "src/jobs/process.ts"),
  [join(server, "jobs/scan.ts")]: join(cloud, "src/jobs/read.ts"),
}
/** Packages: loaded and never used (nothing.ts), or another way of doing the same. */
const packages: ReadonlyArray<readonly [RegExp, string]> = [
  [/^(pg|bun:sqlite)$/, "src/nothing.ts"],
  [/^ajv(\/dist\/2020\.js)?$/, "src/ajv.ts"],
  [/^ajv-formats$/, "src/ajv-formats.ts"],
]

/** The few of Bun's globals that are named as modules load. One that is used says so. */
const bun = `globalThis.BuildMessage ??= class BuildMessage extends Error {};
globalThis.Bun ??= new Proxy({ sleep: (ms) => new Promise((done) => setTimeout(done, ms)), env: {}, serve: globalThis.serveHere }, {
  set: (has, name, value) => { has[name] = value; return true },
  get: (has, name) => has[name] ?? class { constructor() { return new Proxy({}, { get: () => { throw new BuildMessage("Bun." + String(name) + " is not here") } }) } },
});
`

export async function build(options: {
  readonly entry: string
  readonly head?: string
  readonly mode: "production" | "test"
  /** Before the ones here: what a test puts in the place of a module. */
  readonly plugins?: Bun.BunPlugin[]
}): Promise<string> {
  const built = await Bun.build({
    entrypoints: [options.entry],
    target: "node",
    format: "esm",
    // Throne's program and what its jobs' scripts load go to the guard as text, built apart.
    external: ["cloudflare:*", "node:*", "*/throne.txt", "*/job-kit.txt"],
    define: { "process.env.NODE_ENV": JSON.stringify(options.mode) },
    plugins: [
      ...(options.plugins ?? []),
      {
        name: "a worker's",
        setup(on) {
          on.onResolve({ filter: /^\.\.?\/.*\.ts$/ }, ({ path, importer }) => {
            const own = instead[resolve(dirname(importer), path)]
            return own && importer !== own ? { path: own } : undefined
          })
          for (const [filter, path] of packages)
            on.onResolve({ filter }, () => ({ path: join(cloud, path) }))
          on.onResolve({ filter: /^[a-z_/0-9]+$/ }, ({ path }) =>
            builtinModules.includes(path) ? { path: `node:${path}`, external: true } : undefined,
          )
        },
      },
    ],
  })
  if (!built.success) throw new AggregateError(built.logs, "the Worker does not build")
  return (options.head ?? "") + bun + (await built.outputs[0]!.text())
}

export const settings = {
  compatibility_date: "2026-12-17",
  // The last: what a job's script fetches goes by the public way, also to the site's own addresses.
  compatibility_flags: ["nodejs_compat", "fetch_redirect_error", "global_fetch_strictly_public"],
}
