// `bun run dev`: the UI with hot reload, on this machine's tailnet name over
// HTTPS, talking to a running throne (by default the one installed here, on its
// local listener 127.0.0.1:8390; THRONE_DEV_BACKEND=<port> picks another).
// The UI reloads as its files change; server changes need a deploy
// (infra/deploy.ts), unless:
//
// `bun run dev --server` (or THRONE_DEV_SERVER=1) also runs this checkout's
// server on the host, `bun --watch`, on the first free loopback port from 8291,
// and points Vite at it: a server edit restarts it in about a second. It shares
// production's database and herdr-core, so it runs with THRONE_RUNNER=0 and
// never takes the runner lease (packages/server/src/lease.ts): the bot
// supervisor, agent notifications, the trust answer and chat's loops stay
// production's alone. It gets production's settings by name only (mod dir,
// hostnames, VAPID subject), never its Access or bots listeners.
//
// `bun run dev --own-data` is `--server` on a database and state folder of the
// checkout's own (scripts/dev-data.ts), with samples in it: everything can be
// tried, docs edited included, new tables are there, and nothing in it is
// production's. herdr-core is still production's, so the agents and terminals
// are real.
//
// `bun run dev --server --tap` runs this checkout's tap (`throne tap`) as well,
// for a change to it: agents started from this page go out through it, and
// this server hands it the secrets to mask. They lose it when this run ends.
//
// Vite runs in a sandbox of its own (isb.dev-web.yaml), as that sandbox's
// `command:` under a FOREGROUND `isb up`, so the sandbox lives exactly as long
// as this run: isb stops it when Vite exits, on a signal, or when whoever
// started it goes away (it watches its ancestors), an agent's background task
// included. Inside, Vite is on 5173; on this machine isb publishes it on the
// first free loopback port from 5173, and `tailscale serve` puts HTTPS on the
// same port number on the tailnet addresses only (a secure context, as
// production has). serve and the server run as this process's children with
// a parent-death signal, so they go when it does, SIGKILL included, and
// tailscaled then drops the listener.
//
// One run per worktree: a lock held for the run's whole life refuses a
// second, and the kernel drops it even when the run is killed outright. A run
// killed that way leaves its devices and may leave its sandbox running; the
// next run stops it and removes them before it starts.
import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs"
import { join } from "node:path"
import type { Subprocess } from "bun"
import {
  attempt,
  fail,
  isbOutput,
  main,
  mustIsb,
  notInCloud,
  root,
  sandboxEnv,
} from "../infra/src/checkout.ts"
import { tryLock } from "../infra/src/lock.ts"
import "../infra/src/former-name.ts"

// before the exit handler below, which calls isb
notInCloud("dev", "isb and this machine's tailnet (tailscale serve)")

const env: Record<string, string> = { ...(process.env as Record<string, string>), ...sandboxEnv() }
env.THRONE_DEV_CONTAINER = `${env.THRONE_SANDBOX}-web`
env.THRONE_DEV_BACKEND ||= "8390"
const container = env.THRONE_DEV_CONTAINER
const files = ["-f", "isb.dev-web.yaml"]

const isbQuiet = (args: Array<string>) =>
  Bun.spawnSync(["isb", ...args], {
    cwd: root,
    env,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "ignore",
  })

/** A loopback port nothing listens on and tailscale serve does not publish. */
const freePort = (from: number, to: number): number | undefined => {
  let served: Array<string> = []
  try {
    served = Object.keys(
      JSON.parse(attempt(["tailscale", "serve", "status", "--json"]) ?? "{}").TCP ?? {},
    )
  } catch {}
  for (let port = from; port <= to; port++) {
    if (served.includes(String(port))) continue
    if ((attempt(["ss", "-ltnH", `sport = :${port}`]) ?? "x") === "") return port
  }
  return undefined
}

const children: Array<Subprocess> = []
let ownData = false
/** The device that publishes the build sandbox's Postgres on this machine's loopback. */
const dataPort = "dev-data"
/** This run holds the worktree's lock: what is published is its own to take away. */
let holds = false
const cleanup = () => {
  if (!holds) return
  for (const child of children) child.kill()
  // The foreground `isb up` stops it; before that one has begun, nothing else would.
  isbQuiet(["-q", "stop", container])
  isbQuiet(["-q", "port", "rm", container, "backend", "vite"])
  if (ownData) isbQuiet(["-q", "port", "rm", env.THRONE_SANDBOX!, dataPort])
}
process.on("exit", cleanup)
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const)
  process.on(signal, () => process.exit(130))

/** A child that dies with this process (PR_SET_PDEATHSIG), its output prefixed when `prefix`. */
const child = (
  argv: Array<string>,
  options: { env?: Record<string, string>; prefix?: string } = {},
) => {
  const proc = Bun.spawn(["setpriv", "--pdeathsig", "TERM", "--", ...argv], {
    cwd: root,
    env: options.env ?? env,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  })
  children.push(proc)
  const pass = async (from: ReadableStream<Uint8Array>, to: NodeJS.WriteStream) => {
    const decoder = new TextDecoder()
    let partial = ""
    for await (const chunk of from) {
      const text = partial + decoder.decode(chunk, { stream: true })
      const lines = text.split("\n")
      partial = lines.pop() ?? ""
      for (const line of lines) to.write(`${options.prefix ?? ""}${line}\n`)
    }
    if (partial) to.write(`${options.prefix ?? ""}${partial}\n`)
  }
  void Promise.all([pass(proc.stdout, process.stdout), pass(proc.stderr, process.stderr)])
  return { proc }
}

/** Makes ready the checkout's own database and state folder: what the server is told of them. */
const prepareData = async (): Promise<Record<string, string>> => {
  const sandbox = env.THRONE_SANDBOX!
  // A killed run's: on a port another took since, it keeps the sandbox from starting.
  isbQuiet(["-q", "port", "rm", sandbox, dataPort])
  await mustIsb(["-q", "up", "-d"])
  const made = await isbOutput(["exec", "dev", "--", "bun", "infra/verify/postgres.ts"])
  const inside = made.match(/^postgresql:\S+$/m)?.[0]
  if (!inside) return fail(`dev: the sandbox's Postgres did not start:\n${made}`)
  const url = new URL(inside)
  // From a place of the checkout's own, so that what a killed run leaves is
  // rarely in another checkout's way.
  const from = 5453 + (Bun.hash.crc32(sandbox) % 400)
  const port = freePort(from, from + 100) ?? fail("dev: no free loopback port for the database")
  const spec = `127.0.0.1:${port}:${url.port}`
  if (isbQuiet(["-q", "port", "add", sandbox, spec, "--name", dataPort]).exitCode !== 0)
    fail("dev: could not publish the sandbox's Postgres")
  url.port = String(port)
  const folder = join(root, ".dev/own-data")
  const state = join(folder, "state")
  mkdirSync(state, { recursive: true })
  const ready = Bun.spawnSync(["bun", "scripts/dev-data.ts", url.href, folder], {
    cwd: root,
    env,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "inherit",
  })
  if (ready.exitCode !== 0) fail("dev: could not make the preview's database")
  const [address, since] = ready.stdout.toString().trim().split(" ")
  if (!address?.startsWith("postgresql://") || !since)
    return fail("dev: could not make the preview's database")
  return {
    THRONE_DATABASE_URL: address,
    THRONE_STATE_DIR: state,
    THRONE_OWN_DATA_SINCE: since,
    // What throne otherwise keeps in ~/.config/throne, shared with production.
    THRONE_THEMES_DIR: join(folder, "themes"),
    THRONE_MODELS_FILE: join(folder, "models.json"),
  }
}

main(async () => {
  if (!Bun.which("tailscale")) fail("dev: tailscale is required")
  let withServer = env.THRONE_DEV_SERVER ?? ""
  let withTap = false
  for (const arg of process.argv.slice(2)) {
    if (arg === "--server") withServer = "1"
    else if (arg === "--own-data") ownData = true
    else if (arg === "--tap") withTap = true
    else
      fail(
        `dev: unknown argument ${arg} (--server runs the server with hot reload too, --own-data runs it on data of its own, --tap runs its tap)`,
        2,
      )
  }
  if (withServer === "0") withServer = ""
  if (ownData || withTap) withServer = "1"
  const share = (name: string) => {
    const path = join(root, "packages/share/dist", name)
    return existsSync(path) && statSync(path).size > 0
  }
  if (withServer && !(share("manifest.json") && share("worker.mjs")))
    fail("dev: the sharing bundle is missing. Run bun run build:share first.")

  let dns = ""
  try {
    dns = (
      JSON.parse(attempt(["tailscale", "status", "--self", "--json"]) ?? "{}").Self?.DNSName ?? ""
    ).replace(/\.$/, "")
  } catch {}
  if (!dns) fail("dev: no tailnet name: is tailscale up? (tailscale status)")

  const lockDir = join(env.XDG_RUNTIME_DIR || "/tmp", `throne-dev-${process.getuid?.()}`)
  Bun.spawnSync(["mkdir", "-p", "-m", "700", lockDir])
  if (!tryLock(join(lockDir, `${container}.lock`)))
    fail(`dev: a dev server is already running for this worktree (${container})`)
  holds = true

  if (withServer) {
    if (!Bun.which("bun")) fail("dev: --server needs bun on this machine")
    const port = freePort(8291, 8389) ?? fail("dev: no free loopback port in 8291-8389")
    // Production's database: the Postgres server /etc/throne.env names (the
    // password is in ~/.pgpass, not the URL).
    const serverEnv: Record<string, string> = { ...env }
    // Only ever for a database no other throne writes to.
    delete serverEnv.THRONE_OWN_DATA_SINCE
    if (ownData) Object.assign(serverEnv, await prepareData())
    if (!ownData && !serverEnv.THRONE_DATABASE_URL && existsSync("/etc/throne.env")) {
      try {
        const line = readFileSync("/etc/throne.env", "utf8")
          .split("\n")
          .filter((l) => l.startsWith("THRONE_DATABASE_URL="))
          .at(-1)
        const url = line?.slice("THRONE_DATABASE_URL=".length).replace(/^"|"$/g, "")
        if (url) serverEnv.THRONE_DATABASE_URL = url
      } catch {}
    }
    // bun --watch restarts it on every server edit. THRONE_RUNNER=0: production
    // keeps the bot supervisor, notifications and chat's loops (lease.ts), and
    // alone brings settings into the database; this one reads production's
    // settings from the database it shares.
    delete serverEnv.THRONE_LISTEN_ACCESS
    delete serverEnv.THRONE_LISTEN_BOTS
    Object.assign(serverEnv, {
      THRONE_PORT: String(port),
      THRONE_RUNNER: "0",
      THRONE_DEV_MOD_DIR: join(root, "mod"),
    })
    delete serverEnv.THRONE_TAP_DIR
    if (withTap) {
      const tapPort = freePort(18380, 18480) ?? fail("dev: no free loopback port for the tap")
      // Outside the checkout, which the sandboxes mount: it has the tap's keys and its control.
      const dir = join(lockDir, `${container}-tap`)
      mkdirSync(dir, { recursive: true, mode: 0o700 })
      serverEnv.THRONE_TAP_DIR = dir
      const tapEnv: Record<string, string> = { ...serverEnv, THRONE_TAP_PORT: String(tapPort) }
      // It is what others go out through: never through production's itself.
      for (const name of ["HTTPS_PROXY", "https_proxy"]) delete tapEnv[name]
      child(["bun", "packages/server/src/cli.ts", "tap"], { env: tapEnv, prefix: "tap: " })
    }
    const server = child(["bun", "--watch", "packages/server/src/main.ts"], {
      env: serverEnv,
      prefix: "server: ",
    })
    let up = false
    for (let i = 0; i < 100 && !up; i++) {
      up = await fetch(`http://127.0.0.1:${port}/api/fleet`).then(
        (r) => r.ok,
        () => false,
      )
      if (server.proc.exitCode !== null) fail("dev: the server exited at start")
      if (!up) await Bun.sleep(300)
    }
    if (!up) fail(`dev: the server did not answer on 127.0.0.1:${port} within 30 s`)
    env.THRONE_DEV_BACKEND = String(port)
  }

  // What a run killed outright left behind, its Vite included, which would refuse
  // this one; nothing else holds the lock.
  isbQuiet(["-q", "stop", container])
  isbQuiet(["-q", "port", "rm", container, "backend", "vite"])
  const up = Bun.spawnSync(["isb", ...files, "up", "-d"], {
    cwd: root,
    env,
    stdout: "inherit",
    stderr: "inherit",
  })
  if (up.exitCode !== 0) return up.exitCode
  Bun.spawnSync(
    [
      "isb",
      ...files,
      "exec",
      "web",
      "--",
      "bash",
      "-lc",
      "cd /home/dev/throne && . scripts/toolchain.sh && bun install",
    ],
    {
      cwd: root,
      env,
      stdout: "ignore",
      stderr: "inherit",
    },
  )

  const listen = isbQuiet(["-q", "port", "get", container, "vite"]).stdout.toString().trim()
  const port = listen.split(":").at(-1)
  if (!port) fail("dev: could not publish Vite on a loopback port from 5173")

  const serve = Bun.spawn(
    [
      "setpriv",
      "--pdeathsig",
      "TERM",
      "--",
      "tailscale",
      "serve",
      `--https=${port}`,
      `http://127.0.0.1:${port}`,
    ],
    {
      cwd: root,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    },
  )
  children.push(serve)
  const serveLog = Promise.all([
    new Response(serve.stdout).text(),
    new Response(serve.stderr).text(),
  ])
  let served = false
  for (let i = 0; i < 50 && !served; i++) {
    try {
      served =
        JSON.parse(attempt(["tailscale", "serve", "status", "--json"]) ?? "{}").TCP?.[port!]
          ?.HTTPS === true
    } catch {}
    if (served) break
    if (serve.exitCode !== null) {
      const [out, err] = await serveLog
      fail(`dev: tailscale serve --https=${port} failed:\n${out}${err}`)
    }
    await Bun.sleep(100)
  }

  console.log(
    withServer
      ? `dev: https://${dns}:${port}/  (Vite in ${container}, this checkout's server with hot reload on 127.0.0.1:${env.THRONE_DEV_BACKEND})`
      : `dev: https://${dns}:${port}/  (Vite in ${container}, throne on 127.0.0.1:${env.THRONE_DEV_BACKEND})`,
  )

  // In the foreground; the exit handler removes the devices once isb has stopped the sandbox.
  const vite = Bun.spawn(["isb", ...files, "up", "--no-log-prefix"], {
    cwd: root,
    env,
    stdin: "inherit",
    stdout: "inherit",
    stderr: "inherit",
  })
  return await vite.exited
})
