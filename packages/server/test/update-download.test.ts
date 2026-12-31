import { expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { mkdir, mkdtemp, readdir, readlink, rm, stat, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { packTar, type TarEntry } from "modern-tar"
import { downloadUpdate } from "../src/update-download"

const version = "1.2.3"
const root = `throne-${version}-${process.platform}-${process.arch}`
const archive = `${root}.tar.gz`
function file(path: string, body: string): TarEntry {
  return { header: { name: `${root}/${path}`, size: body.length }, body }
}
function alias(path: string, linkname = "throne"): TarEntry {
  return { header: { name: `${root}/${path}`, type: "symlink", size: 0, linkname } }
}
const binary = file("throne", "program")
const release = [
  { header: { name: `${root}/`, type: "directory", size: 0 } } as TarEntry,
  binary,
  alias("throne-ask"),
  alias("throne-ask-wait"),
  file("mod/.claude-plugin/plugin.json", "{}"),
]

async function fixture(run: (dir: string, assets: Map<string, BodyInit>) => Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(), "throne-download-"))
  const assets = new Map<string, BodyInit>()
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req) {
      const asset = assets.get(new URL(req.url).pathname)
      return asset ? new Response(asset) : new Response(null, { status: 404 })
    },
  })
  const prior = process.env.THRONE_TEST_RELEASES
  try {
    expect(process.env.NODE_ENV).toBe("test")
    process.env.THRONE_TEST_RELEASES = server.url.origin
    await run(dir, assets)
  } finally {
    if (prior === undefined) delete process.env.THRONE_TEST_RELEASES
    else process.env.THRONE_TEST_RELEASES = prior
    await server.stop(true)
    await rm(dir, { recursive: true, force: true })
  }
}

const checksums = `/v${version}/checksums.txt`
async function publish(assets: Map<string, BodyInit>, entries: TarEntry[]) {
  const bytes = Bun.gzipSync(await packTar(entries))
  assets.set(`/v${version}/${archive}`, bytes)
  const sha = createHash("sha256").update(bytes).digest("hex")
  assets.set(checksums, `${sha}  ${archive}\n`)
}

test("stages only the executable or the complete bundle, without replacing an existing file", () =>
  fixture(async (dir, assets) => {
    await publish(assets, release)
    const target = join(dir, "new")
    await downloadUpdate(version, target, false, false, true)
    expect(await readdir(dir)).toEqual(["new"])
    expect(await Bun.file(target).text()).toBe("program")
    expect((await stat(target)).mode & 0o777).toBe(0o755)
    await writeFile(target, "old")
    const link = join(dir, "link")
    await symlink(target, link)
    for (const path of [target, link]) {
      await expect(downloadUpdate(version, path, false, false, true)).rejects.toThrow()
    }
    expect(await Bun.file(target).text()).toBe("old")
    const bundle = join(dir, "bundle")
    await mkdir(bundle)
    await downloadUpdate(version, bundle, false, true, true)
    expect(await Bun.file(join(bundle, "throne")).text()).toBe("program")
    expect(await Bun.file(join(bundle, "mod/.claude-plugin/plugin.json")).text()).toBe("{}")
    for (const command of ["throne-ask", "throne-ask-wait"]) {
      expect(await readlink(join(bundle, command))).toBe("throne")
    }
    await expect(downloadUpdate(version, bundle, false, true, true)).rejects.toThrow("empty")
  }))

test("rejects invalid versions, unsigned automatic updates and ambiguous or mismatched checksums", () =>
  fixture(async (dir, assets) => {
    const target = join(dir, "new")
    for (const bad of ["v1.2.3", "1.2", "01.2.3", "1.2.3-rc", "1.2.3/..", "1.2.3\n"]) {
      await expect(downloadUpdate(bad, target, false, false, true)).rejects.toThrow("version")
    }
    await publish(assets, release)
    await expect(downloadUpdate(version, target, true)).rejects.toThrow("No proof")
    await expect(downloadUpdate(version, target, false)).rejects.toThrow("No proof")
    await expect(downloadUpdate(version, target, true, false, true)).rejects.toThrow("No proof")
    assets.set(`${checksums}.sigstore.json`, "malformed")
    await expect(downloadUpdate(version, target, false, false, true)).rejects.toThrow(
      "could not verify",
    )
    assets.delete(`${checksums}.sigstore.json`)
    const original = String(assets.get(checksums))
    for (const invalid of [
      original.repeat(2),
      `${"0".repeat(64)}  ${archive}\n`,
      original.trim() + ".old",
    ]) {
      assets.set(checksums, invalid)
      await expect(downloadUpdate(version, target, false, false, true)).rejects.toThrow("checksum")
    }
    expect(await readdir(dir)).toEqual([])
  }))

test("rejects paths outside the mod, links, duplicate files and incomplete bundles before publication", () =>
  fixture(async (dir, assets) => {
    const bundle = join(dir, "bundle")
    await mkdir(bundle)
    for (const entries of [
      [...release, file("mod/../../escape", "bad")],
      [...release, alias("mod/danger", "../../escape")],
      [binary, alias("throne-ask", "../other"), ...release.slice(3)],
      [...release, binary],
      [binary],
    ]) {
      await publish(assets, entries)
      await expect(downloadUpdate(version, bundle, false, true, true)).rejects.toThrow()
      expect(await readdir(bundle)).toEqual([])
      expect(await readdir(dir)).toEqual(["bundle"])
    }
  }))
