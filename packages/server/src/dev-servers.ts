// What an agent leaves serving when it is archived or deleted. Its terminal
// takes the processes under it along, but not an isb sandbox its dev server
// runs in, a `systemd-run --user` service, which starts that sandbox again when
// it stops, a server that left the terminal's session, or a `tailscale serve
// --bg` route, which tailscaled keeps across restarts.
//
// Only what is surely the agent's own is stopped: servers started from its
// terminal in its folder, and the transient services in, and sandboxes that
// mount, the worktree or scratch folder throne made for it. Those two only
// while no other live terminal works in there, asked again before each stop:
// a sandbox takes its time, and the agent can be back by then. An
// installed service is someone's decision and stays. A sandbox is stopped, never
// deleted, so a resumed agent brings it up as it was.
import { worktreesOf } from "./worktrees.ts"
import { readFile, readlink, realpath } from "node:fs/promises"
import { basename, dirname, join } from "node:path"
import type { Terminal } from "@throne/protocol"

export type Exec = (argv: ReadonlyArray<string>) => Promise<{ code: number; stdout: string }>

const exec: Exec = async (argv) => {
  try {
    const child = Bun.spawn([...argv], {
      cwd: "/",
      stdin: "ignore",
      stdout: "pipe",
      stderr: "ignore",
      timeout: 120_000,
    })
    const [stdout, code] = await Promise.all([new Response(child.stdout).text(), child.exited])
    return { code, stdout }
  } catch {
    // A machine without isb, tailscale or ss has none of what they would list.
    return { code: 127, stdout: "" }
  }
}

interface Device {
  readonly type?: string
  readonly source?: string
  readonly listen?: string
  readonly bind?: string
}
export interface Sandbox {
  readonly name: string
  readonly status: string
  readonly devices?: Readonly<Record<string, Device>>
}

/** Whether `path` is `folder` or in it. */
export const within = (folder: string, path: string): boolean =>
  path === folder || path.startsWith(`${folder.replace(/\/+$/, "")}/`)

/** A path with its links followed, also once its last folders are gone, as a deleted worktree's are. */
const resolved = async (path: string): Promise<string> => {
  try {
    return await realpath(path)
  } catch {
    const parent = dirname(path)
    return parent === path ? path : join(await resolved(parent), basename(path))
  }
}

const json = <A>(text: string, otherwise: A): A => {
  try {
    return (JSON.parse(text) as A | null) ?? otherwise
  } catch {
    return otherwise
  }
}

/** The host folders a sandbox mounts; a volume's source is a name, not a path. */
const mounts = (box: Sandbox): ReadonlyArray<string> =>
  Object.values(box.devices ?? {}).flatMap((one) =>
    one.type === "disk" && one.source?.startsWith("/") ? [one.source] : [],
  )

/** The ports a sandbox publishes on this machine. */
const published = (box: Sandbox): ReadonlyArray<number> =>
  Object.values(box.devices ?? {}).flatMap((one) => {
    if (one.type !== "proxy" || one.bind === "guest") return []
    const port = Number(one.listen?.split(":").at(-1))
    return Number.isInteger(port) ? [port] : []
  })

/** Each listening TCP port with the processes (this user's) that hold it, from `ss -ltnpH`. */
export const listeners = (text: string): Map<number, Array<number>> => {
  const found = new Map<number, Array<number>>()
  for (const line of text.split("\n")) {
    const port = Number(line.trim().split(/\s+/)[3]?.split(":").at(-1))
    if (!Number.isInteger(port) || port === 0) continue
    const pids = [...line.matchAll(/pid=(\d+)/g)].map((one) => Number(one[1]))
    found.set(port, [...(found.get(port) ?? []), ...pids])
  }
  return found
}

/**
 * The running transient services with a working directory, from `systemctl show`: blank-line separated blocks of `Key=value`.
 */
const transientServices = (text: string): ReadonlyArray<{ id: string; cwd: string }> =>
  text.split(/\n\s*\n/).flatMap((block) => {
    const value = (key: string) => new RegExp(`^${key}=(.*)$`, "m").exec(block)?.[1] ?? ""
    const [id, cwd] = [value("Id"), value("WorkingDirectory").replace(/^!/, "")]
    const running = ["active", "activating", "reloading"].includes(value("ActiveState"))
    return id && cwd.startsWith("/") && running && value("Transient") === "yes" ? [{ id, cwd }] : []
  })

interface ServeConfig {
  readonly TCP?: Record<string, { HTTPS?: boolean; HTTP?: boolean; TCPForward?: string } | null>
  readonly Web?: Record<string, { Handlers?: Record<string, { Proxy?: string }> } | null>
}

const loopbackPort = (target: string | undefined): number | undefined => {
  const at = /^(?:[a-z+]+:\/\/)?(?:127\.0\.0\.1|localhost|\[::1\]):(\d+)(?:\/|$)/.exec(target ?? "")
  return at ? Number(at[1]) : undefined
}

/**
 * The `tailscale serve` flags of the routes that lead only to `ports`. One that
 * also serves something else on another path stays.
 */
export const routesTo = (config: ServeConfig, ports: ReadonlySet<number>): Array<string> =>
  Object.entries(config.TCP ?? {}).flatMap(([port, tcp]) => {
    const targets = tcp?.TCPForward
      ? [loopbackPort(tcp.TCPForward)]
      : Object.entries(config.Web ?? {})
          .filter(([host]) => host.endsWith(`:${port}`))
          .flatMap(([, web]) => Object.values(web?.Handlers ?? {}))
          .map((one) => loopbackPort(one.Proxy))
    if (targets.length === 0 || !targets.every((one) => one !== undefined && ports.has(one)))
      return []
    return [`--${tcp?.TCPForward ? "tcp" : tcp?.HTTP ? "http" : "https"}=${port}`]
  })

export interface DevServersDeps {
  readonly terminals: () => ReadonlyArray<Terminal>
  readonly log: (line: string) => void
  readonly exec?: Exec
  /** How long a server has to end on SIGTERM, and the agent's splits to leave the fleet. */
  readonly graceMs?: number
}

export class DevServers {
  private readonly exec: Exec
  /** The folders being cleaned up, so that an agent coming back to one waits. */
  private readonly pending = new Map<Promise<void>, string>()
  constructor(private readonly deps: DevServersDeps) {
    this.exec = deps.exec ?? exec
  }

  /**
   * Resolves once no cleanup of a folder at, in or around `cwd` is under way, or
   * after `most` ms: past that, the cleanup finds the folder in use and stops there.
   */
  async settled(cwd: string, most = 45_000): Promise<void> {
    const at = await resolved(cwd)
    const under = [...this.pending]
      .filter(([, one]) => within(one, at) || within(at, one))
      .map(([did]) => did)
    if (under.length > 0) await Promise.race([Promise.all(under), Bun.sleep(most)])
  }

  /**
   * Read while the agent's terminal still runs: a server that ends with it can
   * leave its route behind, and then nothing says whose that was. The answer
   * stops what is left, to be called once the terminal has ended.
   */
  async of(agent: Terminal): Promise<() => Promise<void>> {
    // Another machine's sandboxes and routes are not this one's to stop.
    if (agent.address.includes("/")) return async () => {}
    const made = agent.labels["throne.checkout"] || agent.labels["throne.scratch"]
    const at = made || agent.cwd
    if (!at) return async () => {}
    // An agent of several repositories works in each of its worktrees too.
    const places = await Promise.all(
      [
        { path: at, own: Boolean(made) },
        ...worktreesOf(agent.labels).map(({ path }) => ({ path, own: true })),
      ].map(async ({ path, own }) => {
        const folder = await resolved(path)
        return { folder, own, started: await this.startedBy(agent.address, folder) }
      }),
    )
    return async () => {
      // One after another: they can share a port or a route.
      const did = (async () => {
        for (const { folder, own, started } of places) await this.stop(agent, folder, own, started)
      })()
      const over = did.catch(() => {}).finally(() => this.pending.delete(over))
      this.pending.set(over, places[0]!.folder)
      return did
    }
  }

  /**
   * The servers started from a terminal, in its folder: their ports, and the
   * processes that hold them. The folder counts because the environment alone
   * can be inherited: a tmux server or a daemon hands on its first user's.
   */
  private async startedBy(address: string, folder: string): Promise<Map<number, Array<number>>> {
    const found = new Map<number, Array<number>>()
    for (const [port, pids] of listeners((await this.exec(["ss", "-ltnpH"])).stdout)) {
      const own = []
      for (const pid of pids) {
        if (!(await startedIn(pid, address))) continue
        const cwd = await readlink(`/proc/${pid}/cwd`).catch(() => undefined)
        if (cwd && within(folder, cwd)) own.push(pid)
      }
      if (own.length > 0) found.set(port, own)
    }
    return found
  }

  private async stop(
    agent: Terminal,
    folder: string,
    /** Whether throne made the folder for this agent, so what runs on it is the agent's. */
    made: boolean,
    started: Map<number, Array<number>>,
  ): Promise<void> {
    await this.splitsGone(agent)
    const free = async () => !(await this.others(agent)).some((cwd) => within(folder, cwd))
    // What its own terminal started is its own in a shared folder too; the rest is not.
    const ports = new Set(started.keys())
    const alone = made && (await free())
    const services = alone ? await this.services(folder) : []
    const { own: boxes, rest } = alone
      ? await this.sandboxes(folder, await this.others(agent))
      : { own: [], rest: [] }
    const listening = listeners((await this.exec(["ss", "-ltnpH"])).stdout)
    for (const [port, pids] of listening)
      for (const pid of pids) if (await runsIn(pid, services)) ports.add(port)
    // A stopped sandbox keeps its ports in its config; by now one can be another's.
    const elsewhere = new Set([...listening.keys(), ...rest.flatMap(published)])
    for (const box of boxes)
      for (const port of published(box))
        if (box.status === "Running" || !elsewhere.has(port)) ports.add(port)

    const did: Array<string> = []
    const run = async (what: string, argv: ReadonlyArray<string>, surely = false) => {
      if (!surely && !(await free())) return
      const { code } = await this.exec(argv)
      did.push(code === 0 ? what : `failed: ${argv.join(" ")}`)
    }
    // First: a service that restarts would bring back what is stopped under it.
    await Promise.all(
      services.map((one) => run(`stopped ${one}`, ["systemctl", "--user", "stop", one])),
    )
    if (ports.size > 0) {
      const config = await this.exec(["tailscale", "serve", "status", "--json"])
      const serving = json<ServeConfig>(config.stdout, {})
      const surely = new Set(routesTo(serving, new Set(started.keys())))
      for (const flag of routesTo(serving, ports))
        await run(
          `took down tailscale serve ${flag}`,
          ["tailscale", "serve", flag, "off"],
          surely.has(flag),
        )
    }
    // Started from a terminal that is gone, these are no one else's, whoever is back.
    const pids = [...new Set([...started.values()].flat())]
    const ended = await Promise.all(pids.map((pid) => this.end(pid, agent.address)))
    for (const [at, one] of ended.entries()) if (one) did.push(`ended process ${pids[at]}`)
    await Promise.all(
      boxes
        .filter((box) => box.status === "Running")
        .map((box) => run(`stopped sandbox ${box.name}`, ["isb", "-q", "stop", box.name])),
    )
    if (did.length > 0) this.deps.log(`dev servers of ${agent.address}: ${did.join(", ")}`)
  }

  /**
   * Waits for the agent's splits to leave the fleet, which lags their end. One
   * still there after that was started to outlive it, and works on.
   */
  private async splitsGone(agent: Terminal): Promise<void> {
    const until = Date.now() + (this.deps.graceMs ?? 5000)
    const live = () => {
      const terminals = this.deps.terminals().filter((one) => one.live)
      const under = new Set([agent.address])
      // A split's own splits too, in whatever order they are listed.
      for (let size = 0; size !== under.size;) {
        size = under.size
        for (const one of terminals) if (one.parent && under.has(one.parent)) under.add(one.address)
      }
      return under.size > 1
    }
    while (live() && Date.now() < until) await Bun.sleep(50)
  }

  /** Where the other live terminals on this machine work. */
  private others(agent: Terminal): Promise<ReadonlyArray<string>> {
    return Promise.all(
      this.deps
        .terminals()
        .filter(
          (one) =>
            one.live && one.cwd && !one.address.includes("/") && one.address !== agent.address,
        )
        .map((one) => resolved(one.cwd!)),
    )
  }

  /** The transient services that run in the agent's folder. */
  private async services(folder: string): Promise<ReadonlyArray<string>> {
    const shown = await this.exec([
      "systemctl",
      "--user",
      "show",
      "*.service",
      "--property=Id,ActiveState,Transient,WorkingDirectory",
    ])
    const own: Array<string> = []
    for (const { id, cwd } of transientServices(shown.stdout))
      if (within(folder, await resolved(cwd))) own.push(id)
    return own
  }

  /** The sandboxes that mount the agent's folder, and nothing another terminal works in; and the rest. */
  private async sandboxes(
    folder: string,
    others: ReadonlyArray<string>,
  ): Promise<{ own: ReadonlyArray<Sandbox>; rest: ReadonlyArray<Sandbox> }> {
    const listed = json<ReadonlyArray<Sandbox>>(
      (await this.exec(["isb", "ls", "--json"])).stdout,
      [],
    )
    const own: Array<Sandbox> = []
    const rest: Array<Sandbox> = []
    for (const box of listed) {
      const paths = await Promise.all(mounts(box).map(resolved))
      const shared = others.some((cwd) => paths.some((path) => within(path, cwd)))
      const mine = !shared && paths.some((path) => within(folder, path))
      ;(mine ? own : rest).push(box)
    }
    return { own, rest }
  }

  /** Ends a server the terminal did not take along; false when it had already gone. */
  private async end(pid: number, address: string): Promise<boolean> {
    // Asked again each time: the number can be another process's by now.
    if (!(await startedIn(pid, address))) return false
    signal(pid, "SIGTERM")
    const until = Date.now() + (this.deps.graceMs ?? 5000)
    while (await startedIn(pid, address)) {
      if (Date.now() > until) {
        signal(pid, "SIGKILL")
        break
      }
      await Bun.sleep(50)
    }
    return true
  }
}

const signal = (pid: number, name: NodeJS.Signals) => {
  try {
    process.kill(pid, name)
  } catch {}
}

/** Whether a process was started from that terminal: herdr-core names it in the environment. */
async function startedIn(pid: number, address: string): Promise<boolean> {
  try {
    // A zombie has no executable, and is no server.
    await readlink(`/proc/${pid}/exe`)
    const environment = await readFile(`/proc/${pid}/environ`, "utf8")
    return environment.split("\0").includes(`HC_TERMINAL_ID=${address}`)
  } catch {
    return false
  }
}

/** Whether a process is in one of these services: its control group ends in the service's name. */
async function runsIn(pid: number, services: ReadonlyArray<string>): Promise<boolean> {
  if (services.length === 0) return false
  const group = await readFile(`/proc/${pid}/cgroup`, "utf8").catch(() => "")
  return services.some((one) => group.trim().split("/").includes(one))
}
