// The container that jobs' programs run in (container/): built, and tried as it really is. Either needs
// a Docker, which is that of a virtual machine of this checkout's own (container/isb.yaml).
//
//   bun run container:build [folder]   the image as a file to push, and its id (.dev/container)
//   bun run container:test             test/container.real.ts: before a release that changes what runs in
//                                      it. It is no part of `bun run verify`, which has no Docker.
import { mkdirSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { root, run, sandboxEnv } from "../../../infra/src/checkout.ts"

const folder = join(root, "packages/cloud/container")
const isb = (...argv: string[]) => run(["isb", ...argv], { cwd: folder, env: sandboxEnv() })
const inside = async (script: string) => {
  const code = await isb("exec", "dev", "--", "bash", "-lc", script)
  if (code !== 0) process.exit(code)
}
const image = "throne-box"

await isb("up", "-d")
await inside(`command -v docker >/dev/null || {
  apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq \\
    docker.io docker-buildx curl ca-certificates procps >/dev/null; }`)

const [what, to = ".dev/container"] = process.argv.slice(2)
// For the tests too, whose runtime then finds each of its layers made.
if (what === "build" || what === "test")
  await inside(`cd packages/cloud/container && docker build --platform linux/amd64 -t ${image} .`)
if (what === "build") {
  const out = resolve(root, to)
  mkdirSync(out, { recursive: true })
  const said = async (script: string) => {
    const child = Bun.spawn(["isb", "exec", "dev", "--", "bash", "-c", script], {
      cwd: folder,
      env: { ...process.env, ...sandboxEnv() },
      stderr: "inherit",
    })
    return (await new Response(child.stdout).text()).trim()
  }
  const file = join(out, `${image}.tar.gz`)
  const saved = Bun.spawn(
    ["isb", "exec", "dev", "--", "bash", "-c", `docker save ${image} | gzip -1`],
    {
      cwd: folder,
      env: { ...process.env, ...sandboxEnv() },
      stdout: Bun.file(file),
      stderr: "inherit",
    },
  )
  if ((await saved.exited) !== 0) process.exit(1)
  const id = await said(`docker inspect ${image} --format '{{.Id}}'`)
  const packages = await said(
    `docker run --rm --entrypoint cat ${image} /usr/share/doc/packages.txt`,
  )
  writeFileSync(join(out, "packages.txt"), `${packages}\n`)
  const sum = new Bun.CryptoHasher("sha256")
  for await (const part of Bun.file(file).stream()) sum.update(part)
  writeFileSync(join(out, "image.txt"), `${id}\n${sum.digest("hex")}  ${image}.tar.gz\n`)
  console.log(`${file}\nimage ${id}\nwhat is in it: ${join(out, "packages.txt")}`)
} else if (what === "test")
  await inside(
    ". scripts/toolchain.sh && bun test --timeout 180000 ./packages/cloud/test/container.real.ts",
  )
else {
  console.error("bun packages/cloud/scripts/container.ts build [folder] | test")
  process.exit(1)
}
