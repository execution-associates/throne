// A mark by which a site knows a machine again that left it and joined anew, as one that gives
// something once for each machine has to. It is a hash of the site and of the number the system
// gives itself: no site learns that number, and two sites cannot tell that a machine is the same.
import { readFileSync } from "node:fs"
import { tokenHash } from "@throne/link"

/** A Linux machine's number, or undefined for what an image holds before it has one ("uninitialized"). */
export const ownId = (text: string): string | undefined =>
  /^(?!0+$)[0-9a-f]{32}$/.exec(text.trim())?.[0]

/** The system's own number for this machine, or undefined where it has none that can be read. */
const systemId = (): string | undefined => {
  try {
    if (process.platform === "linux") return ownId(readFileSync("/etc/machine-id", "utf8"))
    if (process.platform !== "darwin") return undefined
    const said = Bun.spawnSync(["/usr/sbin/ioreg", "-rd1", "-c", "IOPlatformExpertDevice"])
    return /"IOPlatformUUID" = "([^"]+)"/.exec(said.stdout.toString())?.[1]
  } catch {
    return undefined
  }
}

export const markFor = (site: string, id = systemId()): string | undefined =>
  id ? tokenHash(`throne machine\n${site}\n${id}`) : undefined
