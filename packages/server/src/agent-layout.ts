// Everything root owns on a machine with two accounts, from the release that
// runs there: the installer writes it and the updater replaces it, both from
// `throne agent-layout`, so the two never drift apart.
import llmUnit from "../../../deploy/host/throne-llm.service.in" with { type: "text" }
import tapUnit from "../../../deploy/host/throne-tap.service.in" with { type: "text" }
import serverUnit from "../../../deploy/host/throne.service.in" with { type: "text" }
import { socketNote } from "./update-stand-in.ts"

export const bin = "/usr/local/bin"
const units = "/etc/systemd/system"
const socketProxy = "/usr/lib/systemd/systemd-socket-proxyd"

/** systemd holds each of these, so `agents` can never listen there, not even while throne restarts. */
export const agentPorts = {
  local: 8290,
  bots: 8390,
  models: 8381,
  access: 8096,
  tap: 8380,
} as const
export const agentSockets = Object.keys(agentPorts).map((role) => `throne-${role}-proxy.socket`)

/** The authorities `agents` are told to trust: the tap writes them, anyone may read them. */
export const tapTrust = "/var/lib/throne-tap"

export const updateFolder = "/usr/local/lib/throne-update"
export const updateState = "/var/lib/throne-update"
/** While an update is half done, throne and its gateway start only once the
 * updater has made this, so never by themselves after a reboot. It is in
 * memory, and counts for nothing without a journal. */
export const updateGo = "/run/throne-update-go"

export interface LayoutFile {
  readonly path: string
  readonly mode: number
  readonly content: string
}

// A proxied connection costs it two sockets and two pipes.
const connections = 4096
const files = 32768
// What the work account may hold open at once on each port it reaches, so the
// others on the machine always have room.
const workConnections = 1024

export function agentLayout(uid: string, agents: string): LayoutFile[] {
  const out: LayoutFile[] = []
  const file = (path: string, content: string, mode = 0o644) => out.push({ path, mode, content })
  const service = (name: string, content: string) => file(`${units}/${name}.service`, content)

  file(
    `${bin}/throne-as-agents`,
    `#!/bin/sh
exec /usr/bin/env -i HOME=/home/agents USER=agents LOGNAME=agents LANG=C.UTF-8 SHELL=/bin/bash PATH=/home/agents/.local/bin:/usr/local/bin:/usr/bin:/bin XDG_RUNTIME_DIR=/run/user/${agents} DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/${agents}/bus /bin/sh -c 'cd "$HOME" && exec /bin/sh -c "$1"' sh "$1"
`,
    0o755,
  )
  // The one thing throne may ask of root. It leaves throne's folder first: a
  // compiled Bun program reads bunfig.toml and .env from where it starts.
  file(
    "/usr/local/sbin/throne-update-request",
    `#!/bin/sh
cd / && exec /usr/bin/env -i PATH=/usr/sbin:/usr/bin:/sbin:/bin ${bin}/throne agent-update-request "$@"
`,
    0o755,
  )
  file(
    "/etc/sudoers.d/throne-agents",
    `throne ALL=(agents) NOPASSWD: ${bin}/throne-as-agents
throne ALL=(root) NOPASSWD: /usr/local/sbin/throne-update-request
`,
    0o440,
  )
  // PID 1 keeps the public ends across restarts. Only throne can traverse
  // the directory containing the Unix sockets at the other end.
  for (const [role, port] of Object.entries(agentPorts)) {
    const unit = `throne-${role}-proxy`
    // Both loopbacks: a client that says localhost may try ::1 first.
    file(
      `${units}/${unit}.socket`,
      `[Socket]
ListenStream=127.0.0.1:${port}
ListenStream=[::1]:${port}
FreeBind=yes
${socketNote()}[Install]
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
LimitNOFILE=${files}
ExecStart=${socketProxy} --connections-max=${connections} /home/throne/.throne/state/${role}.sock
`,
    )
  }
  // Restrict the trusted loopback port before the first terminal can run.
  // The model gateway has its own listener. It does not serve the owner API.
  const limit = (port: number) =>
    `  meta skuid ${agents} oifname "lo" tcp dport ${port} ct state new ct count over ${workConnections} reject with tcp reset\n`
  file(
    "/etc/throne.nft",
    `table inet throne
flush table inet throne
table inet throne {
 chain output {
  type filter hook output priority filter; policy accept;
  meta skuid != 0 ip daddr 169.254.169.254 reject
  meta skuid != { 0, ${uid} } oifname "lo" tcp dport ${agentPorts.local} reject
  meta skuid != { 0, ${uid}, ${agents} } oifname "lo" tcp dport ${agentPorts.tap} reject
  meta skuid ${agents} oifname "lo" tcp dport { ${agentPorts.access}, 5432 } reject
${limit(agentPorts.bots)}${limit(agentPorts.models)}${limit(agentPorts.tap)} }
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
[Install]
WantedBy=multi-user.target
`,
  )
  const sockets = agentSockets.join(" ")
  service(
    "throne-core",
    `[Unit]
Requires=throne-boundary.service ${sockets} user@${uid}.service user@${agents}.service
After=throne-boundary.service ${sockets} user@${uid}.service user@${agents}.service
[Service]
User=throne
WorkingDirectory=/home/throne
Environment=XDG_RUNTIME_DIR=/run/user/${uid}
ExecStart=${bin}/herdr-core serve
Restart=always
KillMode=process
[Install]
WantedBy=multi-user.target
`,
  )
  for (const [name, template] of [
    ["throne", serverUnit],
    ["throne-llm", llmUnit],
    ["throne-tap", tapUnit],
  ] as const) {
    const text = template
      .replaceAll("@HOME@/.local/share/throne/throne", `${bin}/throne`)
      .replaceAll("@USER@", "throne")
      .replaceAll("@HOME@", "/home/throne")
      .replaceAll("@UID@", uid)
    // The server wants the tap, so that whatever starts it starts that too.
    const own = {
      throne: "Wants=throne-tap.service\n",
      "throne-llm": "",
      // A full disk at its start must not leave it down for good.
      "throne-tap": "StartLimitIntervalSec=0\n",
    }[name]
    // Agents reach it: what they can make it hold ends it, not the machine.
    // The tap passes agents' connections on: the kernel keeps it off this
    // machine's own addresses, where the owner API is, but for name lookups.
    const tap =
      name === "throne-tap"
        ? `\nEnvironmentFile=/etc/throne.env\nEnvironment=THRONE_TAP_TRUST_DIR=${tapTrust}\nStateDirectory=throne-tap\nStateDirectoryMode=0755\nUMask=0022\nNoNewPrivileges=yes\nMemoryMax=40%\nIPAddressDeny=localhost link-local\nIPAddressAllow=127.0.0.53 127.0.0.54`
        : ""
    service(
      name,
      text
        .replace(
          "[Unit]",
          `[Unit]\nRequires=throne-boundary.service throne-core.service\nAfter=throne-boundary.service throne-core.service postgresql.service\n${own}ConditionPathExists=|!${updateFolder}/journal.json\nConditionPathExists=|${updateGo}`,
        )
        // Room for every connection its proxies pass on.
        .replace("[Service]", `[Service]\nLimitNOFILE=${files}${tap}`),
    )
  }
  // Runs on request, and after a boot that found an update half done.
  service(
    "throne-update",
    `[Unit]
Description=Install a published Throne release
After=network-online.target postgresql.service
Wants=network-online.target
ConditionPathExists=|${updateFolder}/request
ConditionPathExists=|${updateFolder}/journal.json
[Service]
Type=oneshot
Environment=HOME=${updateFolder}/home
Environment=PATH=/usr/sbin:/usr/bin:/sbin:/bin
EnvironmentFile=/etc/throne.env
WorkingDirectory=/
ExecStart=/bin/sh -c 'u=${updateFolder}/work/updater; if [ -e ${updateFolder}/journal.json ] && [ -x "$u" ]; then exec "$u" agent-update; fi; exec ${bin}/throne agent-update'
TimeoutStartSec=14min
Restart=on-failure
RestartSec=60s
[Install]
WantedBy=multi-user.target
`,
  )
  return out
}

/** Those of the sockets systemd does not hold, by name. */
export function missingSockets(
  active = (unit: string) =>
    Bun.spawnSync(["/usr/bin/systemctl", "is-active", "--quiet", unit], {
      stdin: "ignore",
      stdout: "ignore",
      stderr: "ignore",
      timeout: 10_000,
    }).exitCode === 0,
): string[] {
  return agentSockets.filter((unit) => !active(unit))
}
