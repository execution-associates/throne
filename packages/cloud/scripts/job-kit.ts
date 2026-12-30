// What every job's script in the cloud, and code mode's code, is loaded with, made once: throne's library as it is, all of
// Effect, and what starts a part (src/jobs/part.ts), as modules that share their pieces. A save then
// has nothing to bundle, and an isolate is given only the modules its job comes to (src/jobs/host.ts).
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, posix } from "node:path"

const cloud = join(import.meta.dir, "..")
const server = join(cloud, "../server")

/** Parts of Effect that are of no use to a job, or too big for what they are. */
const left = /^(ui|testing|workers|ai|cli|cluster|devtools|http-api|internal)(\/|$)/

export async function jobKit(): Promise<string> {
  const effect = dirname(Bun.resolveSync("effect/package.json", server))
  const from = mkdtempSync(join(tmpdir(), "throne-job-kit-"))
  try {
    const entries: Record<string, string> = {
      bare: join(cloud, "src/jobs/bare.ts"),
      part: join(cloud, "src/jobs/part.ts"),
      code: join(cloud, "src/apps/code.ts"),
      check: join(cloud, "src/jobs/check.ts"),
      schema: join(cloud, "src/apps/schema.ts"),
      "throne/webhook": join(server, "src/jobs/sdk/webhook.ts"),
      throne: join(server, "src/jobs/sdk/index.ts"),
      effect: "effect",
    }
    // `effect/Schema` as well as Schema of `effect`, and its folders by their names.
    const files = ["*.js", "*/index.js"].flatMap((one) => [
      ...new Bun.Glob(one).scanSync({ cwd: join(effect, "dist") }),
    ])
    for (const file of files) {
      const name = file.replace(/(\/index)?\.js$/, "")
      if (name !== "index" && !left.test(name)) entries[`effect/${name}`] = `effect/${name}`
    }
    const entrypoints = Object.entries(entries).map(([name, path]) => {
      const file = join(from, `${name}.ts`)
      return Bun.write(
        file,
        `export * from ${JSON.stringify(path)}\n${name === "schema" ? `export { default } from ${JSON.stringify(path)}\n` : ""}`,
      ).then(() => file)
    })
    const built = await Bun.build({
      entrypoints: await Promise.all(entrypoints),
      root: from,
      target: "browser",
      format: "esm",
      splitting: true,
      minify: true,
      naming: { entry: "[dir]/[name].[ext]", chunk: "piece-[hash].[ext]" },
      external: ["node:*", "cloudflare:*"],
      plugins: [
        {
          name: "one Effect for all",
          setup(on) {
            // As in the machine's own program (build.ts): nothing here may make a program of a text.
            on.onResolve({ filter: /^ajv(\/dist\/2020\.js)?$/ }, () => ({
              path: join(cloud, "src/ajv.ts"),
            }))
            on.onResolve({ filter: /^ajv-formats$/ }, () => ({
              path: join(cloud, "src/ajv-formats.ts"),
            }))
            on.onResolve({ filter: /^effect(\/|$)/ }, ({ path }) => ({
              path: Bun.resolveSync(path, server),
            }))
          },
        },
      ],
    })
    if (!built.success) throw new AggregateError(built.logs, "the jobs' kit does not build")
    const code = Object.fromEntries(
      await Promise.all(
        built.outputs.map(async (one) => [posix.normalize(one.path), await one.text()] as const),
      ),
    )
    const scanner = new Bun.Transpiler({ loader: "js" })
    return JSON.stringify(
      Object.fromEntries(
        Object.entries(code)
          .sort(([a], [b]) => (a < b ? -1 : 1))
          .map(([name, js]) => [
            name,
            {
              js,
              needs: scanner
                .scanImports(js)
                .filter(({ path }) => path.startsWith("."))
                .map(({ path }) => posix.join(posix.dirname(name), path)),
            },
          ]),
      ),
    )
  } finally {
    rmSync(from, { recursive: true, force: true })
  }
}
if (import.meta.main) {
  const text = await jobKit()
  const out = process.argv[2]
  if (out) writeFileSync(out, text)
  console.log(
    `${Object.keys(JSON.parse(text)).length} modules, ${(text.length / 1024).toFixed(0)} kB, ${(Bun.gzipSync(text).length / 1024).toFixed(0)} kB packed`,
  )
}
