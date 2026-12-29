import { expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { content, isbCommand, root, stampPath, verified } from "./checkout.ts"
import { BUN_VERSION } from "./stage.ts"

test("in a sandbox, exec's command gets the pinned toolchain and isb's flags stay", () => {
  expect(isbCommand(["up", "-d"], "/co", false)).toEqual(["isb", "up", "-d"])
  const run = '. "$0" && exec "$@"'
  const script = "/home/dev/throne/scripts/toolchain.sh"
  expect(isbCommand(["exec", "-t", "dev", "--", "bun", "install"], "/co", false)).toEqual([
    "isb",
    "exec",
    "-t",
    "dev",
    "--",
    "bash",
    "-c",
    run,
    script,
    "bun",
    "install",
  ])
})

test("in a cloud session, exec's command runs here, never in a login shell", () => {
  expect(isbCommand(["up", "-d"], "/co", true)).toBeUndefined()
  const run = '. "$0" && exec "$@"'
  expect(isbCommand(["exec", "dev", "--", "bash", "-lc", "a b"], "/co", true)).toEqual([
    "bash",
    "-c",
    run,
    "/co/scripts/toolchain.sh",
    "bash",
    "-c",
    "a b",
  ])
  expect(() => isbCommand(["ps"], "/co", true)).toThrow("no isb")
})

test("the host's pinned bun is package.json's", () => {
  const { packageManager } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"))
  expect(packageManager).toBe(`bun@${BUN_VERSION}`)
})

test("a pass holds through its commit and the release's bump and notes, and no other change", async () => {
  const dir = mkdtempSync(join(tmpdir(), "throne-verified-"))
  const git = (...args: ReadonlyArray<string>) => {
    const who = ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "core.hooksPath="]
    const ran = Bun.spawnSync(["git", ...who, ...args], { cwd: dir, stderr: "pipe" })
    if (ran.exitCode !== 0) throw new Error(ran.stderr.toString())
  }
  const put = (file: string, text: string) => writeFileSync(join(dir, file), text)
  const manifest = (version: string, dependencies = {}) =>
    put("package.json", JSON.stringify({ name: "one", version, dependencies }))
  try {
    git("init", "-q")
    mkdirSync(join(dir, "docs/releases"), { recursive: true })
    manifest("1.0.0")
    put("a.ts", "one")
    git("add", "-A")
    git("commit", "-q", "-m", "one")
    expect(await verified(dir)).toBe(false)

    // Verified with a change and a new file not committed yet.
    put("a.ts", "two")
    put("b.ts", "new")
    writeFileSync(stampPath(dir), `${content(dir)}\n`)
    git("add", "-A")
    git("commit", "-q", "-m", "two")
    expect(await verified(dir)).toBe(true)
    manifest("1.0.1")
    put("docs/releases/v1.0.1.md", "Notes")
    git("add", "-A")
    git("commit", "-q", "-m", "release")
    expect(await verified(dir)).toBe(true)

    manifest("1.0.1", { more: "1" })
    expect(await verified(dir)).toBe(false)
    manifest("1.0.1")
    put("c.ts", "untracked")
    expect(await verified(dir)).toBe(false)
    rmSync(join(dir, "c.ts"))
    expect(await verified(dir)).toBe(true)
    rmSync(join(dir, "b.ts"))
    expect(await verified(dir)).toBe(false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
