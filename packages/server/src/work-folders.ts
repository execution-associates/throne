import { existsSync, realpathSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import type { Db } from "@throne/chat-server/pg"
import { agentHome, agentLauncher } from "./agent-machine.ts"

// A split install can have data from a time when only terminals used the
// second account. Transfer just the dedicated work directories once. Never
// copy an arbitrary path supplied through the API or follow a symlink into
// private state. Only the receiving account touches the destination.
export async function adoptWorkFolders(db: Db, state: string) {
  const marker = join(state, "work-folders-ready")
  if (existsSync(marker)) return
  const copy = async (source: string, destination: string) => {
    if (!existsSync(source) || realpathSync(source) !== source) return false
    const archive = Bun.spawn(["/usr/bin/tar", "-cf", "-", "."], {
      cwd: source,
      stdout: "pipe",
      stderr: "ignore",
    })
    const receive = Bun.spawn(
      [
        ...agentLauncher.split(" "),
        `set -eu
      umask 077
      mkdir -p "$(dirname '${destination}')"
      stage=$(mktemp -d "$HOME/.work.XXXXXXXX")
      trap 'rm -rf "$stage"' EXIT
      tar --no-same-owner -xf - -C "$stage"
      [ -d '${destination}' ] || mv -Tn "$stage" '${destination}'`,
      ],
      { cwd: "/", env: {}, stdin: archive.stdout, stdout: "ignore", stderr: "ignore" },
    )
    const codes = await Promise.all([archive.exited, receive.exited])
    if (codes.some((code) => code !== 0)) throw new Error("Could not transfer a work folder")
    return true
  }
  for (const { id } of await db.all<{ id: string }>("SELECT id FROM jobs")) {
    if (/^job_[a-f0-9]{16}$/.test(id))
      await copy(join(state, "services", id), join(agentHome, ".throne/services", id))
  }
  for (const { name, folder } of await db.all<{ name: string; folder: string }>(
    "SELECT name,folder FROM bots WHERE machine IS NULL",
  )) {
    if (!/^[a-z0-9-]+$/.test(name) || folder !== join(homedir(), "bots", name)) continue
    const target = join(agentHome, "bots", name)
    if (await copy(folder, target))
      await db.run("UPDATE bots SET folder=? WHERE name=? AND folder=?", target, name, folder)
  }
  writeFileSync(marker, "", { mode: 0o600 })
}
