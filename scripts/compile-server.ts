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

// Changes to the tap that the one already running may go without: throne speaks to it as
// before, after an update and after going back. Listed by their exact bytes, so that the next
// edit of either file starts an epoch again. A service install then updates itself over them,
// and runs them once throne-tap next starts (a reboot, or the installer or a deploy). These
// bound what the tap holds, and are for a machine with two accounts, which takes its host
// files from the release itself.
export interface Waits {
  /** The epoch of the installs that may update over them. */
  readonly since: string
  /** Each file's `git rev-parse HEAD:<path>`. */
  readonly blobs: Readonly<Record<string, string>>
}
const tapMayWait: Waits = {
  since: "0595915c6f9ea4eafc4be8e13d0f07beb8a7a295",
  blobs: {
    "packages/server/src/mask-book.ts": "389729e49a4e4457344063886cc9c01c048aaf28",
    "packages/server/src/tap-proxy.ts": "1857b1f1f94bcff78db36bb236392d4594be329f",
    "packages/server/src/tap.ts": "d397d149844128f3e10068c15aeba862c7fd6284",
  },
}

// Follow the release branch through merges. A revert also starts an epoch:
// two identical trees can have an intervening release that migrated a machine.
export function releaseEpochs(cwd: string, waits: Waits = tapMayWait) {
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
  let host = git(...log, "--", ...hostInputs)
  // Whether all that the host files gained since `since` is what may wait.
  const known = Bun.spawnSync(["git", "cat-file", "-e", `${waits.since}^{commit}`], { cwd })
  if (known.success) {
    const changed = git("diff", "--name-only", waits.since, "HEAD", "--", ...hostInputs)
      .split("\n")
      .filter(Boolean)
    if (
      changed.length > 0 &&
      changed.every((path) => waits.blobs[path] === git("rev-parse", `HEAD:${path}`))
    )
      host = waits.since
  }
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
