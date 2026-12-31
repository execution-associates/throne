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
import { standIn } from "./update-stand-in.ts"
import { verifyRelease } from "./update-provenance.ts"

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

const coreFiles = ["herdr-core", "LICENSE", "THIRD-PARTY-NOTICES"]

async function unpack(
  archive: string,
  root: string,
  stage: string,
  bundle: boolean,
  core: boolean,
) {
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
    if (core) {
      if (header.type !== "file" || !coreFiles.includes(path) || !header.size)
        throw new Error("Unexpected file or link in update archive.")
      await save(body, join(stage, path), header.size)
      continue
    }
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
  if (core) return chmod(join(stage, "herdr-core"), 0o755)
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

export class MissingProof extends Error {}
/** The release is signed and carries no herdr-core: not for two accounts yet. */
export class NoCore extends Error {}
export class DownloadUnavailable extends Error {}

/** Stage a new executable, or a complete release in an existing empty directory.
 * `core` is the herdr-core the same signed release carries, staged the same way.
 * Answers when the release was signed. */
export async function downloadUpdate(
  version: string,
  destination: string,
  automatic: boolean,
  bundle = false,
  unverified = false,
  core = false,
): Promise<number | undefined> {
  if (!/^(?:0|[1-9]\d*)(?:\.(?:0|[1-9]\d*)){2}$/.test(version)) {
    throw new Error("Invalid update version.")
  }
  const platform = `${process.platform}-${process.arch}`
  if (!["linux-x64", "linux-arm64", "darwin-arm64"].includes(platform)) {
    throw new Error(`Unsupported update platform ${platform}.`)
  }
  if (
    (bundle || core) &&
    (!(await lstat(destination)).isDirectory() || (await readdir(destination)).length)
  ) {
    throw new Error("The update directory must be empty.")
  }
  const base =
    standIn() ||
    (Bun.env.NODE_ENV === "test" ? (process.env.THRONE_TEST_RELEASES ?? releases) : releases)
  const tag = `v${version}`
  const root = `throne-${core ? "core-" : ""}${version}-${platform}`
  const archive = `${root}.tar.gz`
  const temp = await mkdtemp(join(dirname(resolve(destination)), ".throne-download-"))
  async function download(name: string, limit: number) {
    let res: Response
    try {
      res = await fetch(`${base}/${tag}/${name}`, { signal: AbortSignal.timeout(180_000) })
    } catch {
      throw new DownloadUnavailable("Could not reach GitHub. Try again later.")
    }
    if (res.status === 404 && name === "checksums.txt.sigstore.json") {
      if (!automatic && unverified) return undefined
      throw new MissingProof("No proof was published for this release. Nothing was installed.")
    }
    if (!res.ok || !res.body)
      throw new DownloadUnavailable(`Could not download ${name} (HTTP ${res.status}).`)
    return save(res.body, join(temp, name), limit).catch((error: unknown) => {
      if (
        error instanceof TypeError ||
        error instanceof DOMException ||
        (error instanceof Error && "code" in error)
      )
        throw new DownloadUnavailable("The download was interrupted. Try again later.")
      throw error
    })
  }
  let signed: number | undefined
  try {
    await download("checksums.txt", 64 * 1024)
    const checksums = join(temp, "checksums.txt")
    const manifest = Buffer.from(await Bun.file(checksums).arrayBuffer())
    if (await download("checksums.txt.sigstore.json", mib)) {
      const proof = await Bun.file(`${checksums}.sigstore.json`).text()
      // A test's stand-in signs nothing: its proof is the digest, spelled out, and when it was signed.
      if (!standIn()) signed = await verifyRelease(manifest, proof, tag)
      else {
        const [name, digest, at] = proof.trim().split(" ")
        if (name !== "stand-in" || digest !== createHash("sha256").update(manifest).digest("hex"))
          throw new Error("Throne could not verify the release. Nothing was installed.")
        signed = Number(at ?? 1)
      }
    }
    const matches = manifest
      .toString("utf8")
      .split(/\r?\n/)
      .filter((line) => line.slice(64) === `  ${archive}`)
    if (core && !matches.length) throw new NoCore("This release carries no herdr-core.")
    const digest = matches[0]?.slice(0, 64)
    if (matches.length !== 1 || !digest || !/^[a-f0-9]{64}$/.test(digest)) {
      throw new Error("Missing or invalid release checksum.")
    }
    if ((await download(archive, 256 * mib)) !== digest)
      throw new Error("Update checksum mismatch.")
    const stage = join(temp, "stage")
    await mkdir(stage)
    await unpack(join(temp, archive), root, stage, bundle, core)
    if (bundle || core) await rename(stage, destination)
    else await link(join(stage, "throne"), destination)
    return signed
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
}
