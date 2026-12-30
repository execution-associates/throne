// What a test run starts outlives it when it is killed: herdr-core and every Chrome
// have a session of their own, so ending a process group misses them, and no
// finalizer runs. So a guard, a process of its own, waits for the one that asked for
// it to end, however it ends, and then ends whatever still carries its mark: for a
// run of the suite `THRONE_TEST_RUN` (infra/verify/jobs.ts), for a few of them
// `THRONE_SOAK` (infra/verify/soak.ts), for the journeys the
// path of their home folders, since what they start is given an environment anew.
import { readdirSync, readFileSync, rmSync } from "node:fs"
import { basename, dirname, join } from "node:path"

const read = (pid: number, file: "environ" | "cmdline" | "comm") => {
  try {
    return readFileSync(`/proc/${pid}/${file}`, "latin1")
  } catch {
    return "" // It is gone, or another user's.
  }
}

/** The processes with `mark` in their environment or arguments. */
const carrying = (mark: string): Array<number> =>
  readdirSync("/proc")
    .filter((name) => /^\d+$/.test(name))
    .map(Number)
    .filter((pid) => pid !== process.pid)
    .filter((pid) => read(pid, "environ").includes(mark) || read(pid, "cmdline").includes(mark))
    // The compiler cache's server: the first build starts it, and every run uses it.
    .filter((pid) => read(pid, "comm").trim() !== "sccache")

/** Held here: a guard takes its input's end for the end of this process. */
const guards: Array<Bun.Subprocess<"pipe", "ignore", "ignore">> = []

/** Once this process is gone, ends every process that carries `mark`. */
export function guard(mark: string): void {
  if (process.platform !== "linux") return
  const child = Bun.spawn([process.execPath, import.meta.path, mark], {
    // Not this one's: a guard that carried a run's mark would be ended by the run's.
    env: { PATH: process.env.PATH ?? "" },
    stdin: "pipe",
    stdout: "ignore",
    stderr: "ignore",
    detached: true,
  })
  child.unref()
  guards.push(child)
}

/**
 * A prefix in `dir` for this process's home folders, guarded: once this process is
 * gone, what names one is ended and the folders are removed.
 */
export function ownHomes(dir: string): string {
  const prefix = join(dir, `throne-e2e-${crypto.randomUUID().slice(0, 8)}-`)
  guard(prefix)
  return prefix
}

if (import.meta.main) {
  const mark = process.argv[2] ?? ""
  const homes = /\/throne-e2e-[0-9a-f]{8}-$/.test(mark)
  if (!homes && !/^THRONE_(TEST_RUN|SOAK)=[0-9a-f]{8}$/.test(mark)) throw new Error("no run named")
  for await (const _ of Bun.stdin.stream()) {
    // Nothing is written: this ends when the run does.
  }
  // More than once: one of them may have been starting another.
  for (let quiet = 0, looks = 0; quiet < 2 && looks < 50; looks++) {
    const left = carrying(mark)
    quiet = left.length === 0 ? quiet + 1 : 0
    for (const pid of left) {
      try {
        process.kill(pid, "SIGKILL")
      } catch {}
    }
    await Bun.sleep(100)
  }
  if (homes)
    for (const name of readdirSync(dirname(mark)))
      if (name.startsWith(basename(mark)))
        rmSync(join(dirname(mark), name), { recursive: true, force: true })
}
