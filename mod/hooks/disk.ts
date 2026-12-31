// The warning that a disk the agent works on is filling up: which levels are told, once each, and
// in what words. The mod measures with `df` (its engine has no statfs); the omp extension measures
// with statfs and is given this file's own code (packages/server/src/omp-live.ts), so it imports
// nothing.

/** How full, in percent, a disk is before its agent is told. THRONE_DISK_WARN sets another. */
export const DISK_WARN_AT = 85
/** The levels told again, above the first. */
const HIGHER = [90, 95]
/** How far under a told level a disk must fall before that level is told again. */
const FALLEN = 3
/** A disk is measured this often at most. */
export const DISK_EVERY_MS = 60_000
/** How long a measurement may take before it is given up. */
export const DISK_TIME_MS = 1000

/** One folder the agent works in, measured: the filesystem it is on and that filesystem's bytes. */
export interface DiskFolder {
  /** What names the filesystem: two folders with the same id are on the same one. */
  id: string
  /** "working folder", "home folder" or "temp folder". */
  role: string
  path: string
  used: number
  /** What an ordinary user can still write. */
  available: number
  /** Whether the agent can write there: a read-only image that is full is no warning. */
  writable: boolean
}

/** THRONE_DISK_WARN: a percentage, or `off` (also 0). 0 is off; anything else is the default. */
export function diskWarnAt(value: string | undefined): number {
  const said = (value ?? "").trim().toLowerCase().replace(/%$/, "")
  if (said === "off" || said === "0") return 0
  const at = Number(said)
  return Number.isInteger(at) && at >= 1 && at <= 100 ? at : DISK_WARN_AT
}

/** Percent used as `df` works it out, rounded up; undefined for a filesystem with no size. */
export function diskPercent(used: number, available: number): number | undefined {
  const all = used + Math.max(0, available)
  return used >= 0 && all > 0 ? Math.ceil((used * 100) / all) : undefined
}

/** The one filesystem in `df -Pk <folder>`'s output, on Linux or macOS. */
export function parseDf(
  stdout: string,
): { id: string; used: number; available: number } | undefined {
  const line = stdout.trim().split("\n").slice(1).join(" ")
  const found = /^(.+?)\s+\d+\s+(\d+)\s+(-?\d+)\s+(?:\d+%|-)\s+(\/.*)$/.exec(line)
  if (!found) return undefined
  return {
    id: `${found[1]} ${found[4]}`,
    used: Number(found[2]) * 1024,
    available: Math.max(0, Number(found[3])) * 1024,
  }
}

const size = (bytes: number): string => {
  const gb = bytes / 1024 ** 3
  if (gb >= 10) return `${Math.floor(gb)} GB`
  if (gb >= 1) return `${Math.floor(gb * 10) / 10} GB`
  return `${Math.floor(bytes / 1024 ** 2)} MB`
}

const listed = (words: string[]): string =>
  words.length < 2 ? (words[0] ?? "") : `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`

/**
 * One session's watch. `check` answers the note to hand the agent, or undefined: a level is told
 * once, and again only after the disk fell clearly below it. It never throws.
 */
export function diskWatch(
  measure: () => Promise<DiskFolder[]>,
  at: number,
  now: () => number = Date.now,
) {
  const told = new Map<string, number>()
  const levels = at > 0 ? [at, ...HIGHER.filter((level) => level > at)] : []
  let measuredAt: number | undefined
  let measuring: Promise<void> | undefined
  let folders: DiskFolder[] = []

  function note(): string | undefined {
    const disks = new Map<string, { first: DiskFolder; roles: string[]; writable: boolean }>()
    for (const folder of folders) {
      const disk = disks.get(folder.id)
      if (disk) {
        disk.roles.push(folder.role)
        disk.writable ||= folder.writable
      } else
        disks.set(folder.id, { first: folder, roles: [folder.role], writable: folder.writable })
    }
    const lines: string[] = []
    let most = 0
    for (const [id, { first, roles, writable }] of disks) {
      const percent = diskPercent(first.used, first.available)
      if (percent === undefined) continue
      let said = told.get(id) ?? 0
      while (said > 0 && percent <= said - FALLEN) {
        said = levels.findLast((level) => level < said) ?? 0
      }
      const level = levels.findLast((one) => one <= percent) ?? 0
      // Not writable anywhere: a mounted image or a snapshot, full by its nature.
      const tell = level > said && writable
      told.set(id, tell ? level : said)
      if (!tell) continue
      most = Math.max(most, percent)
      lines.push(
        `The disk of your ${listed(roles)} (${first.path}) is ${percent}% full, ${size(first.available)} left.`,
      )
    }
    if (lines.length === 0) return undefined
    return [
      `[throne disk] ${lines.join(" ")}`,
      "Avoid writing large files. Clean up what you made yourself and no longer need (build output, downloads, temp files, finished worktrees).",
      "Don't delete what you didn't make without asking the person, and tell the person if the disk stays this full.",
      ...(most >= 95 ? ["Don't start anything large."] : []),
    ].join(" ")
  }

  return {
    async check(): Promise<string | undefined> {
      if (levels.length === 0) return undefined
      if (!measuring && (measuredAt === undefined || now() - measuredAt >= DISK_EVERY_MS)) {
        measuredAt = now()
        measuring = measure()
          .then(
            (found) => void (folders = found),
            () => void (folders = []),
          )
          .finally(() => (measuring = undefined))
      }
      await measuring
      return note()
    },
    /** A resumed or compacted conversation may have lost the note: it is told once more. */
    forget(): void {
      told.clear()
    },
  }
}
