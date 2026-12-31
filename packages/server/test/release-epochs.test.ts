import { expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { pathToFileURL } from "node:url"
import { releaseEpochs } from "../../../scripts/compile-server.ts"

test("release history separates host changes from rollback boundaries and rejects shallow clones", () => {
  const dir = mkdtempSync(join(tmpdir(), "throne-epochs-"))
  const cwd = join(dir, "source")
  function git(...args: string[]) {
    const result = Bun.spawnSync(["git", "-c", "core.hooksPath=/dev/null", ...args], { cwd })
    if (!result.success) throw new Error(result.stderr.toString())
    return result.stdout.toString().trim()
  }
  function commit(files: Record<string, string>) {
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(cwd, path)), { recursive: true })
      writeFileSync(join(cwd, path), text)
    }
    git("add", ".")
    git("commit", "--no-gpg-sign", "-qm", Object.keys(files).join(", "))
    return git("rev-parse", "HEAD")
  }
  try {
    mkdirSync(cwd)
    git("init", "-q", "-b", "fixture")
    git("config", "user.name", "Fixture")
    git("config", "user.email", "fixture@example.invalid")
    const first = commit({ "install.sh": "install", "packages/server/src/schema.ts": "schema" })
    expect(releaseEpochs(cwd)).toEqual({ host: first, schema: first })
    commit({
      "infra/src/units.test.ts": "test",
      "infra/verify/jobs.ts": "verify",
      "infra/sandbox.ts": "sandbox",
      "infra/src/IsbSandbox.ts": "sandbox",
      "infra/release.ts": "release",
      "infra/src/mac.ts": "mac",
      "infra/src/release/ios.ts": "ios",
      "packages/server/test/service.test.ts": "test",
      "bun.lock": '"unrelated": "2"',
    })
    expect(releaseEpochs(cwd)).toEqual({ host: first, schema: first })
    let host = first
    for (const path of [
      "deploy/host/throne.service.in",
      "infra/alchemy.run.ts",
      "infra/src/update-unit.ts",
      "infra/src/units.ts",
      "packages/server/src/tap-proxy.ts",
    ]) {
      host = commit({ [path]: "change" })
      expect(releaseEpochs(cwd)).toEqual({ host, schema: first })
    }
    for (const [path, contents] of [
      ["packages/chat/server/src/db.ts", "chat migration"],
      ["packages/server/src/schema.ts", "migration"],
      ["packages/server/src/schema.ts", "schema"],
      ["packages/server/package.json", '"@dbos-inc/dbos-sdk": "5.3.0"'],
      ["bun.lock", '"effect-dbos": ["effect-dbos@1.2.0"]'],
    ] as const) {
      const schema = commit({ [path]: contents })
      expect(releaseEpochs(cwd)).toEqual({ host, schema })
    }
    // A change that may wait keeps the epoch it is listed for, by its bytes alone.
    const tap = "packages/server/src/tap-proxy.ts"
    const before = releaseEpochs(cwd)
    const later = commit({ [tap]: "bounded" })
    const waits = { since: before.host, blobs: { [tap]: git("rev-parse", `HEAD:${tap}`) } }
    expect(releaseEpochs(cwd, waits)).toEqual(before)
    expect(releaseEpochs(cwd)).toEqual({ ...before, host: later })
    for (const files of [{ [tap]: "edited again" }, { [tap]: "bounded", "install.sh": "more" }]) {
      const next = commit(files)
      expect(releaseEpochs(cwd, waits)).toEqual({ ...before, host: next })
    }
    // A release is a merge into main, so its own merge is the change that is found.
    git("checkout", "-q", "-b", "feature")
    commit({ "install.sh": "merged", "packages/server/src/schema.ts": "merged" })
    git("checkout", "-q", "fixture")
    git("merge", "--no-ff", "--no-gpg-sign", "-qm", "release", "feature")
    const merged = git("rev-parse", "HEAD")
    expect(releaseEpochs(cwd)).toEqual({ host: merged, schema: merged })
    const shallow = join(dir, "shallow")
    git("clone", "-q", "--depth=1", pathToFileURL(cwd).href, shallow)
    expect(() => releaseEpochs(shallow)).toThrow("shallow clone")
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
