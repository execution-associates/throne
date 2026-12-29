import { afterAll, expect, test } from "bun:test"
import { existsSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"

const dir = mkdtempSync(join(tmpdir(), "leftovers-"))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

const alive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

// A run that starts a process known by its HOME, one by its arguments and one by the
// run's mark, each in a session of its own as herdr-core and Chrome are.
const run = `
  import { mkdtempSync } from "node:fs"
  import { guard, ownHomes } from ${JSON.stringify(resolve(import.meta.dir, "../e2e/leftovers.ts"))}
  const home = mkdtempSync(ownHomes(${JSON.stringify(dir)}))
  const mark = "THRONE_TEST_RUN=" + crypto.randomUUID().slice(0, 8)
  guard(mark)
  const start = (argv, env) =>
    Bun.spawn(argv, { env, detached: true, stdin: "ignore", stdout: "ignore", stderr: "ignore" }).pid
  const byHome = start(["sleep", "300"], { PATH: process.env.PATH, HOME: home })
  const byArgument = start(["bash", "-c", "sleep 300; true", home + "/chrome"], { PATH: process.env.PATH })
  const byRun = start(["sleep", "300"], { PATH: process.env.PATH, THRONE_TEST_RUN: mark.split("=")[1] })
  console.log(JSON.stringify({ home, pids: [byHome, byArgument, byRun] }))
  await Bun.sleep(300_000)
`
const startRun = async () => {
  const child = Bun.spawn([process.execPath, "-e", run], { stdout: "pipe", stderr: "inherit" })
  const { value } = await child.stdout.getReader().read()
  const said = JSON.parse(new TextDecoder().decode(value)) as { home: string; pids: Array<number> }
  return { child, ...said }
}

test("a killed run's processes and folders go, and another run's stay", async () => {
  const [killed, other] = await Promise.all([startRun(), startRun()])
  try {
    expect([...killed.pids, ...other.pids].every(alive)).toBe(true)
    killed.child.kill("SIGKILL")
    for (const end = Date.now() + 20_000; Date.now() < end; await Bun.sleep(50))
      if (!killed.pids.some(alive) && !existsSync(killed.home)) break
    expect(killed.pids.filter(alive)).toEqual([])
    expect(existsSync(killed.home)).toBe(false)
    expect(other.pids.every(alive)).toBe(true)
    expect(existsSync(other.home)).toBe(true)
  } finally {
    for (const one of [killed, other]) one.child.kill("SIGKILL")
    for (const pid of [...killed.pids, ...other.pids])
      try {
        process.kill(pid, "SIGKILL")
      } catch {}
  }
})
