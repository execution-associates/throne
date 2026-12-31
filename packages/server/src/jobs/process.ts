import { agentMachine, signalWork, supervisedWork } from "../agent-machine.ts"
// A part's script as this machine runs it: a process of Bun's in the revision's folder, in a group
// of its own that dies with throne. What is asked of it, and what is kept of what it says, is the
// runner's (runner.ts).
import { homedir } from "node:os"
import { bothVariables } from "@throne/protocol"
import { supervise } from "../commands.ts"
import { bun } from "./build.ts"
import { starterFile } from "./former-name.ts"

/** A script going, as the runner holds it. */
export interface ScriptProcess {
  /** Its group, too. */
  readonly pid: number
  readonly stdout: ReadableStream<Uint8Array>
  readonly stderr: ReadableStream<Uint8Array>
  readonly exited: Promise<number>
  readonly exitCode: number | null
  readonly signalCode: string | number | null
  /** Lets it start: until then it only stands ready, so that one cancelled meanwhile never runs. */
  readonly begin: () => void
  /** It has ended: what was held for it is let go. */
  readonly release: () => void
  /** Ends it, and what it started. */
  readonly signal?: (name: "SIGTERM" | "SIGKILL") => void
  readonly kill: () => void
}

const shellQuote = (value: string) => `'${value.replace(/'/g, `'\\''`)}'`

/** Starts the script in `dir`, with `env` beside what every program has. */
export function startScript(dir: string, env: Readonly<Record<string, string>>): ScriptProcess {
  const runner = bun()
  const line = [...runner.command, starterFile].map(shellQuote).join(" ")
  const work = supervisedWork(
    supervise,
    agentMachine ? `exec ${line}` : line,
    dir,
    bothVariables({ ...runner.env, ...env }),
  )
  const proc = Bun.spawn(work.argv, {
    cwd: work.cwd,
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
    detached: true,
    env: agentMachine
      ? {}
      : bothVariables({
          HOME: homedir(),
          PATH: process.env.PATH ?? "/usr/bin:/bin",
          LANG: process.env.LANG ?? "C.UTF-8",
          ...runner.env,
          ...env,
        }),
  })
  return {
    pid: proc.pid,
    stdout: proc.stdout,
    stderr: proc.stderr,
    exited: proc.exited,
    get exitCode() {
      return proc.exitCode
    },
    get signalCode() {
      return proc.signalCode
    },
    begin: () => {
      proc.stdin.write(work.start)
      proc.stdin.flush()
    },
    release: () => {
      try {
        proc.stdin.end()
      } catch {}
    },
    ...(agentMachine
      ? { signal: (name: "SIGTERM" | "SIGKILL") => signalWork(proc.stdin, name) }
      : {}),
    kill: () => {
      if (agentMachine) return signalWork(proc.stdin, "SIGKILL")
      try {
        process.kill(-proc.pid, "SIGKILL")
      } catch {}
    },
  }
}
