// Asking the machine throne runs on something before Alchemy starts, over the
// same ssh the stack uses. Settings come from deploy.env, read beforehand.
import { join } from "node:path"
import { attempt } from "./checkout.ts"

export const machine = (): string => process.env.THRONE_HOST || "127.0.0.1"

/** A script's stdout, trimmed, or undefined when it fails or the machine is not reached (its stderr shows). */
export const onMachine = (script: string): string | undefined => {
  const home = process.env.HOME ?? ""
  const key = (process.env.THRONE_SSH_KEY || join(home, ".ssh/alchemy_localhost")).replace(
    /^~(?=\/|$)/,
    home,
  )
  const user = process.env.THRONE_HOST_USER || (attempt(["id", "-un"]) ?? "")
  const ran = Bun.spawnSync(
    [
      "ssh",
      "-o",
      "BatchMode=yes",
      "-o",
      "IdentitiesOnly=yes",
      "-i",
      key,
      ...(process.env.THRONE_SSH_PORT ? ["-p", process.env.THRONE_SSH_PORT] : []),
      `${user}@${machine()}`,
      script,
    ],
    { stdin: "ignore", stdout: "pipe", stderr: "inherit" },
  )
  return ran.exitCode === 0 ? ran.stdout.toString().trim() : undefined
}
