// Where a command run on this machine finds throne: $THRONE_URL, which throne gives what it
// starts; $THRONE_PORT; else what the service here was installed with. The installer's port is
// not the program's own default, and a shell somebody opens is told neither.
import { readFileSync } from "node:fs"

const defaultPort = "8390"
export const serviceEnvFile = "/etc/throne.env"

const servicePort = (file: string): string | undefined => {
  try {
    return /^THRONE_PORT=["']?(\d{1,5})["']?\s*$/m.exec(readFileSync(file, "utf8"))?.[1]
  } catch {
    // No service here, or one whose settings are not this user's to read.
    return undefined
  }
}

/** This machine's throne, without a trailing slash. */
export const localBase = (
  env: Readonly<Record<string, string | undefined>> = process.env,
  file = serviceEnvFile,
): string => {
  const url = env.THRONE_URL?.trim()
  if (url) return url.replace(/\/+$/, "")
  return `http://127.0.0.1:${env.THRONE_PORT?.trim() || servicePort(file) || defaultPort}`
}
