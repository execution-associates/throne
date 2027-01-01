// A root-only first boot on Ubuntu. There is no SSH deploy key or elevated
// deploy account here. The bootstrap supplies pinned bun and herdr-core.
import { createHash } from "node:crypto"
import { chmodSync, existsSync, readFileSync, writeFileSync, mkdtempSync, rmSync } from "node:fs"
import { attempt, fail, must, output, root } from "./checkout.ts"
import { dirname, join } from "node:path"
import { platformOf } from "./published.ts"

const bin = "/usr/local/bin"
const updates = ["/usr/local/lib/throne-update", "/var/lib/throne-update"]
const proxy = "/usr/lib/systemd/systemd-socket-proxyd"
const socketFolder = "/var/run/postgresql"
const databaseUrl = `postgresql://throne@localhost:5432/throne?host=${socketFolder}`
const write = (path: string, text: string, mode = 0o644) => {
  writeFileSync(path, text, { mode, flag: "wx" })
  chmodSync(path, mode)
}

const sockets = ["local", "bots", "models", "access", "tap"].map(
  (role) => `throne-${role}-proxy.socket`,
)

export async function installAgents() {
  if (process.getuid?.() !== 0 || !process.argv.includes("--release"))
    return fail("Use --agents --release as root on a fresh machine.")
  for (const name of ["throne", "agents"]) {
    if (attempt(["id", "-u", name]) !== undefined || existsSync(`/home/${name}`))
      return fail(`Already installed or ${name} exists. Nothing changed.`)
  }
  for (const tool of [
    proxy,
    "nft",
    "visudo",
    "openssl",
    "psql",
    "pg_dump",
    "loginctl",
    `${bin}/herdr-core`,
    `${bin}/bun`,
  ])
    if (!Bun.which(tool)) return fail(`Install ${tool} first.`)
  const pin = process.env.THRONE_RELEASE_SHA256
  if (!pin || !/^[0-9a-f]{64}$/.test(pin))
    return fail("Set THRONE_RELEASE_SHA256 to the pinned release digest.")
  const platform = platformOf(await output(["uname", "-sm"]))
  if (!platform) return fail("Unsupported platform")
  const { version } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"))
  const name = `throne-${version}-${platform}`
  const file = process.env.THRONE_RELEASE_FILE
  const bytes = file
    ? readFileSync(file)
    : new Uint8Array(
        await (
          await fetch(
            `https://github.com/execution-associates/throne/releases/download/v${version}/${name}.tar.gz`,
          )
        ).arrayBuffer(),
      )
  if (createHash("sha256").update(bytes).digest("hex") !== pin)
    return fail("Wrong release digest. Nothing changed.")
  const stage = mkdtempSync("/var/tmp/throne-install-")
  // The release itself says what root owns here, so what installs a machine and
  // what updates it never differ.
  const layout = async (uid: string, agents: string) =>
    (
      JSON.parse(
        await output([`${stage}/${name}/throne`, "agent-layout", uid, agents], { cwd: "/" }),
      ) as { files: { path: string; mode: number; content: string }[] }
    ).files
  let uid = ""
  try {
    await must(["tar", "-xz", "-C", stage, `${name}/throne`, `${name}/mod`], { stdin: bytes })
    for (const { path } of [
      ...(await layout("0", "0")),
      { path: "/etc/throne.env" },
      { path: `${bin}/mod` },
      { path: `${bin}/throne` },
      ...updates.map((path) => ({ path })),
    ])
      if (existsSync(path)) return fail(`${path} exists. Nothing changed.`)
    await must(["install", "-m755", `${stage}/${name}/throne`, `${bin}/throne`])
    await must(["cp", "-R", `${stage}/${name}/mod`, `${bin}/mod`])
    await must(["chown", "-R", "root:root", `${bin}/mod`])
    await must(["chmod", "-R", "u+rwX,go+rX,go-w", `${bin}/mod`])
    for (const user of ["throne", "agents"]) {
      await must(["useradd", "-m", "-U", "-s", "/bin/bash", user])
      await must(["chmod", "0700", `/home/${user}`])
      await must(["loginctl", "enable-linger", user])
      await must(["systemctl", "start", `user@${await output(["id", "-u", user])}.service`])
    }
    // No subordinate ids: nothing of theirs runs as a user the firewall does not know.
    for (const file of ["/etc/subuid", "/etc/subgid"])
      if (existsSync(file)) await must(["sed", "-i", "/^agents:/d", file])
    uid = await output(["id", "-u", "throne"])
    const agents = await output(["id", "-u", "agents"])
    // throne signs in over Postgres's Unix socket, where the server knows the
    // account that asks: there is no password, and no port for `agents` to take.
    const postgres = async (sql: string) =>
      output(["runuser", "-u", "postgres", "--", "psql", "-XAtq", "-v", "ON_ERROR_STOP=1"], {
        cwd: "/",
        stdin: sql,
      })
    // The server is throne's alone: it closes TCP, and only throne and itself
    // may open its socket, so `agents` can't use up its connections.
    const others = await postgres(`SELECT
    (SELECT count(*) FROM pg_database WHERE datname NOT IN ('postgres', 'template0', 'template1'))
    + (SELECT count(*) FROM pg_authid WHERE rolpassword IS NOT NULL)`)
    if (others !== "0")
      return fail("This needs a PostgreSQL of its own: no other database or password on it.")
    await postgres("CREATE ROLE throne LOGIN;\nCREATE DATABASE throne OWNER throne;")
    // Nothing may put its own socket in the server's place.
    const [owner = "", mode = ""] = (
      await output(["stat", "-L", "-c", "%U %a", socketFolder])
    ).split(" ")
    if (owner !== "postgres" || Number.parseInt(mode, 8) & 0o002)
      return fail(`${socketFolder} must belong to postgres and not be writable by everybody.`)
    if ((await output(["id", "-nG", "agents"])) !== "agents")
      return fail("The agents account must be in no group but its own.")
    await must(["groupadd", "--system", "throne-db"])
    for (const user of ["postgres", "throne"]) await must(["usermod", "-aG", "throne-db", user])
    // In a file of its own beside postgresql.conf, which its updates keep.
    write(
      join(dirname(await postgres("SHOW config_file")), "conf.d", "throne.conf"),
      "listen_addresses = ''\nunix_socket_group = 'throne-db'\nunix_socket_permissions = 0770\n",
    )
    await must(["systemctl", "restart", "postgresql"])
    const closed = () =>
      postgres(
        "SELECT current_setting('listen_addresses') || ':' || current_setting('unix_socket_permissions')",
      ).catch(() => "")
    for (let i = 0; (await closed()) !== ":0770"; i++) {
      if (i > 60) return fail("PostgreSQL did not come back closed to everyone but throne.")
      await Bun.sleep(500)
    }
    await must(
      ["runuser", "-u", "throne", "--", "psql", "-Xwq", "-d", databaseUrl, "-c", "SELECT 1"],
      { cwd: "/", quiet: true },
    )
    // Test the effective rules as the work account, including Unix sockets
    // which the loopback firewall cannot cover. Never send a password.
    for (const host of [socketFolder, "127.0.0.1", "::1"]) {
      for (const role of ["throne", "postgres", "agents"]) {
        const login = Bun.spawnSync(
          [
            "runuser",
            "-u",
            "agents",
            "--",
            "/usr/bin/env",
            "-i",
            "PATH=/usr/bin:/bin",
            "PGCONNECT_TIMEOUT=3",
            "psql",
            "-Xw",
            "-h",
            host,
            "-p",
            "5432",
            "-U",
            role,
            "-d",
            "throne",
            "-c",
            "SELECT 1",
          ],
          { cwd: "/", stdin: "ignore", stdout: "ignore", stderr: "pipe" },
        )
        if (login.success)
          return fail(
            `PostgreSQL allows agents to sign in as ${role} on ${host}. Require peer authentication on local sockets and passwords on loopback.`,
          )
        if (
          !/permission denied|authentication failed|no password supplied|no pg_hba.conf entry|pg_hba.conf rejects|role .* does not exist|connection refused/i.test(
            login.stderr.toString(),
          )
        )
          return fail(`Could not check PostgreSQL authentication for agents on ${host}.`)
      }
    }
    write(
      "/etc/throne.env",
      `THRONE_PORT=8290\nTHRONE_AGENT_MACHINE=home\nTHRONE_DATABASE_URL=${databaseUrl}\n`,
      0o600,
    )
    await must(["install", "-d", "-m755", ...updates, `${updates[0]}/home`])
    for (const file of await layout(uid, agents)) write(file.path, file.content, file.mode)
    await must(["visudo", "-cf", "/etc/sudoers.d/throne-agents"])
  } finally {
    rmSync(stage, { force: true, recursive: true })
  }
  await must(["systemctl", "daemon-reload"])
  await must(["systemctl", "enable", "--now", ...sockets])
  await must(["systemctl", "enable", "throne-boundary", "throne-update"])
  await must(["systemctl", "enable", "--now", "throne-core"])
  const hc = [
    "runuser",
    "-u",
    "throne",
    "--",
    "env",
    `XDG_RUNTIME_DIR=/run/user/${uid}`,
    `${bin}/herdr-core`,
  ]
  for (let i = 0; i < 100 && !existsSync(`/run/user/${uid}/herdr-core/default.sock`); i++)
    await Bun.sleep(100)
  await must(
    [
      ...hc,
      "machine",
      "add",
      "--name",
      "home",
      "--via",
      `sudo -n -u agents -H ${bin}/throne-as-agents`,
    ],
    { cwd: "/" },
  )
  await must(["systemctl", "enable", "--now", "throne", "throne-llm", "throne-tap"])
  for (let i = 0; i < 360; i++) {
    if (
      await fetch("http://127.0.0.1:8290/api/machines", { signal: AbortSignal.timeout(2000) }).then(
        async (response) => {
          if (!response.ok) return false
          const { machines } = (await response.json()) as {
            machines: { name: string; state: string }[]
          }
          return machines.some((m) => m.name === "home" && m.state === "connected")
        },
        () => false,
      )
    )
      return
    await Bun.sleep(500)
  }
  return fail("Throne did not start. See journalctl -u throne.")
}
