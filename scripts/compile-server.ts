// Compiles the server into one binary:
//
//   bun scripts/compile-server.ts <outfile> [bun build options, e.g. --target=bun-linux-x64]
import { createHash } from "node:crypto"
import { resolve } from "node:path"

const root = resolve(import.meta.dir, "..")

// Only the installer can change host resources. The worker restarts throne and
// throne-llm, but leaves the tap running. Keep its inputs in step with the
// restart triggers in infra/alchemy.run.ts.
const hostInputs = [
  "install.sh",
  "scripts/toolchain.sh",
  "deploy/host",
  "infra/alchemy.run.ts",
  "infra/deploy.ts",
  "infra/host.ts",
  "infra/install.ts",
  "infra/src/DockerDatabase.ts",
  "infra/src/IsbDatabase.ts",
  "infra/src/database.ts",
  "infra/src/deploy-env.ts",
  "infra/src/first-deploy-env.ts",
  "infra/src/former-name.ts",
  "infra/src/herdr-core.ts",
  "infra/src/machine.ts",
  "infra/src/settings.ts",
  "infra/src/units.ts",
  "infra/src/update-unit.ts",
  "packages/server/src/tap.ts",
  "packages/server/src/tap-proxy.ts",
  "packages/server/src/mask-book.ts",
  ":(exclude)**/*.test.*",
]

const schemaInputs = [
  "packages/server/src/schema.ts",
  "packages/server/src/store.ts",
  "packages/server/src/durable.ts",
  "packages/chat/server/src/db.ts",
  "packages/chat/server/src/pg.ts",
]

// Follow the release branch through merges. A revert also starts an epoch:
// two identical trees can have an intervening release that migrated a machine.
export function releaseEpochs(cwd: string) {
  function git(...args: string[]) {
    const result = Bun.spawnSync(["git", ...args], { cwd, stdin: "ignore" })
    if (!result.success) throw new Error(`Cannot read release history: ${result.stderr.toString()}`)
    return result.stdout.toString().trim()
  }
  if (git("rev-parse", "--is-shallow-repository") !== "false") {
    throw new Error("Cannot build a release from a shallow clone.")
  }
  // --diff-merges alone prints a merge's patch after its hash.
  const log = [
    "log",
    "--first-parent",
    "--diff-merges=first-parent",
    "--no-patch",
    "-1",
    "--format=%H",
  ]
  const host = git(...log, "--", ...hostInputs)
  const migration = git(...log, "--", ...schemaInputs)
  if (!/^[a-f0-9]{40}$/.test(host) || !/^[a-f0-9]{40}$/.test(migration)) {
    throw new Error("Missing host or migration history for this release.")
  }
  // DBOS migrates its own schema. Only its dependency changes since the
  // latest migration matter, so a UI lockfile edit still permits rollback.
  const dbos = git(
    ...log,
    `${migration}..HEAD`,
    '-G"(@dbos-inc/dbos-sdk|effect-dbos)":',
    "--",
    "packages/server/package.json",
    "bun.lock",
  )
  return { host, schema: dbos.split("\n")[0] || migration }
}

function compile(out: string, options: string[]) {
  const release: string[] = []
  if (process.env.GITHUB_ACTIONS === "true" && process.env.GITHUB_REF_TYPE === "tag") {
    const { host, schema } = releaseEpochs(root)
    // The same bundle that infra/deploy.ts writes to dist/llm-service.js.
    const build = ["bun", "build", "packages/server/src/llm-service.ts", "--target", "bun"]
    const bundle = Bun.spawnSync(build, { cwd: root, stdin: "ignore", stderr: "inherit" })
    if (!bundle.success || !bundle.stdout.length) throw new Error("Cannot build the model gateway.")
    const gateway = createHash("sha256").update(bundle.stdout).digest("hex")
    const info = `${host}.${schema}.${gateway}`
    release.push("--define", `THRONE_RELEASE_INFO=${JSON.stringify(info)}`)
  }
  const step = (argv: string[], cwd = root) => {
    const ran = Bun.spawnSync(argv, { cwd, stdin: "ignore", stdout: "inherit", stderr: "inherit" })
    if (ran.exitCode !== 0) process.exit(ran.exitCode || 1)
  }
  step(["bun", "run", "build"], `${root}/packages/share`)
  // DBOS loads these logging and tracing packages only when enabled.
  const external = [
    "@opentelemetry/context-async-hooks",
    "@opentelemetry/core",
    "@opentelemetry/exporter-logs-otlp-proto",
    "@opentelemetry/exporter-trace-otlp-proto",
    "@opentelemetry/sdk-logs",
    "@opentelemetry/sdk-trace-base",
    "winston",
    "winston-transport",
  ].flatMap((name) => ["--external", name])
  step([
    "bun",
    "build",
    "--compile",
    "--minify",
    ...options,
    ...release,
    ...external,
    "packages/server/src/cli.ts",
    "packages/server/src/docs-worker.ts",
    "packages/server/src/gateway/codemode-worker.ts",
    "packages/server/src/jobs/check-worker.ts",
    "packages/server/src/gateway/events/schema-worker.ts",
    "--outfile",
    resolve(process.cwd(), out),
  ])
}

if (import.meta.main) {
  const [out, ...options] = process.argv.slice(2)
  if (!out) {
    console.error("usage: bun scripts/compile-server.ts <outfile> [bun build options]")
    process.exit(2)
  }
  if (out === "--host-epoch") console.log(releaseEpochs(root).host)
  else compile(out, options)
}
