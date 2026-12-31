// A root-only first boot on Ubuntu. There is no SSH deploy key or elevated
// deploy account here. The bootstrap supplies pinned bun and herdr-core.
import { createHash, randomBytes } from "node:crypto"
import { chmodSync, existsSync, readFileSync, writeFileSync, mkdtempSync, rmSync } from "node:fs"
import { join } from "node:path"
import { attempt, fail, must, output, root } from "./checkout.ts"
import { platformOf } from "./published.ts"

const bin = "/usr/local/bin"
const units = "/etc/systemd/system"
const proxy = "/usr/lib/systemd/systemd-socket-proxyd"
const ports = { local: 8290, bots: 8390, models: 8381 }
const sockets = Object.keys(ports).map((role) => `throne-${role}-proxy.socket`)
const write = (path: string, text: string, mode = 0o644) => {
  writeFileSync(path, text, { mode, flag: "wx" })
  chmodSync(path, mode)
}
const service = (name: string, text: string) => write(`${units}/${name}.service`, text)

export async function installAgents() {
  if (process.getuid?.() !== 0 || !process.argv.includes("--release"))
    return fail("Use --agents --release as root on a fresh machine.")
  for (const name of ["throne", "agents"]) {
    if (attempt(["id", "-u", name]) !== undefined || existsSync(`/home/${name}`))
      return fail(`Already installed or ${name} exists. Nothing changed.`)
  }
  for (const path of [
    ...sockets.flatMap((name) => [
      `${units}/${name}`,
      `${units}/${name.replace(".socket", ".service")}`,
    ]),
    "/etc/throne.env",
    `${bin}/mod`,
    `${bin}/throne-as-agents`,
    "/etc/throne.nft",
    `${units}/throne-core.service`,
    `${units}/throne-boundary.service`,
    `${units}/throne-llm.service`,
    `${units}/throne.service`,
    `${bin}/throne`,
    "/etc/sudoers.d/throne-agents",
  ])
    if (existsSync(path)) return fail(`${path} exists. Nothing changed.`)
  for (const tool of [
    proxy,
    "nft",
    "visudo",
    "psql",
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
  try {
    await must(["tar", "-xz", "-C", stage, `${name}/throne`], { stdin: bytes })
    await must(["install", "-m755", `${stage}/${name}/throne`, `${bin}/throne`])
  } finally {
    rmSync(stage, { force: true, recursive: true })
  }
  await must(["cp", "-R", join(root, "mod"), `${bin}/mod`])
  await must(["chmod", "-R", "a+rX", `${bin}/mod`])
  for (const user of ["throne", "agents"]) {
    await must(["useradd", "-m", "-U", "-s", "/bin/bash", user])
    await must(["chmod", "0700", `/home/${user}`])
    await must(["loginctl", "enable-linger", user])
    await must(["systemctl", "start", `user@${await output(["id", "-u", user])}.service`])
  }
  const uid = await output(["id", "-u", "throne"])
  const agents = await output(["id", "-u", "agents"])
  const password = randomBytes(32).toString("hex")
  await must(["runuser", "-u", "postgres", "--", "psql", "-Xq", "-v", "ON_ERROR_STOP=1"], {
    cwd: "/",
    stdin: `CREATE ROLE throne LOGIN PASSWORD '${password}';\nCREATE DATABASE throne OWNER throne;\n`,
  })
  // Test the effective rules as the work account, including Unix sockets
  // which the loopback firewall cannot cover. Never send a password.
  for (const host of ["/var/run/postgresql", "127.0.0.1", "::1"]) {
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
        !/authentication failed|no password supplied|no pg_hba.conf entry|pg_hba.conf rejects|role .* does not exist|connection refused/i.test(
          login.stderr.toString(),
        )
      )
        return fail(`Could not check PostgreSQL authentication for agents on ${host}.`)
    }
  }
  write(
    "/etc/throne.env",
    `THRONE_PORT=8290\nTHRONE_AGENT_MACHINE=home\nTHRONE_DATABASE_URL=postgresql://throne:${password}@127.0.0.1:5432/throne\n`,
    0o600,
  )
  write(
    `${bin}/throne-as-agents`,
    `#!/bin/sh
exec /usr/bin/env -i HOME=/home/agents USER=agents LOGNAME=agents LANG=C.UTF-8 SHELL=/bin/bash PATH=/home/agents/.local/bin:/usr/local/bin:/usr/bin:/bin XDG_RUNTIME_DIR=/run/user/${agents} DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/${agents}/bus /bin/sh -c 'cd "$HOME" && exec /bin/sh -c "$1"' sh "$1"
`,
    0o755,
  )
  write(
    "/etc/sudoers.d/throne-agents",
    `throne ALL=(agents) NOPASSWD: ${bin}/throne-as-agents\n`,
    0o440,
  )
  await must(["visudo", "-cf", "/etc/sudoers.d/throne-agents"])
  // PID 1 keeps the public ends across restarts. Only throne can traverse
  // the directory containing the Unix sockets at the other end.
  for (const [role, port] of Object.entries(ports)) {
    const unit = `throne-${role}-proxy`
    write(
      `${units}/${unit}.socket`,
      `[Socket]
ListenStream=127.0.0.1:${port}
[Install]
WantedBy=sockets.target
`,
    )
    service(
      unit,
      `[Unit]
Description=Throne ${role} loopback socket
Requires=throne-boundary.service
After=throne-boundary.service
[Service]
User=throne
NoNewPrivileges=yes
ExecStart=${proxy} /home/throne/.throne/state/${role}.sock
`,
    )
  }
  // Restrict the trusted loopback port before the first terminal can run.
  // The model gateway has its own listener. It does not serve the owner API.
  write(
    "/etc/throne.nft",
    `table inet throne
flush table inet throne
table inet throne {
 chain output {
  type filter hook output priority filter; policy accept;
  meta skuid != 0 ip daddr 169.254.169.254 reject
  meta skuid ${agents} oifname "lo" tcp dport { 8290, 8380, 5432 } reject
 }
}
`,
  )
  service(
    "throne-boundary",
    `[Unit]
After=nftables.service
Before=throne.service
[Service]
Type=oneshot
ExecStart=/usr/sbin/nft -f /etc/throne.nft
RemainAfterExit=yes
`,
  )
  service(
    "throne-core",
    `[Unit]
Requires=throne-boundary.service ${sockets.join(" ")} user@${uid}.service user@${agents}.service
After=throne-boundary.service ${sockets.join(" ")} user@${uid}.service user@${agents}.service
[Service]
User=throne
WorkingDirectory=/home/throne
Environment=XDG_RUNTIME_DIR=/run/user/${uid}
ExecStart=${bin}/herdr-core serve
Restart=always
KillMode=process
`,
  )
  for (const name of ["throne", "throne-llm"]) {
    const text = readFileSync(join(root, `deploy/host/${name}.service.in`), "utf8")
      .replaceAll("@HOME@/.local/share/throne/throne", `${bin}/throne`)
      .replaceAll("@USER@", "throne")
      .replaceAll("@HOME@", "/home/throne")
      .replaceAll("@UID@", uid)
    service(
      name,
      text.replace(
        "[Unit]",
        `[Unit]\nRequires=throne-boundary.service throne-core.service\nAfter=throne-boundary.service throne-core.service postgresql.service`,
      ),
    )
  }
  await must(["systemctl", "daemon-reload"])
  await must(["systemctl", "enable", "--now", ...sockets])
  await must(["systemctl", "start", "throne-core"])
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
  await must(["systemctl", "enable", "--now", "throne", "throne-llm"])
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
