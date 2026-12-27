// The published throne of this checkout's version, put in dist/ where a build
// would leave its own: for a machine without the isb sandbox a build runs in.
import { createHash } from "node:crypto"
import { chmodSync, mkdirSync, mkdtempSync, renameSync, rmSync } from "node:fs"
import { join } from "node:path"
import { fail, must, output } from "./checkout.ts"
import { onMachine } from "./machine.ts"

const RELEASES = "https://github.com/execution-associates/throne/releases/download"

/** The release archive's platform for `uname -sm`; the units are systemd's, so Linux only. */
export const platformOf = (uname: string): string | undefined =>
  ({
    "Linux x86_64": "linux-x64",
    "Linux amd64": "linux-x64",
    "Linux aarch64": "linux-arm64",
    "Linux arm64": "linux-arm64",
  })[uname]

/** `archive`'s sha256 in a checksums.txt. */
export const checksumOf = (checksums: string, archive: string): string | undefined =>
  checksums
    .split("\n")
    .map((line) => line.trim().split(/\s+/))
    .find(([, name]) => name === archive)?.[0]

const download = async (url: string): Promise<Uint8Array> => {
  const response = await fetch(url)
  if (!response.ok) return fail(`deploy: ${url}: ${response.status}`)
  return new Uint8Array(await response.arrayBuffer())
}

export const fetchPublished = async (checkout: string): Promise<void> => {
  const uname = onMachine("uname -sm")
  if (uname === undefined) return fail("deploy: could not reach the machine; nothing was deployed")
  const platform = platformOf(uname)
  if (platform === undefined) return fail(`deploy: no throne service for ${uname}: it needs Linux`)
  const { version } = JSON.parse(
    await output(["git", "show", "HEAD:package.json"], { cwd: checkout }),
  ) as { version: string }
  const name = `throne-${version}-${platform}`
  const from = `${RELEASES}/v${version}`
  console.error(`deploy: downloading ${name}`)
  const [bytes, checksums] = await Promise.all([
    download(`${from}/${name}.tar.gz`),
    download(`${from}/checksums.txt`),
  ])
  const want = checksumOf(new TextDecoder().decode(checksums), `${name}.tar.gz`)
  if (want === undefined || want !== createHash("sha256").update(bytes).digest("hex"))
    return fail(`deploy: checksum mismatch for ${name}.tar.gz`)

  const dist = join(checkout, "dist")
  mkdirSync(dist, { recursive: true })
  const unpacked = mkdtempSync(join(dist, "release."))
  try {
    await must(["tar", "-xzf", "-", "-C", unpacked, `${name}/throne`], { stdin: bytes })
    chmodSync(join(unpacked, name, "throne"), 0o755)
    renameSync(join(unpacked, name, "throne"), join(dist, "throne"))
    // A build's: it would speak for a gateway this binary does not hold.
    rmSync(join(dist, "llm-service.js"), { force: true })
  } finally {
    rmSync(unpacked, { recursive: true, force: true })
  }
}
