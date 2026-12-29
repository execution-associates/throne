// Which process wrote the status file, so that `throne devices` can tell whether it is still
// there: a killed server leaves its last word behind, and a pid alone is given out again.
import { readFileSync } from "node:fs"

/** When the process of this id started, or undefined when there is none. */
export function startOf(pid: number): string | undefined {
  try {
    if (process.platform === "linux") {
      const stat = readFileSync(`/proc/${pid}/stat`, "utf8")
      // The name is in brackets and may hold any character, so the fields count from the last one.
      const [state, ...fields] = stat.slice(stat.lastIndexOf(")") + 2).split(" ")
      // A killed one that nobody has collected yet is gone all the same.
      if (state === "Z" || state === "X") return undefined
      // Ticks since the machine came up, so which time it came up goes with them.
      const boot = readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim()
      return `${boot} ${fields[18]}`
    }
    const ps = Bun.spawnSync(["/bin/ps", "-o", "state=,lstart=", "-p", String(pid)], {
      // The server and the shell that asks must write the date the same way.
      env: { LC_ALL: "C", TZ: "UTC" },
    })
    const [state, ...started] = ps.stdout.toString().trim().split(/\s+/)
    return ps.success && !state!.startsWith("Z") ? started.join(" ") : undefined
  } catch {
    return undefined
  }
}

export interface Writer {
  readonly pid: number
  readonly started: string
}

export function thisProcess(): Writer | undefined {
  const started = startOf(process.pid)
  return started === undefined ? undefined : { pid: process.pid, started }
}

export const isRunning = ({ pid, started }: Writer) => startOf(pid) === started
