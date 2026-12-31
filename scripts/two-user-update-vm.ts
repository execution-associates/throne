// In a disposable Ubuntu VM only: updates of a two-account install, against a
// stand-in for published releases that only a test build of throne can be
// pointed at (packages/server/src/update-stand-in.ts). The installed build and
// the archives in /root/releases are compiled with
// `--define THRONE_TEST_STAND_IN='"http://127.0.0.1:9999"'`.
//
//   bun scripts/two-user-update-vm.ts --disposable            updates and a failed one
//   bun scripts/two-user-update-vm.ts --disposable --half     leaves one half done; reboot then
//   bun scripts/two-user-update-vm.ts --disposable --after-reboot
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs"

const run = (...argv: string[]) => {
  const result = Bun.spawnSync(argv, { cwd: "/", stdin: "ignore", stderr: "inherit" })
  assert(result.success, argv.join(" "))
  return result.stdout.toString().trim()
}
assert(
  process.argv.includes("--disposable") &&
    process.getuid?.() === 0 &&
    run("systemd-detect-virt", "--vm") &&
    existsSync("/usr/local/bin/throne-as-agents"),
)
const base = "http://127.0.0.1:8290"
const sha = (bytes: string | Uint8Array) => createHash("sha256").update(bytes).digest("hex")
const wait = async (what: string, ready: () => Promise<boolean> | boolean, seconds = 300) => {
  for (const until = Date.now() + seconds * 1000; Date.now() < until;) {
    if (await ready()) return
    await Bun.sleep(1000)
  }
  throw Error(`Timed out waiting for ${what}`)
}
/** What an update must either replace together or put back whole. */
const installed = () =>
  Object.fromEntries(
    [
      "/usr/local/bin/throne",
      "/usr/local/bin/herdr-core",
      "/usr/local/bin/mod/.claude-plugin/plugin.json",
      "/usr/local/bin/throne-as-agents",
      "/usr/local/sbin/throne-update-request",
      "/etc/throne.nft",
      "/etc/sudoers.d/throne-agents",
      "/etc/systemd/system/throne.service",
      "/etc/systemd/system/throne-local-proxy.service",
      "/etc/systemd/system/throne-local-proxy.socket",
      "/etc/throne.env",
    ].map((path) => [
      path,
      `${statSync(path).mode} ${statSync(path).uid} ${sha(readFileSync(path))}`,
    ]),
  )
const sql = (query: string) =>
  run("runuser", "-u", "postgres", "--", "psql", "-XAtq", "-d", "throne", "-c", query)

type State = {
  current: string
  latest: string | null
  enabled: boolean
  mode: string
  busy: boolean
  failed: boolean
  result: string | null
}
const state = async (body?: object): Promise<State | undefined> => {
  try {
    const response = await fetch(`${base}/api/throne-updates`, {
      ...(body && {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
      signal: AbortSignal.timeout(20_000),
    })
    const answer = await response.json()
    assert(response.ok, answer.error)
    return answer
  } catch (error) {
    if (body) throw error
    return undefined
  }
}

// The stand-in: what GitHub would answer, from files made by the test.
let listed: string[] = []
let forged = ""
Bun.serve({
  hostname: "127.0.0.1",
  port: 9999,
  async fetch(request) {
    const path = new URL(request.url).pathname
    if (path === "/releases")
      return Response.json(
        listed.map((version) => ({
          tag_name: `v${version}`,
          draft: false,
          prerelease: false,
          body: "test",
        })),
      )
    const [, version, name] = path.match(/^\/v([\d.]+)\/([\w.-]+)$/) ?? []
    if (!version) return new Response("", { status: 404 })
    const archives = ["throne-", "throne-core-"].map((kind) => `${kind}${version}-linux-x64.tar.gz`)
    if (!(await Bun.file(`/root/releases/${archives[0]}`).exists()))
      return new Response("", { status: 404 })
    let manifest = ""
    for (const archive of archives)
      manifest += `${sha(await Bun.file(`/root/releases/${archive}`).bytes())}  ${archive}\n`
    if (name === "checksums.txt") return new Response(manifest)
    if (name === "checksums.txt.sigstore.json")
      return new Response(`stand-in ${version === forged ? sha("another") : sha(manifest)}`)
    return archives.includes(name!)
      ? new Response(Bun.file(`/root/releases/${name}`))
      : new Response("", { status: 404 })
  },
})
const [good, later, broken] = ["13.99.0", "13.99.5", "13.99.9"]
/** A terminal of `agents`, and the program in it, which an update must not end. */
const catPids = () => Bun.spawnSync(["pgrep", "-u", "agents", "-x", "cat"]).stdout.toString().trim()
const asThrone = (...args: string[]) =>
  run(
    "runuser",
    "-u",
    "throne",
    "--",
    "env",
    `XDG_RUNTIME_DIR=/run/user/${run("id", "-u", "throne")}`,
    "herdr-core",
    ...args,
  )
const home = async () => {
  try {
    const { machines } = await (await fetch(`${base}/api/machines`)).json()
    return machines.some(
      (m: { name: string; state: string }) => m.name === "home" && m.state === "connected",
    )
  } catch {
    return false
  }
}
const manual = async (version: string) => {
  listed = [version]
  assert.equal((await state({ action: "check" }))!.latest, version)
  assert((await state({ action: "update", version }))!.busy)
}
const finished = async () => {
  let done: State | undefined
  await wait("the update", async () => {
    done = await state()
    return !!done && !done.busy
  })
  return done!
}
const kept = "/root/before-reboot.json"
const journal = "/usr/local/lib/throne-update/journal.json"
const marker = () => sql("SELECT to_regclass('public.broken_release_marker') IS NOT NULL")

if (process.argv.includes("--after-reboot")) {
  const before = JSON.parse(readFileSync(kept, "utf8"))
  await wait("recovery", async () => !existsSync(journal) && !!(await state())?.current)
  const now = await finished()
  assert.equal(now.current, before.version)
  assert(now.failed && now.result?.includes("interrupted"), now.result ?? "")
  assert.deepEqual(installed(), before.installed)
  assert.equal(marker(), "f")
  for (const role of ["local", "bots", "models", "access"])
    run("systemctl", "is-active", `throne-${role}-proxy.socket`)
  assert.equal(run("ss", "-Hlnt", "sport = :5432"), "", "Postgres listens on TCP")
  assert.equal(run("stat", "-L", "-c", "%U %G %a", "/var/run/postgresql"), "postgres postgres 2775")
  console.log("a reboot in the middle of an update put", before.version, "back whole")
  process.exit(0)
}

if (process.argv.includes("--half")) {
  const before = { version: (await state())!.current, installed: installed() }
  writeFileSync(kept, JSON.stringify(before))
  await manual(broken)
  await wait("the new release to be in place", () => marker() === "t", 120)
  assert(existsSync(journal))
  run("sync")
  console.log("half done: reboot now")
  process.exit(0)
}

const first = (await state())!
assert.equal(first.mode, "service")
assert.equal(first.enabled, false, "automatic updates start off")
const start = installed()

forged = good
await manual(good)
let now = await finished()
assert(now.failed && now.result?.includes("could not verify"), now.result ?? "")
assert.equal(now.current, first.current)
assert.deepEqual(installed(), start)
forged = ""
console.log("a release whose signature is wrong changed nothing")

await wait("the agents machine", home)
asThrone("run", "--bg", "--no-parent", "--on", "home", "--cwd", "/home/agents", "--", "/bin/cat")
await wait("its terminal", () => catPids() !== "")
const terminal = catPids()
// As throne makes its own: the copy of the database is throne's to take.
sql(
  "SET ROLE throne; CREATE TABLE kept_by_the_update (word text); INSERT INTO kept_by_the_update VALUES ('here')",
)
listed = ["14.0.0", good]
await state({ action: "check" })
const at = new Date(Date.now() - 60_000).toISOString().slice(11, 16)
await state({ action: "save", enabled: true, time: at, zone: "UTC", days: [0, 1, 2, 3, 4, 5, 6] })
await wait("the automatic update", async () => (await state())?.current === good, 420)
now = await finished()
assert(!now.failed, now.result ?? "")
assert.equal(now.latest, "14.0.0", "a major waits for the owner")
assert.equal(sql("SELECT word FROM kept_by_the_update"), "here")
assert.notDeepEqual(installed(), start)
assert.equal(catPids(), terminal, "the agents' terminal ended")
assert(!now.result?.includes("not connected"), now.result ?? "")
console.log("the schedule updated", first.current, "to", good, "and left the major")
console.log("the core was replaced and the agents' terminal went on")

const before = installed()
await manual(broken)
now = await finished()
assert(now.failed && now.result?.includes(`Restored ${good}`), now.result ?? "")
assert.equal(now.current, good)
assert.deepEqual(installed(), before)
assert.equal(marker(), "f", "the database is the one from before")
assert.equal(sql("SELECT word FROM kept_by_the_update"), "here")
assert(!existsSync(journal))
await wait("its agents machine", home)
assert.equal(sql("SELECT count(*) FROM pg_database WHERE datname LIKE 'throne\\_%'"), "0")
assert.equal(catPids(), terminal, "the agents' terminal ended")
console.log("a release that did not answer was put back whole, database, core and sockets too")

// `agents` break their own core: theirs to do, and it holds no release back.
const theirs = "/home/agents/.local/bin"
run("runuser", "-u", "agents", "--", "mkdir", "-p", theirs)
run(
  "runuser",
  "-u",
  "agents",
  "--",
  "sh",
  "-c",
  `printf '#!/bin/sh\\nexit 1\\n' > ${theirs}/herdr-core; chmod 755 ${theirs}/herdr-core`,
)
await manual(later)
now = await finished()
assert(!now.failed, now.result ?? "")
assert.equal(now.current, later)
assert(now.result?.includes("agents machine is not connected"), now.result ?? "")
run("rm", `${theirs}/herdr-core`)
await wait("the agents machine again", home)
console.log("a broken core of the agents' own left the release in place, with a warning")
// The stand-in would keep this running.
process.exit(0)
