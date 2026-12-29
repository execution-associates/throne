// What uses most of the machine's CPU, RAM and disk, for the footer's tips. Read
// from the moment throne starts, so a tip opens on an answer, and again now and
// then: processes every minute, folders every two hours, since walking a full
// disk takes minutes. The folders' last reading is kept across restarts.
//
// "bun ×76" says nothing on a machine of containers, so a process counts towards
// its container or its systemd service where it has one, and towards its program
// otherwise. Agents' terminals share one service (hc-hold), so theirs count by program.
import { readdir, readFile, statfs, stat } from "node:fs/promises"
import { availableParallelism, homedir } from "node:os"
import { basename, dirname } from "node:path"
import { readMemory } from "./host-stats.ts"

export interface TopRow {
  readonly name: string
  /** What it is: "container", "service", "12 processes". */
  readonly detail?: string
  /** Its share of the whole machine: every core, all RAM, the disk's size. */
  readonly percent: number
  readonly bytes?: number
}

export interface TopList {
  readonly asOf: string
  readonly rows: ReadonlyArray<TopRow>
  readonly err?: string
}

/** A list is absent until its first reading is in. */
export interface HostTops {
  readonly cpu?: TopList
  readonly ram?: TopList
  readonly disk?: TopList
}

const rowsShown = 8
const processesEveryMs = 60_000
/** The first CPU reading needs two samples; this far apart they are quick and still fair. */
const firstWindowMs = 2_000
const foldersEveryMs = 2 * 60 * 60_000
/** A kept reading younger than this is not taken again at a restart. */
const foldersFreshMs = 60 * 60_000
/** Clock ticks a second in /proc/<pid>/stat: 100 on every Linux build in use. */
const ticksPerSecond = 100

const tenth = (value: number) => Math.round(value * 10) / 10

// ---- processes ---------------------------------------------------------------------

export interface Owner {
  readonly name: string
  readonly kind: "container" | "service" | "program"
}

/** Units that only hold other things: what is in them is named by its program. */
const holders = /^(user@|session-|init\.scope|hc-hold-|docker-|libpod-|cri-)/

/** Whose a process is, from its cgroup v2 path and its program's name. */
export const ownerOf = (cgroup: string, program: string): Owner => {
  const parts = cgroup.split("/")
  for (const part of parts) {
    const container = /^lxc\.payload\.(.+)$/.exec(part)?.[1]
    if (container) return { name: container, kind: "container" }
  }
  const unit = parts.findLast((part) => /\.(service|scope)$/.test(part))
  if (unit && !holders.test(unit))
    return {
      name: unit
        .replace(/\.(service|scope)$/, "")
        .replace(/\\x([0-9a-f]{2})/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16))),
      kind: "service",
    }
  // Node names its main thread, and that is the name the kernel keeps.
  return { name: program.replace(/^node-MainThread$/, "node"), kind: "program" }
}

interface Process {
  /** Its pid and start time: a pid used again is another process. */
  readonly id: string
  readonly owner: Owner
  /** CPU ticks it has used since it started. */
  readonly ticks: number
  /** Memory of its own, without the files and libraries it shares. */
  readonly bytes: number
  /** Memory it shares with other processes: a database's buffers, a VM's RAM. */
  readonly shared: number
}

const readProcess = async (pid: string): Promise<Process | undefined> => {
  try {
    const line = await readFile(`/proc/${pid}/stat`, "utf8")
    // The name is in brackets and may hold any character, so the fields count from the last one.
    const close = line.lastIndexOf(")")
    const fields = line.slice(close + 2).split(" ")
    // kthreadd's children: the kernel's own threads.
    if (pid === "2" || fields[1] === "2") return undefined
    const [status, cgroup] = await Promise.all([
      readFile(`/proc/${pid}/status`, "utf8"),
      readFile(`/proc/${pid}/cgroup`, "utf8"),
    ])
    return {
      id: `${pid}:${fields[19]}`,
      owner: ownerOf(
        /^0::(.*)$/m.exec(cgroup)?.[1] ?? "",
        line.slice(line.indexOf("(") + 1, close),
      ),
      ticks: Number(fields[11]) + Number(fields[12]),
      bytes: Number(/^RssAnon:\s+(\d+)/m.exec(status)?.[1] ?? 0) * 1024,
      shared: Number(/^RssShmem:\s+(\d+)/m.exec(status)?.[1] ?? 0) * 1024,
    }
  } catch {
    // It ended while it was read.
    return undefined
  }
}

const readProcesses = async (): Promise<ReadonlyArray<Process>> => {
  const pids = (await readdir("/proc")).filter((name) => /^\d+$/.test(name))
  const found: Array<Process> = []
  // A few at a time: thousands of reads at once would hold up everything else throne does.
  for (let at = 0; at < pids.length; at += 32)
    for (const one of await Promise.all(pids.slice(at, at + 32).map(readProcess)))
      if (one) found.push(one)
  return found
}

interface Share {
  readonly owner: Owner
  readonly value: number
}

/** Shares added up by whose they are, the largest first. */
export const topOf = (
  shares: ReadonlyArray<Share>,
  row: (value: number) => Pick<TopRow, "percent" | "bytes">,
): ReadonlyArray<TopRow> => {
  const sums = new Map<string, { owner: Owner; value: number; count: number }>()
  for (const { owner, value } of shares) {
    if (!(value > 0)) continue
    const key = `${owner.kind}:${owner.name}`
    const sum = sums.get(key) ?? { owner, value: 0, count: 0 }
    sums.set(key, { owner, value: sum.value + value, count: sum.count + 1 })
  }
  return [...sums.values()]
    .sort((a, b) => b.value - a.value)
    .slice(0, rowsShown)
    .map(({ owner, value, count }) => ({
      name: owner.name,
      ...(owner.kind !== "program"
        ? { detail: owner.kind }
        : count > 1
          ? { detail: `${count} processes` }
          : {}),
      ...row(value),
    }))
    .filter((one) => one.percent > 0)
}

/**
 * Each process's own memory, and what its owner's share counted once, with the
 * first of them. A container's cgroup says how much that is, files it keeps in
 * memory included; elsewhere it is the most any one process has of it, since
 * every process of a database maps the same buffers.
 */
export const memoryShares = (
  all: ReadonlyArray<Pick<Process, "owner" | "bytes" | "shared">>,
  containers: ReadonlyMap<string, number>,
): ReadonlyArray<Share> => {
  const key = (owner: Owner) => `${owner.kind}:${owner.name}`
  const shared = new Map<string, number>()
  for (const one of all)
    shared.set(key(one.owner), Math.max(shared.get(key(one.owner)) ?? 0, one.shared))
  for (const [name, bytes] of containers) shared.set(`container:${name}`, bytes)
  return all.map(({ owner, bytes }) => {
    const once = shared.get(key(owner)) ?? 0
    shared.delete(key(owner))
    return { owner, value: bytes + once }
  })
}

/** The shared memory of each container among `all`, where its cgroup says. */
const containersShared = async (all: ReadonlyArray<Process>) => {
  const names = new Set(
    all.filter(({ owner }) => owner.kind === "container").map(({ owner }) => owner.name),
  )
  const found = new Map<string, number>()
  await Promise.all(
    [...names].map(async (name) => {
      const file = `/sys/fs/cgroup/lxc.payload.${name}/memory.stat`
      const bytes = /^shmem (\d+)/m.exec(await readFile(file, "utf8").catch(() => ""))?.[1]
      if (bytes) found.set(name, Number(bytes))
    }),
  )
  return found
}

const cpuRow = (percent: number) => ({ percent: tenth(percent) })
/** Shares of the same RAM the footer's total is. */
const ramRowOf = async () => {
  const { total } = await readMemory()
  return (bytes: number) => ({ percent: tenth((bytes / total) * 100), bytes })
}

/** RAM no process owns but the footer counts as used: files kept in memory, and ZFS's cache. */
const unownedMemory = async (
  ramRow: (bytes: number) => Pick<TopRow, "percent" | "bytes">,
): Promise<ReadonlyArray<TopRow>> => {
  const mounts = await readFile("/proc/mounts", "utf8").catch(() => "")
  const folders = mounts
    .split("\n")
    .map((line) => line.split(" "))
    .filter(([, , type]) => type === "tmpfs")
    .map(([, folder]) => folder!)
  const held = await Promise.all(
    [...new Set(folders)].map(async (name) => {
      const fs = await statfs(name).catch(() => undefined)
      return { name, detail: "files in memory", bytes: fs ? (fs.blocks - fs.bfree) * fs.bsize : 0 }
    }),
  )
  // In a container with a meminfo of its own, the cache is the host's and none of this RAM.
  const arc = mounts.includes(" /proc/meminfo ")
    ? ""
    : await readFile("/proc/spl/kstat/zfs/arcstats", "utf8").catch(() => "")
  return [
    ...held,
    {
      name: "ZFS",
      detail: "disk cache",
      bytes: Number(/^size\s+\d+\s+(\d+)/m.exec(arc)?.[1] ?? 0),
    },
  ].map(({ name, detail, bytes }) => ({ name, detail, ...ramRow(bytes) }))
}

/** Where there is no /proc (a Mac), `ps` has both; its CPU figure is already a recent average. */
const readPs = async () => {
  const child = Bun.spawn(["ps", "-axo", "pcpu=,rss=,comm="], {
    // A decimal point, whatever the language.
    env: { ...process.env, LC_ALL: "C" },
    stdout: "pipe",
    stderr: "ignore",
  })
  const text = await new Response(child.stdout).text()
  if ((await child.exited) !== 0) throw new Error("ps failed")
  return text.split("\n").flatMap((line) => {
    const [, cpu, kb, path] = /^\s*([\d.]+)\s+(\d+)\s+(.+)$/.exec(line) ?? []
    if (path === undefined) return []
    const name = /\/([^/]+)\.app\//.exec(path)?.[1] ?? basename(path)
    return [
      { owner: { name, kind: "program" as const }, cpu: Number(cpu), bytes: Number(kb) * 1024 },
    ]
  })
}

// ---- folders -----------------------------------------------------------------------

/** One folder holding this much of its parent is where the space is, so it is named instead. */
const most = 0.7

/**
 * The largest folders of a `du` listing, none inside another. The way down to
 * the home folder is always opened, since "/home" says nothing; any other
 * folder is, while one folder in it holds most of it.
 */
export const largestFolders = (
  sizes: ReadonlyMap<string, number>,
  root: string,
  home: string,
): ReadonlyArray<{ readonly path: string; readonly bytes: number }> => {
  const children = new Map<string, Array<string>>()
  for (const path of sizes.keys())
    if (path !== root) {
      const parent = dirname(path)
      children.set(parent, [...(children.get(parent) ?? []), path])
    }
  const open = (path: string): ReadonlyArray<string> => {
    const inside = children.get(path) ?? []
    if (path === root || path === home || home.startsWith(`${path}/`)) return inside.flatMap(open)
    const largest = inside.find((one) => sizes.get(one)! >= sizes.get(path)! * most)
    return largest ? open(largest) : [path]
  }
  return open(root)
    .map((path) => ({ path, bytes: sizes.get(path)! }))
    .sort((a, b) => b.bytes - a.bytes)
}

/** `du -k`'s lines, as bytes by folder. */
export const duSizes = (text: string): ReadonlyMap<string, number> =>
  new Map(
    text.split("\n").flatMap((line): Array<[string, number]> => {
      const [, kb, path] = /^(\d+)\s+(.+)$/.exec(line) ?? []
      return path === undefined ? [] : [[path, Number(kb) * 1024]]
    }),
  )

/** The top of the disk `folder` is on: as far up as the folders are on the same one. */
const diskRoot = async (folder: string): Promise<string> => {
  const { dev } = await stat(folder)
  let at = folder
  while (dirname(at) !== at && (await stat(dirname(at))).dev === dev) at = dirname(at)
  return at
}

export const readFolders = async (signal: AbortSignal): Promise<ReadonlyArray<TopRow>> => {
  const home = homedir()
  const root = await diskRoot(home)
  // Last in line for the CPU and the disk: nobody waits on it.
  const child = Bun.spawn(
    [
      ...(Bun.which("nice") ? ["nice", "-n", "19"] : []),
      ...(Bun.which("ionice") ? ["ionice", "-c", "3"] : []),
      "du",
      "-xk",
      "-d5",
      "-t256M",
      root,
    ],
    { stdout: "pipe", stderr: "ignore", signal },
  )
  // It exits 1 for any folder it may not read, and says the rest all the same.
  const sizes = duSizes(await new Response(child.stdout).text())
  await child.exited
  const fs = await statfs(root)
  const used = (fs.blocks - fs.bfree) * fs.bsize
  const size = used + fs.bavail * fs.bsize
  const row = (name: string, bytes: number, detail?: string): TopRow => ({
    name,
    ...(detail ? { detail } : {}),
    percent: tenth((bytes / size) * 100),
    bytes,
  })
  const read = sizes.get(root)
  // A disk with less than the threshold on it lists nothing, its root included.
  if (read === undefined && used > 1024 ** 3) throw new Error("du listed no folders")
  const unread = used - (read ?? used)
  return [
    ...largestFolders(sizes, root, home).map(({ path, bytes }) =>
      row(path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path, bytes),
    ),
    // Other users' folders, a container store's images: used, but not this user's to look into.
    // Where the home is a volume of its own, the disk's other volumes were not walked either.
    ...(unread > size / 100
      ? [row(root === "/" ? "Not readable by throne" : `Outside ${root}, or not readable`, unread)]
      : []),
  ]
    .sort((a, b) => b.bytes! - a.bytes!)
    .slice(0, rowsShown)
}

// ---- kept --------------------------------------------------------------------------

export interface HostTopOptions {
  /** Keeps the folders' last reading across restarts (the database). */
  readonly kept?: {
    readonly load: () => Promise<TopList | undefined>
    readonly save: (list: TopList) => Promise<void>
  }
  readonly folders?: (signal: AbortSignal) => Promise<ReadonlyArray<TopRow>>
  readonly now?: () => number
}

export class HostTop {
  private tops: HostTops = {}
  private before: { readonly at: number; readonly ticks: ReadonlyMap<string, number> } | undefined
  private readonly stopped = new AbortController()
  private readonly timers = new Set<ReturnType<typeof setTimeout>>()
  private readonly now: () => number

  constructor(private readonly options: HostTopOptions = {}) {
    this.now = options.now ?? Date.now
  }

  read(): HostTops {
    return this.tops
  }

  start(): void {
    void this.processes()
    void this.firstFolders()
    // A walk half done does not outlive throne.
    process.once("exit", () => this.stop())
  }

  stop(): void {
    this.stopped.abort()
    for (const timer of this.timers) clearTimeout(timer)
    this.timers.clear()
  }

  /** Each reading sets the next going, so a slow one never overlaps itself. */
  private later(ms: number, run: () => Promise<void>): void {
    if (this.stopped.signal.aborted) return
    const timer = setTimeout(() => {
      this.timers.delete(timer)
      void run()
    }, ms)
    timer.unref()
    this.timers.add(timer)
  }

  private list(rows: ReadonlyArray<TopRow>): TopList {
    return { asOf: new Date(this.now()).toISOString(), rows }
  }

  private failed(error: unknown): TopList {
    return { ...this.list([]), err: error instanceof Error ? error.message : String(error) }
  }

  private async processes(): Promise<void> {
    let next = processesEveryMs
    try {
      const ramRow = await ramRowOf()
      if (process.platform !== "linux") {
        const all = await readPs()
        const cores = availableParallelism()
        this.tops = {
          ...this.tops,
          cpu: this.list(
            topOf(
              all.map((one) => ({ ...one, value: one.cpu / cores })),
              cpuRow,
            ),
          ),
          ram: this.list(
            topOf(
              all.map((one) => ({ ...one, value: one.bytes })),
              ramRow,
            ),
          ),
        }
      } else {
        const at = performance.now()
        const all = await readProcesses()
        const before = this.before
        this.before = { at, ticks: new Map(all.map((one) => [one.id, one.ticks])) }
        const ram = [
          ...topOf(memoryShares(all, await containersShared(all)), ramRow),
          ...(await unownedMemory(ramRow)).filter((one) => one.percent > 0),
        ]
        this.tops = {
          ...this.tops,
          ram: this.list(ram.sort((a, b) => b.bytes! - a.bytes!).slice(0, rowsShown)),
        }
        if (before) {
          const every = ((at - before.at) / 1000) * ticksPerSecond * availableParallelism()
          // One that started since counts whole.
          const shares = all.map(({ id, owner, ticks }) => ({
            owner,
            value: ((ticks - (before.ticks.get(id) ?? 0)) / every) * 100,
          }))
          this.tops = { ...this.tops, cpu: this.list(topOf(shares, cpuRow)) }
        } else next = firstWindowMs
      }
    } catch (error) {
      this.tops = { ...this.tops, cpu: this.failed(error), ram: this.failed(error) }
    }
    this.later(next, () => this.processes())
  }

  private async firstFolders(): Promise<void> {
    const kept = await this.options.kept?.load().catch(() => undefined)
    if (kept) this.tops = { ...this.tops, disk: kept }
    const age = kept ? this.now() - Date.parse(kept.asOf) : Infinity
    if (age < foldersFreshMs) this.later(foldersEveryMs - age, () => this.folders())
    else await this.folders()
  }

  private async folders(): Promise<void> {
    try {
      const rows = await (this.options.folders ?? readFolders)(this.stopped.signal)
      if (this.stopped.signal.aborted) return
      const disk = this.list(rows)
      this.tops = { ...this.tops, disk }
      await this.options.kept?.save(disk).catch(() => undefined)
    } catch (error) {
      // An older reading still says more than none.
      if (!this.tops.disk?.rows.length) this.tops = { ...this.tops, disk: this.failed(error) }
    }
    this.later(foldersEveryMs, () => this.folders())
  }
}
