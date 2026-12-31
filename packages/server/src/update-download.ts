import { createHash } from "node:crypto"
import {
  chmod,
  link,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readdir,
  rename,
  rm,
  symlink,
} from "node:fs/promises"
import { dirname, join, resolve } from "node:path"
import { createTarDecoder } from "modern-tar"

const repo = "execution-associates/throne"
const releases = `https://github.com/${repo}/releases/download`
const commands = ["throne-ask", "throne-ask-wait"]
const mib = 1024 * 1024

async function save(body: ReadableStream<Uint8Array>, path: string, limit: number) {
  const file = await open(path, "wx", 0o600)
  const hash = createHash("sha256")
  let size = 0
  try {
    await body.pipeTo(
      new WritableStream({
        async write(chunk: Uint8Array) {
          size += chunk.length
          if (size > limit) throw new Error("Update exceeds the size limit.")
          hash.update(chunk)
          await file.writeFile(chunk)
        },
      }),
    )
    return hash.digest("hex")
  } finally {
    await file.close()
  }
}

// The attested checksums bind each platform name to its archive digest. With
// the bundle on disk gh needs no login, and supplies its own trusted roots.
async function verify(checksums: string, tag: string) {
  const gh = Bun.which("gh")
  if (!gh) throw new Error("Automatic updates require a recent GitHub CLI (gh) on PATH.")
  const child = Bun.spawn(
    [
      gh,
      "attestation",
      "verify",
      checksums,
      "--bundle",
      `${checksums}.sigstore.json`,
      "--repo",
      repo,
      "--source-ref",
      `refs/tags/${tag}`,
      "--cert-identity",
      `https://github.com/${repo}/.github/workflows/release.yml@refs/tags/${tag}`,
      "--deny-self-hosted-runners",
    ],
    { stdin: "ignore", stdout: "ignore", stderr: "ignore", timeout: 60_000 },
  )
  if ((await child.exited) !== 0)
    throw new Error("GitHub could not verify the release attestation.")
}

async function unpack(archive: string, root: string, stage: string, bundle: boolean) {
  const entries = Bun.file(archive)
    .stream()
    .pipeThrough(new DecompressionStream("gzip"))
    .pipeThrough(createTarDecoder({ strict: true }))
  const seen = new Set<string>()
  let remaining = 512 * mib
  for await (const { header, body } of entries) {
    const directory = header.type === "directory"
    const name = directory ? header.name.replace(/\/$/, "") : header.name
    const [base, ...parts] = name.split("/")
    if (
      base !== root ||
      parts.some((part) => !/^[\w.-]+$/.test(part) || part === "." || part === "..") ||
      seen.has(name) ||
      seen.size >= 4096 ||
      !Number.isSafeInteger(header.size) ||
      header.size < 0 ||
      header.size > remaining
    ) {
      throw new Error("Invalid update archive entry.")
    }
    remaining -= header.size
    seen.add(name)
    const path = parts.join("/")
    if (directory && (!path || parts[0] === "mod") && !header.size) continue
    if (
      commands.includes(path) &&
      header.type === "symlink" &&
      header.linkname === "throne" &&
      !header.size
    ) {
      continue
    }
    const binary = path === "throne"
    if (
      header.type !== "file" ||
      !(binary || path.startsWith("mod/")) ||
      (binary && !header.size)
    ) {
      throw new Error("Unexpected file or link in update archive.")
    }
    if (!binary && !bundle) {
      await body.cancel()
      continue
    }
    const output = join(stage, path)
    await mkdir(dirname(output), { recursive: true })
    await save(body, output, header.size)
  }
  await chmod(join(stage, "throne"), 0o755)
  if (bundle) {
    if (
      !commands.every((file) => seen.has(`${root}/${file}`)) ||
      !(await Bun.file(join(stage, "mod/.claude-plugin/plugin.json")).exists())
    ) {
      throw new Error("Incomplete update bundle.")
    }
    for (const command of commands) await symlink("throne", join(stage, command))
  }
}

/** Stage a new executable, or a complete release in an existing empty directory. */
export async function downloadUpdate(
  version: string,
  destination: string,
  automatic: boolean,
  bundle = false,
): Promise<void> {
  if (!/^(?:0|[1-9]\d*)(?:\.(?:0|[1-9]\d*)){2}$/.test(version)) {
    throw new Error("Invalid update version.")
  }
  const platform = `${process.platform}-${process.arch}`
  if (!["linux-x64", "linux-arm64", "darwin-arm64"].includes(platform)) {
    throw new Error(`Unsupported update platform ${platform}.`)
  }
  if (
    bundle &&
    (!(await lstat(destination)).isDirectory() || (await readdir(destination)).length)
  ) {
    throw new Error("The update directory must be empty.")
  }
  const base =
    Bun.env.NODE_ENV === "test" ? (process.env.THRONE_TEST_RELEASES ?? releases) : releases
  const tag = `v${version}`
  const root = `throne-${version}-${platform}`
  const archive = `${root}.tar.gz`
  const temp = await mkdtemp(join(dirname(resolve(destination)), ".throne-download-"))
  async function download(name: string, limit: number) {
    const res = await fetch(`${base}/${tag}/${name}`, { signal: AbortSignal.timeout(300_000) })
    if (!res.ok || !res.body) throw new Error(`Could not download ${name} (HTTP ${res.status}).`)
    return save(res.body, join(temp, name), limit)
  }
  try {
    await download("checksums.txt", 64 * 1024)
    const checksums = join(temp, "checksums.txt")
    if (automatic) {
      await download("checksums.txt.sigstore.json", mib)
      await verify(checksums, tag)
    }
    const matches = (await Bun.file(checksums).text())
      .split(/\r?\n/)
      .filter((line) => line.slice(64) === `  ${archive}`)
    const digest = matches[0]?.slice(0, 64)
    if (matches.length !== 1 || !digest || !/^[a-f0-9]{64}$/.test(digest)) {
      throw new Error("Missing or invalid release checksum.")
    }
    if ((await download(archive, 256 * mib)) !== digest)
      throw new Error("Update checksum mismatch.")
    const stage = join(temp, "stage")
    await mkdir(stage)
    await unpack(join(temp, archive), root, stage, bundle)
    if (bundle) await rename(stage, destination)
    else await link(join(stage, "throne"), destination)
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
}
