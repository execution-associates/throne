// The process supervisor and its deadlines. Only the installed units own
// these processes. The worker never accepts a pid or a command over HTTP.
import { existsSync } from "node:fs"
import { dirname, join } from "node:path"

export type UpdateService = "throne.service" | "throne-llm.service"
export const updateHost = {
  folder: dirname(process.execPath),
  hasUnit: () => existsSync("/etc/systemd/system/throne-update.service"),
  flush() {
    const args = process.platform === "linux" ? ["sync", "-f", updateHost.folder] : ["sync"]
    if (Bun.spawnSync(args).exitCode !== 0) throw new Error("Could not save the new release.")
  },
  tickMs: 60000,
  healthMs: (_version: string) => 90000,
  graceMs: (service: UpdateService) => (service === "throne.service" ? 20000 : 35000),
  pid: (service: UpdateService) =>
    Number(
      Bun.spawnSync(["/usr/bin/systemctl", "show", "--property=MainPID", "--value", service], {
        timeout: 3000,
      })
        .stdout.toString()
        .trim(),
    ),
  async start(service: boolean) {
    if (service) {
      const child = Bun.spawn(
        [
          "/usr/bin/sudo",
          "-n",
          "/usr/bin/systemctl",
          "start",
          "--no-block",
          "throne-update.service",
        ],
        { stdin: "ignore", stdout: "ignore", stderr: "ignore", timeout: 10000 },
      )
      if ((await child.exited) !== 0) throw new Error("Could not start the updater.")
    } else {
      const child = Bun.spawn([join(updateHost.folder, "throne"), "update-worker"], {
        stdin: "ignore",
        stdout: "ignore",
        stderr: "ignore",
      })
      child.unref()
    }
  },
}
