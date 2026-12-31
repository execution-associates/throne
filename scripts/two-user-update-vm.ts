// In a disposable Ubuntu VM only: updates of a two-account install, against a
// stand-in for published releases that only a test build of throne can be
// pointed at (packages/server/src/update-stand-in.ts). The installed build and
// the archives in /root/releases are compiled with
// `--define THRONE_TEST_STAND_IN='"http://127.0.0.1:9999"'`.
//
//   bun scripts/two-user-update-vm.ts --disposable            updates and a failed one
//   bun scripts/two-user-update-vm.ts --disposable --from-old
//
// `--from-old` is for a machine installed from a release without the tap (13.24.x,
// compiled with the stand-in): a failed update of it, and then the one that brings the
// tap, which its updater does not look at. `--half` and `--after-reboot` run there too.
// The broken release takes its layout from /root/throne-new, a build of 13.99.0.
//   bun scripts/two-user-update-vm.ts --disposable --full-disk
//   bun scripts/two-user-update-vm.ts --disposable --forker
//   bun scripts/two-user-update-vm.ts --disposable --half     leaves one half done; reboot then
//   bun scripts/two-user-update-vm.ts --disposable --after-reboot
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"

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
const tapUnits = ["throne-tap.service", "throne-tap-proxy.service", "throne-tap-proxy.socket"].map(
  (name) => `/etc/systemd/system/${name}`,
)
const hasTap = () => existsSync(tapUnits[0]!)
const tapAnswers = async () => {
  try {
    const response = await fetch("http://127.0.0.1:8380/healthz", {
      signal: AbortSignal.timeout(3000),
    })
    return (await response.text()).startsWith("throne-tap ")
  } catch {
    return false
  }
}
/** Nothing of a tap is left: no unit, nothing running, nothing on its port. */
const assertNoTap = () => {
  for (const path of tapUnits) assert(!existsSync(path), path)
  for (const unit of ["throne-tap.service", "throne-tap-proxy.socket"])
    assert.equal(Bun.spawnSync(["systemctl", "is-active", "--quiet", unit]).success, false, unit)
  assert.equal(run("ss", "-Hlnt", "sport = :8380"), "", "something still listens on 8380")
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
      // A release from before the tap has none of its units: putting one back removes them.
      ...tapUnits.filter((path) => existsSync(path)),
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
/** When a release was listed (its dates and its files'), and when it was signed: days ago unless said. */
const hourAgo = Date.now() - 3_600_000
const daysAgo = Date.now() - 4 * 86_400_000
const listedAt: Record<string, number> = {}
const signedAt: Record<string, number> = {}
/** Run once, while the updater waits for a release's herdr-core. */
let during: (() => Promise<void>) | undefined
Bun.serve({
  hostname: "127.0.0.1",
  port: 9999,
  async fetch(request) {
    const path = new URL(request.url).pathname
    if (path === "/releases")
      return Response.json(
        listed.map((version) => {
          const at = new Date(listedAt[version] ?? daysAgo).toISOString()
          return {
            tag_name: `v${version}`,
            draft: false,
            prerelease: false,
            published_at: at,
            assets: [{ name: `throne-${version}-linux-x64.tar.gz`, updated_at: at }],
            body: "test",
          }
        }),
      )
    const [, version, name] = path.match(/^\/v([\d.]+)\/([\w.-]+)$/) ?? []
    if (!version) return new Response("", { status: 404 })
    const archives = ["throne-", "throne-core-"].map((kind) => `${kind}${version}-linux-x64.tar.gz`)
    if (!(await Bun.file(`/root/releases/${archives[0]}`).exists()))
      return new Response("", { status: 404 })
    let manifest = ""
    for (const archive of archives)
      manifest += `${sha(await Bun.file(`/root/releases/${archive}`).bytes())}  ${archive}\n`
    if (name === `throne-core-${version}-linux-x64.tar.gz` && during) {
      const work = during
      during = undefined
      await work()
    }
    if (name === "checksums.txt") return new Response(manifest)
    if (name === "checksums.txt.sigstore.json")
      return new Response(
        `stand-in ${version === forged ? sha("another") : sha(manifest)} ${signedAt[version!] ?? daysAgo}`,
      )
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
  // Neither started by itself on the database that was about to be replaced.
  const withTap = tapUnits[0]! in before.installed
  for (const unit of [
    "throne.service",
    "throne-llm.service",
    ...(withTap ? ["throne-tap.service"] : []),
  ])
    assert(
      run("journalctl", "-b", "-u", unit, "--no-pager").includes(
        "no trigger condition checks were met",
      ),
      `${unit} started on a half-done update`,
    )
  for (const role of ["local", "bots", "models", "access", ...(withTap ? ["tap"] : [])])
    run("systemctl", "is-active", `throne-${role}-proxy.socket`)
  if (withTap) await wait("the tap", tapAnswers, 60)
  else assertNoTap()
  assert.equal(run("ss", "-Hlnt", "sport = :5432"), "", "Postgres listens on TCP")
  assert.equal(
    run("stat", "-c", "%U %G %a", "/var/run/postgresql/.s.PGSQL.5432"),
    "postgres throne-db 770",
  )
  assert.equal(run("stat", "-L", "-c", "%U %G %a", "/var/run/postgresql"), "postgres postgres 2775")
  console.log("a reboot in the middle of an update put", before.version, "back whole")
  process.exit(0)
}

// A disk that `agents` keeps full while a release fails: the program goes back,
// the database waits, and Throne stays stopped until it can.
if (process.argv.includes("--full-disk")) {
  const version = (await state())!.current
  const whole = installed()
  sql("DROP TABLE IF EXISTS broken_release_marker")
  await manual(broken)
  await wait("the broken release to be in place", () => marker() === "t", 120)
  // It takes every block as it is freed, for as long as it runs.
  const filler = Bun.spawn(
    [
      "setpriv",
      "--reuid=agents",
      "--regid=agents",
      "--init-groups",
      "bun",
      "-e",
      `import { openSync, writeSync } from "node:fs"
const file = openSync("/home/agents/fill", "a")
for (;;) {
  for (const block of [Buffer.alloc(1 << 20), Buffer.alloc(1024)]) {
    try { for (;;) writeSync(file, block) } catch {}
  }
  await Bun.sleep(20)
}`,
    ],
    { cwd: "/", stdout: "ignore", stderr: "ignore" },
  )
  const since = run("date", "+%s")
  await wait(
    "the database to be refused",
    () =>
      run("journalctl", "-u", "throne-update", `--since=@${since}`, "--no-pager").includes(
        "The database could not be put back",
      ),
    400,
  )
  assert(existsSync(journal), "the journal stays")
  assert.equal(
    sha(readFileSync("/usr/local/bin/throne")),
    whole["/usr/local/bin/throne"]!.split(" ")[2],
  )
  assert.equal(Bun.spawnSync(["systemctl", "is-active", "--quiet", "throne"]).success, false)
  console.log("with the disk full the program went back, the journal stayed, Throne stayed stopped")
  // Down for good, as a full disk leaves it: only the updater may bring it back.
  run("systemctl", "stop", "postgresql@18-main")
  filler.kill("SIGKILL")
  await filler.exited
  run("rm", "-f", "/home/agents/fill")
  await wait("the next try", () => !existsSync(journal), 300)
  const now = await finished()
  assert(now.failed && now.result?.includes(`Restored ${version}`), now.result ?? "")
  assert.deepEqual(installed(), whole)
  assert.equal(marker(), "f", "the database is the one from before")
  run("systemctl", "is-active", "postgresql@18-main")
  console.log("with room again the next try started Postgres and put the database back")
  process.exit(0)
}

// A program of `agents` that outruns the pause and takes the owner's port while
// its socket is made again: one process waits to bind, another keeps waking it.
if (process.argv.includes("--forker")) {
  const whole = installed()
  const asAgents = (code: string) =>
    Bun.spawn(["setpriv", "--reuid=agents", "--regid=agents", "--init-groups", "bun", "-e", code], {
      cwd: "/",
      stdout: "ignore",
      stderr: "ignore",
    })
  const taker = asAgents(`for (;;) {
  try { Bun.listen({ hostname: "127.0.0.1", port: 8290, socket: { data() {} } }); break }
  catch { await Bun.sleep(1) }
}
setInterval(() => {}, 1000)`)
  await Bun.sleep(500)
  const waker = asAgents(`for (;;) {
  try { process.kill(${taker.pid}, "SIGCONT") } catch { process.exit() }
}`)
  await manual(broken)
  const now = await finished()
  assert(now.failed && now.result?.includes("Restored"), now.result ?? "")
  await wait("their two processes to be ended", () => taker.killed || taker.exitCode !== null, 30)
  waker.kill("SIGKILL")
  assert.deepEqual(installed(), whole)
  assert(run("ss", "-Hlntp", "sport = :8290").includes('"systemd"'), "systemd lost the port")
  assert(
    run("journalctl", "-u", "throne-update", "--since=-10min", "--no-pager").includes(
      "Address already in use",
    ) ||
      run("journalctl", "-u", "throne-update", "--since=-10min", "--no-pager").includes(
        "Job failed",
      ),
    "their program never had the port, so nothing was proved",
  )
  console.log("a program of theirs that took the port was ended and systemd took it back")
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

if (process.argv.includes("--from-old")) {
  const version = (await state())!.current
  assertNoTap()
  const whole = installed()
  await manual(broken)
  let done = await finished()
  assert(done.failed && done.result?.includes(`Restored ${version}`), done.result ?? "")
  assert.deepEqual(installed(), whole)
  assert.equal(marker(), "f")
  assertNoTap()
  console.log("a failed update to a release with the tap left none of it on", version)

  /** The tap of one release alone does not start. */
  const dropIn = "/etc/systemd/system/throne-tap.service.d"
  const breakTap = (of: string) => {
    mkdirSync(dropIn, { recursive: true })
    writeFileSync(
      `${dropIn}/broken.conf`,
      `[Service]
ExecStart=
ExecStart=/bin/sh -c 'case "$$(/usr/local/bin/throne update-info)" in ${of}*) exit 1;; esac; exec /usr/local/bin/throne tap'
`,
    )
    run("systemctl", "daemon-reload")
  }
  const mend = () => {
    rmSync(dropIn, { recursive: true })
    run("systemctl", "daemon-reload")
    run("systemctl", "restart", "throne-tap")
  }
  const setupTap = async () => (await (await fetch(`${base}/api/setup?fresh=1`)).json()).tap

  breakTap(good)
  await manual(good)
  done = await finished()
  // The updater that ran is the old release's, which does not look at the tap.
  assert(!done.failed && done.current === good, done.result ?? "")
  assert(hasTap())
  assert.equal(await tapAnswers(), false)
  assert.equal(await setupTap(), "down", "Throne does not say its tap is down")
  console.log("the old updater reports success with a dead tap, and Throne says the tap is down")
  // The command it gives is one this machine has.
  mend()
  await wait("the tap", async () => (await tapAnswers()) && (await setupTap()) === "up", 60)
  console.log("sudo systemctl restart throne-tap brought it up")

  const updated = installed()
  breakTap(later)
  await manual(later)
  done = await finished()
  assert(done.failed && done.result?.includes(`Restored ${good}`), done.result ?? "")
  assert.equal(done.current, good)
  assert.deepEqual(installed(), updated)
  await wait("the tap", tapAnswers, 60)
  mend()
  console.log("a release whose tap does not start was put back by the updater that looks at it")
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

// Listed as old, signed an hour ago: an old release whose files were replaced.
// Its program leaves a mark wherever it runs.
const [trap, mark] = ["13.99.7", "/root/young-release-ran"]
const updatesStored = () =>
  JSON.parse(sql("SELECT value FROM kv WHERE key = 'throne_release_updates'")) as {
    day?: string
    pending?: unknown
    busy: boolean
    enabled: boolean
    failedVersions?: string[]
    automaticVersion?: string
  }
/** As the next day finds it: nothing tried yet today. */
const nextDay = () =>
  sql("UPDATE kv SET value = (value::jsonb - 'day')::text WHERE key = 'throne_release_updates'")
const automatically = () =>
  state({
    action: "save",
    enabled: true,
    time: new Date(Date.now() - 60_000).toISOString().slice(11, 16),
    zone: "UTC",
    days: [0, 1, 2, 3, 4, 5, 6],
  })
signedAt[trap] = hourAgo
listed = [trap]
await state({ action: "check" })
await automatically()
await wait(
  "the refusal of a release signed too recently",
  async () => !!(await state())?.result?.includes("signed too recently"),
  200,
)
now = await finished()
assert.equal(now.current, first.current)
assert(!existsSync(mark), "a release signed an hour ago ran as root")
assert.deepEqual(installed(), start)
assert(!existsSync(journal))
console.log("listed as old but signed an hour ago: not installed, and nothing of it ran")
const stored = updatesStored()
assert.equal(stored.automaticVersion, trap)
assert(stored.enabled && !stored.busy && !stored.pending)
assert(!stored.failedVersions?.includes(trap), "it is held against for good")
assert.equal(stored.day, new Date().toISOString().slice(0, 10))
console.log("it is not held against: only today's turn is used, the next day's may try again")
// The mark does show a run: by hand the same release is started, and refused.
await manual(trap)
now = await finished()
assert(existsSync(mark), "the trap leaves no mark, so it proved nothing")
assert(now.failed && now.result?.includes("can't update"), now.result ?? "")
assert.deepEqual(installed(), start)
console.log("pressed by hand the same release did run, so the mark would have shown it")

await wait("the agents machine", home)
asThrone("run", "--bg", "--no-parent", "--on", "home", "--cwd", "/home/agents", "--", "/bin/cat")
await wait("its terminal", () => catPids() !== "")
const terminal = catPids()
const coreVersion = () => run("/usr/local/bin/herdr-core", "--version")
assert(coreVersion().includes("0.1.21"), coreVersion())
// As throne makes its own: the copy of the database is throne's to take.
sql(
  "SET ROLE throne; CREATE TABLE kept_by_the_update (word text); INSERT INTO kept_by_the_update VALUES ('here')",
)
// A job that begins while the release downloads: the switch waits for it.
const busy = `busy-${Date.now()}`
const api = async (path: string, body?: object) => {
  const response = await fetch(`${base}/api/${path}`, {
    ...(body && {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
    signal: AbortSignal.timeout(120_000),
  })
  const answer = await response.json()
  assert(response.ok, `${path} ${answer.error}`)
  return answer
}
const made = await api("jobs", {
  name: busy,
  code: `import {Effect} from 'effect'
import {Script} from 'throne'
export default Script.make('${busy}',{run:()=>Effect.sleep('90 seconds').pipe(Effect.as(1))})`,
})
assert(made.job.build.ok, made.job.build.error)
let run_: string | undefined
during = async () => {
  run_ = (await api(`jobs/${busy}/runs`, {})).run.id
  await wait("the job to run", async () => (await api(`runs/${run_}`)).run.status === "running", 60)
}
listedAt[later] = signedAt[later] = hourAgo
listed = ["14.0.0", later, good]
// The check first: with today's turn given back, the release looked up last would be tried.
await state({ action: "check" })
nextDay()
await automatically()
await wait(
  "the switch to wait for the job",
  async () => !!(await state())?.result?.includes("Waiting for agents and jobs"),
  200,
)
assert.equal((await state())!.current, first.current)
assert.equal((await api(`runs/${run_}`)).run.status, "running", "the job was cut off")
console.log("a job that began during the download held the switch back")
await wait("the automatic update", async () => (await state())?.current === good, 420)
assert.equal((await api(`runs/${run_}`)).run.status, "succeeded")
now = await finished()
assert(!now.failed, now.result ?? "")
assert.equal(now.latest, "14.0.0", "a major waits for the owner")
assert.equal(sql("SELECT word FROM kept_by_the_update"), "here")
assert.notDeepEqual(installed(), start)
assert.equal(catPids(), terminal, "the agents' terminal ended")
assert(!now.result?.includes("not connected"), now.result ?? "")
console.log("the schedule updated", first.current, "to", good, "and left the major")
console.log("the one listed an hour ago was passed over for the one listed four days ago")
assert(coreVersion().includes("0.1.22"), coreVersion())
console.log("herdr-core went from 0.1.21 to 0.1.22 and the agents' program went on")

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
// And a program of theirs stops every restart of their core it sees.
const stopper = Bun.spawn(
  [
    "runuser",
    "-u",
    "agents",
    "--",
    "bun",
    "-e",
    `import { readdirSync, readFileSync } from "node:fs"
const seen = new Set()
for (;;) {
  for (const pid of readdirSync("/proc")) {
    if (!/^[0-9]+$/.test(pid) || seen.has(pid)) continue
    try {
      if (!readFileSync("/proc/" + pid + "/cmdline", "utf8").includes("herdr-core\\0server\\0restart")) continue
      process.kill(Number(pid), "SIGSTOP")
      seen.add(pid)
      console.log(pid)
    } catch {}
  }
  await Bun.sleep(1)
}`,
  ],
  { cwd: "/", stdout: "pipe", stderr: "inherit" },
)
await manual(later)
const active = () =>
  Bun.spawnSync(["systemctl", "is-active", "throne-update"]).stdout.toString().trim()
await wait("the journal to go while the updater still looks for agents", () =>
  Promise.resolve(
    run("/usr/local/bin/throne", "update-info").startsWith(later) &&
      !existsSync(journal) &&
      active() === "activating",
  ),
)
console.log("the journal was gone while the updater still waited for agents' machine")
now = await finished()
assert(!now.failed, now.result ?? "")
assert.equal(now.current, later)
assert(now.result?.includes("agents machine is not connected"), now.result ?? "")
const caught = stopper.stdout.getReader()
const pids = new TextDecoder()
  .decode((await caught.read()).value)
  .trim()
  .split("\n")
await wait(
  "systemd to end the stopped restart",
  () => pids.every((pid) => !existsSync(`/proc/${pid}`)),
  60,
)
stopper.kill()
console.log("their stopped core restart held nothing and was ended")
run("rm", `${theirs}/herdr-core`)
await wait("the agents machine again", home)
console.log("a broken core of the agents' own left the release in place, with a warning")
console.log("a press on Update installed the release listed and signed an hour ago")

// The stand-in would keep this running.
process.exit(0)
