import { expect, setSystemTime, test } from "bun:test"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { machineOf, parseStatus, readChanges } from "../src/changes.ts"

test("status lines become files, with renames and odd names intact", () => {
  const output = [
    "## feature...origin/feature [ahead 1]",
    " M src/a.ts",
    "A  src/new file.ts",
    " D gone.txt",
    "R  now.ts",
    "before.ts",
    "?? notes/ünïcode.md",
  ].join("\0")
  expect(parseStatus(`${output}\0`)).toEqual({
    branch: "feature",
    files: [
      { path: "src/a.ts", status: "modified" },
      { path: "src/new file.ts", status: "added" },
      { path: "gone.txt", status: "deleted" },
      { path: "now.ts", status: "renamed" },
      { path: "notes/ünïcode.md", status: "untracked" },
    ],
  })
  expect(parseStatus("## No commits yet on main\0").branch).toBe("main")
})

test("a terminal on another machine is read there, and a plain folder says so", async () => {
  expect(machineOf("t3")).toBeUndefined()
  expect(machineOf("box/t3")).toBe("box")
  const calls: Array<{ on?: string; cwd: string }> = []
  const changes = await readChanges(
    async (params) => {
      calls.push(params.on ? { on: params.on, cwd: params.cwd } : { cwd: params.cwd })
      if (params.argv.includes("rev-parse")) return { code: 128, stdout: "" }
      return params.argv.includes("status")
        ? { code: 0, stdout: "## main\0 M a.ts\0" }
        : { code: 0, stdout: "x".repeat(500_000) }
    },
    "box/t3",
    "/work",
  )
  expect(calls.length).toBeGreaterThan(1)
  expect(calls.every((call) => call.on === "box" && call.cwd === "/work")).toBe(true)
  expect(changes).toMatchObject({ repository: true, branch: "main", truncated: true })
  expect(changes.diff.length).toBe(400_000)
  expect(await readChanges(async () => ({ code: 128, stdout: "" }), "t1", "/tmp")).toMatchObject({
    repository: false,
    files: [],
  })
})

const real = async ({ argv, cwd }: { argv: ReadonlyArray<string>; cwd: string }) => {
  const child = Bun.spawn([...argv], { cwd, stdout: "pipe", stderr: "ignore" })
  const stdout = await new Response(child.stdout).text()
  return { code: await child.exited, stdout }
}

test("the counts against the upstream catch up with what the background fetch brought", async () => {
  const dir = await mkdtemp(join(tmpdir(), "throne-upstream-"))
  const git = async (cwd: string, ...argv: Array<string>) => {
    const who = ["-c", "user.name=t", "-c", "user.email=t@t"]
    expect((await real({ argv: ["git", ...who, ...argv], cwd })).code).toBe(0)
  }
  try {
    const origin = join(dir, "origin")
    const clone = join(dir, "clone")
    await git(dir, "init", "-q", "-b", "main", origin)
    await git(origin, "commit", "-q", "--allow-empty", "-m", "one")
    await git(dir, "clone", "-q", origin, clone)
    await git(clone, "switch", "-q", "--no-track", "-c", "task")
    await git(clone, "commit", "-q", "--allow-empty", "-m", "mine")
    await writeFile(join(origin, "b.txt"), "two\n")
    await git(origin, "add", ".")
    await git(origin, "commit", "-q", "-m", "two")
    // A branch of its own has no upstream: it stands against the remote's default one.
    let upstream = (await readChanges(real, "t1", clone)).upstream
    for (let tries = 0; upstream?.behind !== 1 && tries < 100; tries++) {
      await Bun.sleep(50)
      upstream = (await readChanges(real, "t1", clone)).upstream
    }
    expect(upstream).toEqual({ name: "origin/main", behind: 1, ahead: 1 })
    // The fetch is throne's own: origin/main stays where the person last saw it.
    const seen = await real({ argv: ["git", "rev-list", "--count", "origin/main"], cwd: clone })
    expect(seen.stdout.trim()).toBe("1")
    // A rewritten upstream shows too, once the next fetch is due.
    await git(origin, "commit", "-q", "--amend", "-m", "two, rewritten")
    await git(origin, "commit", "-q", "--allow-empty", "-m", "three")
    setSystemTime(new Date(Date.now() + 60_000))
    for (let tries = 0; upstream?.behind !== 2 && tries < 100; tries++) {
      await Bun.sleep(50)
      upstream = (await readChanges(real, "t1", clone)).upstream
    }
    setSystemTime()
    expect(upstream).toEqual({ name: "origin/main", behind: 2, ahead: 1 })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
