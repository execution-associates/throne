import { expect, test } from "bun:test"
import { spawnSync } from "node:child_process"
import { mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { removeServer, setServer } from "../src/botmcp.ts"
import { type BotFolder, type Call, editFile, localFolder, remoteFolder } from "../src/folder.ts"
import { changeAgents, readModels, writeAgents } from "../src/models.ts"

const made = (name: string) => mkdtemp(join(tmpdir(), `throne-${name}-`))
/** Another machine, as herdr-core runs a program there: this one's own sh. */
const over: Call = async <T>(_: string, params: Record<string, unknown>) => {
  const [program, ...args] = params.argv as string[]
  const ran = spawnSync(program!, args, {
    cwd: params.cwd as string,
    input: Buffer.from((params.input as string | undefined) ?? "", "base64"),
  })
  return {
    code: ran.status,
    stdout: ran.stdout.toString("base64"),
    stderr: ran.stderr.toString("base64"),
  } as T
}
const places: ReadonlyArray<[string, (dir: string) => BotFolder]> = [
  ["here", localFolder],
  ["on another machine", (dir) => remoteFolder(over, "reef", dir)],
]

test.each(places)("a file is swapped only while it says what was read, %s", async (_, at) => {
  const dir = await made("swap")
  const folder = at(dir)
  expect(await folder.swap("deep/a's file", undefined, "one\n", 0o640)).toBe(true)
  expect(await folder.swap("deep/a's file", undefined, "two\n")).toBe(false)
  expect(await folder.swap("deep/a's file", "another\n", "two\n")).toBe(false)
  expect(await folder.read("deep/a's file")).toBe("one\n")
  expect((await stat(join(dir, "deep/a's file"))).mode & 0o777).toBe(0o640)
  // Of any length and letters, an empty one too.
  expect(await folder.swap("deep/a's file", "one\n", "")).toBe(true)
  expect(await folder.swap("deep/a's file", "", "Größe\n $x `y`\n")).toBe(true)
  expect(await folder.swap("deep/a's file", "Größe\n $x `y`\n", "end")).toBe(true)
  expect(await folder.read("deep/a's file")).toBe("end")
  expect(await readdir(join(dir, "deep"))).toEqual(["a's file"])
})

test.each(places)("servers of a bot that are set at once are all there, %s", async (_, at) => {
  const dir = await made("mcp")
  const theirs = { mcpServers: { own: { command: "x" }, old: { command: "y" } }, more: { a: 1 } }
  await writeFile(join(dir, ".mcp.json"), JSON.stringify(theirs))
  const names = ["one", "two", "three", "four"]
  await Promise.all([
    ...names.map((server) => setServer(at(dir), { server, command: "run" })),
    removeServer(at(dir), "old"),
  ])
  const file = JSON.parse(await readFile(join(dir, ".mcp.json"), "utf8"))
  expect(Object.keys(file.mcpServers).toSorted()).toEqual(["four", "one", "own", "three", "two"])
  expect(file.more).toEqual({ a: 1 })
  expect(await readdir(dir)).toEqual([".mcp.json"])
})

test("what the bot itself writes just then stays, beside what throne sets", async () => {
  const dir = await made("both")
  const file = join(dir, ".mcp.json")
  const local = localFolder(dir)
  let met = 0
  /** Claude Code writes the file between throne's reading and its writing. */
  const folder: BotFolder = {
    ...local,
    read: async (relative) => {
      const text = await local.read(relative)
      if (met++ === 0)
        await writeFile(file, JSON.stringify({ mcpServers: { theirs: { command: "new" } } }))
      return text
    },
  }
  await writeFile(file, JSON.stringify({ mcpServers: {} }))
  await setServer(folder, { server: "ours", command: "run" })
  expect(Object.keys(JSON.parse(await readFile(file, "utf8")).mcpServers)).toEqual([
    "theirs",
    "ours",
  ])
})

test("subagents that are set and taken out at once: each has its way", async () => {
  const path = join(await made("models"), "models.json")
  await writeFile(path, JSON.stringify({ kept: 1 }))
  await writeAgents({ agents: [{ name: "old", model: "a/b" }] }, path)
  const add = (name: string) =>
    changeAgents(
      (now) => [...now(), { name, model: "a/b" } as ReturnType<typeof now>[number]],
      path,
    )
  await Promise.all([
    add("one"),
    add("two"),
    changeAgents((now) => now().filter((one) => one.name !== "old"), path),
    add("three"),
  ])
  const file = await readModels(path)
  expect((file.agents as Array<{ name: string }>).map((one) => one.name).toSorted()).toEqual([
    "one",
    "three",
    "two",
  ])
  expect(file.kept).toBe(1)
  // One that no version takes keeps nobody from replacing them all.
  await writeFile(path, JSON.stringify({ agents: [{ name: "NOT A NAME", model: "a/b" }] }))
  await expect(add("four")).rejects.toThrow("is not an agent name")
  await writeAgents({ agents: [{ name: "good", model: "a/b" }] }, path)
  expect((await readModels(path)).agents).toEqual([{ name: "good", model: "a/b" }])
})

test("on another machine what goes wrong is said, and nothing of it stays", async () => {
  const dir = await made("wrong")
  const file = join(dir, "x")
  await writeFile(file, "one")
  // The programs that it takes, and one that isn't there: only another text is another text.
  const bin = await made("bin")
  const which = (name: string) =>
    spawnSync("sh", ["-c", `command -v ${name}`])
      .stdout.toString()
      .trim()
  const real = ["sh", "mkdir", "dirname", "cat", "head", "tail", "chmod", "mv", "rm"]
  for (const name of real) await symlink(which(name), join(bin, name))
  const poor: Call = async <T>(method: string, params: Record<string, unknown>) => {
    const [program, ...args] = params.argv as string[]
    return over<T>(method, { ...params, argv: ["env", `PATH=${bin}`, program!, ...args] })
  }
  const folder = remoteFolder(poor, "reef", dir)
  expect(await folder.swap("x", "one", "two")).toBe(true)
  expect(await folder.swap("x", "one", "three")).toBe(false)
  // A Mac's head takes no 0, and an empty file is mended all the same.
  await rm(join(bin, "head"))
  await writeFile(
    join(bin, "head"),
    `#!/bin/sh\n[ "$2" -gt 0 ] || { echo "illegal byte count" >&2; exit 1; }\nexec ${which("head")} "$@"\n`,
    { mode: 0o755 },
  )
  await writeFile(file, "")
  expect(await folder.swap("x", "", "two")).toBe(true)
  await rm(join(bin, "chmod"))
  await expect(editFile(folder, "x", () => "three")).rejects.toThrow(/chmod/)
  await expect(folder.write("x", "three")).rejects.toThrow(/chmod/)
  // Its folder is a file.
  await expect(editFile(folder, "x/y", () => "z")).rejects.toThrow(/writing .*x\/y on reef/)
  expect(await readFile(file, "utf8")).toBe("two")
  expect(await readdir(dir)).toEqual(["x"])
})

test("a write that fails here leaves nothing beside the file", async () => {
  const dir = await made("left")
  await mkdir(join(dir, "x", "full"), { recursive: true })
  const folder = localFolder(dir)
  await expect(folder.write("x", "a token")).rejects.toThrow()
  await expect(folder.swap("x", undefined, "a token")).rejects.toThrow()
  expect(await readdir(dir)).toEqual(["x"])
})

test("one that fails holds up nobody, and one that is written all the time is given up", async () => {
  const dir = await made("fails")
  await mkdir(dir, { recursive: true })
  const folder = localFolder(dir)
  const failed = editFile(folder, "x", () => {
    throw new Error("no")
  })
  const next = editFile(folder, "x", () => "yes")
  await expect(failed).rejects.toThrow("no")
  await next
  expect(await folder.read("x")).toBe("yes")
  const busy = { ...folder, swap: async () => false }
  await expect(editFile(busy, "x", () => "z")).rejects.toThrow("written by another program")
})
