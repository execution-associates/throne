// What an agent leaves serving when it is archived or deleted. Its terminal
// takes the processes under it along, but not an isb sandbox its dev server
// runs in, a `systemd-run --user` service, which starts that sandbox again when
// it stops, a server that left the terminal's session, or a `tailscale serve
// --bg` route, which tailscaled keeps across restarts.
//
// Only what is surely the agent's own is stopped: servers started from its
// terminal, and the transient services in, and sandboxes that mount, the
// worktree or scratch folder throne made for it, while no other live terminal
// works in there. An installed service is someone's decision and stays. A
// sandbox is stopped, never deleted, so a resumed agent brings it up as it was.
import { readFile, readlink, realpath } from "node:fs/promises"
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
  /** How long a server has to end on SIGTERM. */
  readonly graceMs?: number
}

export class DevServers {
  private readonly exec: Exec
  constructor(private readonly deps: DevServersDeps) {
    this.exec = deps.exec ?? exec
  }

  /**
   * Read while the agent's terminal still runs: a server that ends with it can
   * leave its route behind, and then nothing says whose that was. The answer
   * stops what is left, to be called once the terminal has ended.
   */
  async of(agent: Terminal): Promise<() => Promise<void>> {
    // Another machine's sandboxes and routes are not this one's to stop.
    if (agent.address.includes("/")) return async () => {}
    const own = agent.labels["throne.checkout"] || agent.labels["throne.scratch"]
    // `~/.throne` can be a link, and a sandbox names its mounts either way.
    const folder = own ? await realpath(own).catch(() => own) : undefined
    const started = await this.startedBy(agent.address)
    return () => this.stop(agent, folder, started)
  }

  /** The servers started from a terminal: their ports, and the processes that hold them. */
  private async startedBy(address: string): Promise<Map<number, Array<number>>> {
    const found = new Map<number, Array<number>>()
    for (const [port, pids] of listeners((await this.exec(["ss", "-ltnpH"])).stdout)) {
      const own = []
      for (const pid of pids) if (await startedIn(pid, address)) own.push(pid)
      if (own.length > 0) found.set(port, own)
    }
    return found
  }

  private async stop(
    agent: Terminal,
    folder: string | undefined,
    started: Map<number, Array<number>>,
  ): Promise<void> {
    const ports = new Set(started.keys())
    const others = await this.others(agent)
    const own = folder && !others.some((cwd) => within(folder, cwd)) ? folder : undefined
    const services = own ? await this.services(own) : []
    const boxes = own ? await this.sandboxes(own, others) : []
    const listening = listeners((await this.exec(["ss", "-ltnpH"])).stdout)
    for (const [port, pids] of listening)
      for (const pid of pids) if (await runsIn(pid, services)) ports.add(port)
    for (const box of boxes)
      for (const port of published(box))
        // A stopped sandbox keeps its ports in its config; by now one can be another server's.
        if (box.status === "Running" || !listening.has(port)) ports.add(port)

    const did: Array<string> = []
    // First: a service that restarts would bring back what is stopped under it.
    await Promise.all(
      services.map(async (one) => {
        const stopped = await this.exec(["systemctl", "--user", "stop", one])
        did.push(`${stopped.code === 0 ? "stopped" : "could not stop"} ${one}`)
      }),
    )
    if (ports.size > 0) {
      const config = await this.exec(["tailscale", "serve", "status", "--json"])
      for (const flag of routesTo(json<ServeConfig>(config.stdout, {}), ports)) {
        const off = await this.exec(["tailscale", "serve", flag, "off"])
        did.push(`${off.code === 0 ? "took down" : "could not take down"} tailscale serve ${flag}`)
      }
    }
    const pids = [...new Set([...started.values()].flat())]
    const ended = await Promise.all(pids.map((pid) => this.end(pid, agent.address)))
    for (const [at, one] of ended.entries()) if (one) did.push(`ended process ${pids[at]}`)
    await Promise.all(
      boxes
        .filter((box) => box.status === "Running")
        .map(async (box) => {
          const stopped = await this.exec(["isb", "-q", "stop", box.name])
          did.push(`${stopped.code === 0 ? "stopped" : "could not stop"} sandbox ${box.name}`)
        }),
    )
    if (did.length > 0) this.deps.log(`dev servers of ${agent.address}: ${did.join(", ")}`)
  }

  /** Where the other live terminals on this machine work; the agent's own splits end with it. */
  private others(agent: Terminal): Promise<ReadonlyArray<string>> {
    return Promise.all(
      this.deps
        .terminals()
        .filter(
          (one) =>
            one.live &&
            one.cwd &&
            !one.address.includes("/") &&
            one.address !== agent.address &&
            one.parent !== agent.address,
        )
        .map((one) => realpath(one.cwd!).catch(() => one.cwd!)),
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
      if (within(folder, await realpath(cwd).catch(() => cwd))) own.push(id)
    return own
  }

  /** The sandboxes that mount the agent's folder, and nothing another terminal works in. */
  private async sandboxes(
    folder: string,
    others: ReadonlyArray<string>,
  ): Promise<ReadonlyArray<Sandbox>> {
    const listed = json<ReadonlyArray<Sandbox>>(
      (await this.exec(["isb", "ls", "--json"])).stdout,
      [],
    )
    const own: Array<Sandbox> = []
    for (const box of listed) {
      const paths = await Promise.all(mounts(box).map((one) => realpath(one).catch(() => one)))
      if (!paths.some((path) => within(folder, path))) continue
      if (others.some((cwd) => paths.some((path) => within(path, cwd)))) continue
      own.push(box)
    }
    return own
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
