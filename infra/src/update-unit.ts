// The only privileged command the installed server can request. systemd drops
// privileges before opening the script. Even a replaced binary or a symlink
// under HOME therefore runs with exactly the same rights as the server.
export const updateStart = "/usr/bin/systemctl start --no-block throne-update.service"
export const supportsUpdateAccount = (user: string, home: string): boolean =>
  /^[a-z_][a-z0-9_-]*$/.test(user) && user !== "root" && /^\/[\w./-]+$/.test(home)
export function updateFiles(user: string, home: string) {
  if (!supportsUpdateAccount(user, home)) throw new Error("Unsupported update account")
  return [
    {
      id: "Script",
      path: "/usr/local/sbin/throne-update",
      mode: "0755",
      content: `#!/bin/sh
set -eu
cd "$HOME"
if [ -x "$HOME/.local/share/.throne-recovery" ]; then
  exec "$HOME/.local/share/.throne-recovery" update-worker
fi
exec "$HOME/.local/share/throne/throne" update-worker
`,
    },
    {
      id: "Unit",
      path: "/etc/systemd/system/throne-update.service",
      mode: "0644",
      content: `[Unit]
Description=Install a published Throne release
After=network-online.target throne.service

[Service]
Type=oneshot
User=${user}
NoNewPrivileges=yes
PrivateTmp=yes
ProtectSystem=full
Environment=HOME=${home}
Environment=THRONE_INSTALL_KIND=service
Environment=PATH=/usr/local/bin:/usr/bin:/bin
EnvironmentFile=/etc/throne.env
ExecStart=/usr/local/sbin/throne-update
TimeoutStartSec=14min
Restart=on-failure
RestartSec=5s

[Install]
WantedBy=multi-user.target
`,
    },
    {
      id: "Grant",
      path: "/etc/sudoers.d/throne-update",
      mode: "0440",
      content: `${user} ALL=(root) NOPASSWD: NOSETENV: ${updateStart}\n`,
    },
  ]
}
