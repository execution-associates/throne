// The herdr-core a release carries for machines with two accounts, whose
// updater replaces it with throne: the pinned build (infra/src/herdr-core.ts),
// checked and packed again under the release's name, with its licence, so the
// release's signed checksums cover it.
//
//   bun scripts/core-asset.ts <version> <folder>
import { createHash } from "node:crypto"
import { mkdirSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { HERDR_CORE } from "../infra/src/herdr-core.ts"

export const coreSources = {
  "linux-x64": { name: "x86_64", sha256: HERDR_CORE.sha256 },
  "linux-arm64": {
    name: "aarch64",
    sha256: "98757985245d45f8d73dd85e68b139b7f167c28488bb89edd9834c3f5a5cf4cf",
  },
}
export const coreArchive = (version: string, platform: string) =>
  `throne-core-${version}-${platform}`

/** Both archives into `out`, or neither: false when a build could not be had. */
export async function packCores(
  version: string,
  out: string,
  { base = "https://releases.herdr.dev/core", timeoutMs = 60_000, tries = 3, waitMs = 5000 } = {},
) {
  const stage = mkdtempSync(join(tmpdir(), "throne-core-"))
  const made: string[] = []
  const fetched = async (url: string, sha256: string) => {
    for (let i = 1; ; i++) {
      try {
        const response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) })
        if (!response.ok) throw new Error(`HTTP ${response.status}`)
        const bytes = await response.bytes()
        if (createHash("sha256").update(bytes).digest("hex") !== sha256)
          throw new Error("it is not the pinned build")
        return bytes
      } catch (error) {
        console.error(`${url}: ${error instanceof Error ? error.message : error}`)
        if (i >= tries) throw error
        await Bun.sleep(waitMs)
      }
    }
  }
  try {
    for (const [platform, source] of Object.entries(coreSources)) {
      const url = `${base}/${HERDR_CORE.version}/herdr-core-linux-${source.name}.tar.gz`
      const bytes = await fetched(url, source.sha256)
      const name = coreArchive(version, platform)
      mkdirSync(join(stage, name))
      const archive = join(resolve(out), `${name}.tar.gz`)
      made.push(archive)
      const unpack = Bun.spawnSync(["tar", "-xz", "-C", join(stage, name)], { stdin: bytes })
      const pack = Bun.spawnSync(["tar", "-C", stage, "-czf", archive, name])
      if (!unpack.success || !pack.success) throw new Error(`could not pack ${name}`)
    }
    return true
  } catch (error) {
    console.error(error instanceof Error ? error.message : error)
    for (const archive of made) rmSync(archive, { force: true })
    return false
  } finally {
    rmSync(stage, { recursive: true, force: true })
  }
}

if (import.meta.main) {
  const [version, out] = process.argv.slice(2)
  if (!version || !out) throw new Error("usage: bun scripts/core-asset.ts <version> <folder>")
  // The release goes out without them: machines with two accounts wait for the next.
  if (!(await packCores(version, out, { base: process.env.THRONE_TEST_CORE_BASE })))
    console.log("::warning::No herdr-core in this release: two-account machines skip it.")
}
