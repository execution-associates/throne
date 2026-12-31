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

if (import.meta.main) {
  const [version, out] = process.argv.slice(2)
  if (!version || !out) throw new Error("usage: bun scripts/core-asset.ts <version> <folder>")
  const stage = mkdtempSync(join(tmpdir(), "throne-core-"))
  try {
    for (const [platform, source] of Object.entries(coreSources)) {
      const url = `https://releases.herdr.dev/core/${HERDR_CORE.version}/herdr-core-linux-${source.name}.tar.gz`
      const bytes = await (await fetch(url)).bytes()
      if (createHash("sha256").update(bytes).digest("hex") !== source.sha256)
        throw new Error(`${url} is not the pinned build`)
      const name = coreArchive(version, platform)
      mkdirSync(join(stage, name))
      const unpack = Bun.spawnSync(["tar", "-xz", "-C", join(stage, name)], { stdin: bytes })
      const pack = Bun.spawnSync([
        "tar",
        "-C",
        stage,
        "-czf",
        join(resolve(out), `${name}.tar.gz`),
        name,
      ])
      if (!unpack.success || !pack.success) throw new Error(`could not pack ${name}`)
    }
  } finally {
    rmSync(stage, { recursive: true, force: true })
  }
}
