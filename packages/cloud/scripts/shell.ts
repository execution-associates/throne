// The files of the shell that runs in a person's browser, for the site to serve: Linux (unkernel), its
// Alpine and herdr-core for it, each by the version and the checksum written here, with the licence
// that it comes under beside it.
//   bun packages/cloud/scripts/shell.ts <folder>
// They go to <folder>/<version>/, and the Worker's SHELL is that path on the site. Without a folder they
// are only fetched, to where the next time finds them: `bun run setup` does that for the tests.
import { createHash } from "node:crypto"
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { homedir, tmpdir } from "node:os"
import { join } from "node:path"

const unkernel = "0.3.0-261211-8c60aa6"
const core = "0.1.23"
/** Of all of these together: another one is served at another path, and a browser keeps each for good. */
export const version = "1"

const sources = {
  // npm's own word on it (`dist.integrity`).
  "unkernel.tgz": {
    url: `https://registry.npmjs.org/unkernel/-/unkernel-${unkernel}.tgz`,
    sha512:
      "jT9F0JIsmmdXmi2217tgIWDaE5HtquEUkrlj8mhFLBdKhTqlXebkZUqVgoavG6YUThvKMOQB9dnZreEOrpn+8g==",
  },
  // Its release's distros.json.
  "alpine.erofs": {
    url: `https://github.com/pithings/unkernel/releases/download/v${unkernel}/alpine.erofs`,
    sha256: "562fe5903b78ff621cb06ba89c16a07a62eb951fbbad3a2873975a09541c28bc",
  },
  // Its release's manifest.json.
  "herdr-core.tar.gz": {
    url: `https://releases.herdr.dev/core/${core}/herdr-core-linux-aarch64.tar.gz`,
    sha256: "7ea2d4a3ed1d5b8b93331f72666aabf6e219dc73c1791a84ab4ff4a6ef93483d",
  },
} as const

const kept = join(homedir(), ".cache/throne-shell", `${unkernel}-${core}`)

async function fetched(name: keyof typeof sources): Promise<string> {
  const path = join(kept, name)
  const source = sources[name]
  const right = (bytes: Uint8Array) =>
    "sha512" in source
      ? createHash("sha512").update(bytes).digest("base64") === source.sha512
      : createHash("sha256").update(bytes).digest("hex") === source.sha256
  if (existsSync(path) && right(await Bun.file(path).bytes())) return path
  const answer = await fetch(source.url)
  if (!answer.ok) throw new Error(`${source.url} answered ${answer.status}`)
  const bytes = await answer.bytes()
  if (!right(bytes)) throw new Error(`${source.url} is not what it was: its checksum is another`)
  mkdirSync(kept, { recursive: true })
  // Whole or not at all, should two of these run at once.
  writeFileSync(`${path}.${process.pid}`, bytes)
  renameSync(`${path}.${process.pid}`, path)
  return path
}

const about = `The shell in your browser is made of these programs, each under its own licence.

unkernel ${unkernel} (web.mjs, _chunks/, unkernel.wasm)
  https://github.com/pithings/unkernel, tag v${unkernel}
  Its JavaScript is under the MIT licence (unkernel/LICENSE-MIT). unkernel.wasm holds Linux, which is
  under the GNU General Public License, version 2 (unkernel/LICENSE). Its source, with the patches
  and what builds it, is in that repository at that tag; unkernel/THIRD-PARTY.md names each part.
Alpine Linux (alpine.erofs)
  Built by the same repository from Alpine's packages, each under its own licence. In the shell,
  apk info --license NAME says which; the sources are at https://git.alpinelinux.org/aports.
herdr-core ${core} (hc)
  Under the Apache License 2.0 (herdr-core/LICENSE), and what it includes under
  herdr-core/THIRD-PARTY-NOTICES.
`

/** Puts them in \`folder\`, and answers their path below it. */
export async function shellFiles(folder: string): Promise<string> {
  const [linux, alpine, hc] = await Promise.all([
    fetched("unkernel.tgz"),
    fetched("alpine.erofs"),
    fetched("herdr-core.tar.gz"),
  ])
  const to = join(folder, version)
  const open = mkdtempSync(join(tmpdir(), "throne-shell-"))
  try {
    for (const archive of [linux, hc]) await Bun.$`tar xzf ${archive} -C ${open}`.quiet()
    rmSync(to, { recursive: true, force: true })
    mkdirSync(to, { recursive: true })
    const put = (from: string, name: string) => cpSync(join(open, from), join(to, name))
    for (const name of [
      "web.mjs",
      "unkernel.wasm",
      "_chunks/core.mjs",
      "_chunks/rolldown-runtime.mjs",
    ])
      put(`package/dist/${name}`, name)
    for (const name of ["LICENSE", "LICENSE-MIT", "THIRD-PARTY.md"])
      put(`package/${name}`, `licences/unkernel/${name}`)
    cpSync(alpine, join(to, "alpine.erofs"))
    put("herdr-core", "hc")
    for (const name of ["LICENSE", "THIRD-PARTY-NOTICES"]) put(name, `licences/herdr-core/${name}`)
    writeFileSync(join(to, "licences/README.txt"), about)
  } finally {
    rmSync(open, { recursive: true, force: true })
  }
  return version
}

if (import.meta.main) {
  const [folder] = process.argv.slice(2)
  if (folder) console.log(join(folder, await shellFiles(folder)))
  else for (const name of Object.keys(sources)) await fetched(name as keyof typeof sources)
}
