// The updater of a machine with two accounts, as root. throne's account may ask
// for one thing, "update to published version X"; everything else here comes
// from the signed release and from this program. What it replaces is kept until
// the new release answers, and is put back whole when it does not, also after a
// reboot in the middle.
import {
  chmodSync,
  chownSync,
  closeSync,
  copyFileSync,
  cpSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { dirname, join } from "node:path"
import {
  agentLayout,
  agentPorts,
  agentSockets,
  bin,
  type LayoutFile,
  updateFolder,
  updateState,
} from "./agent-layout.ts"
import { releaseBuild, stable, upgrades } from "./throne-updates.ts"
import { downloadUpdate } from "./update-download.ts"
import { throneVersion } from "./version.ts"

const unit = "throne-update.service"
const request = join(updateFolder, "request")
const journalFile = join(updateFolder, "journal.json")
const work = join(updateFolder, "work")
const backup = join(work, "backup")
const services = ["throne.service", "throne-llm.service"]
const env = { PATH: "/usr/sbin:/usr/bin:/sbin:/bin" }

const tried = (argv: string[], options: { stdin?: number; stdout?: number } = {}) => {
  const ran = Bun.spawnSync(argv, {
    cwd: "/",
    env,
    stdin: options.stdin ?? "ignore",
    stdout: options.stdout ?? "pipe",
    stderr: "pipe",
    // A database's copy and its restore take as long as it is large.
    timeout: 600_000,
  })
  return {
    ok: ran.exitCode === 0,
    out: options.stdout === undefined ? ran.stdout!.toString().trim() : "",
    err: ran.stderr.toString().trim(),
  }
}
const run = (argv: string[], options?: { stdin?: number; stdout?: number }) => {
  const ran = tried(argv, options)
  if (!ran.ok) throw new Error(`${argv.join(" ")}: ${ran.err}`)
  return ran.out
}
const systemctl = (...args: string[]) => run(["systemctl", ...args])
const account = (name: string) => run(["id", "-u", name])

/** A whole file under its name, or the old one: never half of either. */
function put(path: string, content: string | Uint8Array, mode: number) {
  const next = join(dirname(path), ".throne-next")
  rmSync(next, { force: true })
  writeFileSync(next, content, { mode, flag: "wx" })
  chmodSync(next, mode)
  const fd = openSync(next, "r")
  fsyncSync(fd)
  closeSync(fd)
  renameSync(next, path)
}

/** The paths a release may own. A layout that names another is refused. */
const owned =
  /^(\/etc\/systemd\/system\/throne[a-z-]*\.(service|socket)|\/etc\/throne\.nft|\/etc\/sudoers\.d\/throne-[a-z-]+|\/usr\/local\/bin\/throne-as-agents|\/usr\/local\/sbin\/throne-[a-z-]+)$/

export interface Layout {
  version: string
  build: string
  files: LayoutFile[]
}
export function checkedLayout(text: string, version: string): Layout {
  const layout = JSON.parse(text) as Layout
  if (
    layout.version !== version ||
    typeof layout.build !== "string" ||
    !Array.isArray(layout.files) ||
    !layout.files.every(
      (file) =>
        typeof file.path === "string" &&
        owned.test(file.path) &&
        typeof file.content === "string" &&
        [0o644, 0o755, 0o440].includes(file.mode),
    )
  )
    throw new Error("the release does not describe this kind of machine")
  return layout
}

/** `throne agent-update-request X`, the whole of what throne's account may run as root. */
export function requestAgentUpdate(args: string[]) {
  const [version, ...more] = args
  if (process.getuid?.() !== 0 || more.length || !stable(version))
    throw new Error("Give one published version.")
  if (!upgrades(version, throneVersion, false))
    throw new Error("Only a newer version can be installed.")
  if (existsSync(journalFile) || /^activ|^reload/.test(tried(["systemctl", "is-active", unit]).out))
    throw new Error("An update is already running.")
  put(request, version, 0o600)
  systemctl("start", "--no-block", unit)
}

interface Outcome {
  ok: boolean
  message: string
  /** This release did not start: not to be tried again by itself. */
  bad?: boolean
  /** Not now: the next turn of the schedule may try again. */
  later?: boolean
}
function report(version: string, outcome: Outcome) {
  put(
    join(updateState, "result.json"),
    JSON.stringify({ version, at: Date.now(), ...outcome }),
    0o644,
  )
  console.log(`throne update to ${version}: ${outcome.message}`)
}

interface Journal {
  from: string
  to: string
  /** The database was dumped, and a rollback restores it. */
  database: boolean
  files: { path: string; mode: number; existed: boolean }[]
}
const writeJournal = (journal: Journal) => {
  put(journalFile, JSON.stringify(journal), 0o600)
  run(["sync"])
}

/** Everything root owns, kept aside before any of it changes. */
function keep(from: string, to: string, paths: string[]): Journal {
  rmSync(backup, { recursive: true, force: true })
  mkdirSync(backup, { recursive: true, mode: 0o700 })
  const files = paths.map((path, i) => {
    const existed = existsSync(path)
    if (existed) copyFileSync(path, join(backup, String(i)))
    return { path, existed, mode: owned.test(path) ? modeOf(path, existed) : 0o644 }
  })
  cpSync(`${bin}/mod`, join(backup, "mod"), { recursive: true, verbatimSymlinks: true })
  rmSync(join(work, "updater"), { force: true })
  copyFileSync(`${bin}/throne`, join(work, "updater"))
  chmodSync(join(work, "updater"), 0o700)
  return { from, to, database: false, files }
}
const modeOf = (path: string, existed: boolean) =>
  existed ? Number.parseInt(run(["stat", "-c", "%a", path]), 8) : 0o644

/** `agents` can't take a port while its socket is made again: nothing of theirs runs meanwhile. */
function pause(uid: string): () => void {
  const stopped = new Set<number>()
  for (;;) {
    let found = 0
    for (const name of readdirSync("/proc")) {
      const pid = Number(name)
      if (!Number.isInteger(pid) || stopped.has(pid)) continue
      try {
        const status = readFileSync(`/proc/${pid}/status`, "utf8")
        if (status.match(/^Uid:\s+(\d+)/m)?.[1] !== uid) continue
        process.kill(pid, "SIGSTOP")
      } catch {
        continue
      }
      stopped.add(pid)
      found++
    }
    if (!found) break
  }
  return () => {
    for (const pid of stopped) {
      try {
        process.kill(pid, "SIGCONT")
      } catch {
        /* Gone. */
      }
    }
  }
}

/** Puts a set of root's files in place of another and brings the units to match. */
function apply(before: Map<string, string>, after: LayoutFile[]) {
  const changed = new Set(
    after.filter((file) => before.get(file.path) !== file.content).map((file) => file.path),
  )
  const name = (path: string) => path.slice(path.lastIndexOf("/") + 1)
  const gone = [...before.keys()].filter((path) => !after.some((file) => file.path === path))
  for (const path of gone)
    if (path.startsWith("/etc/systemd/")) tried(["systemctl", "disable", "--now", name(path)])
  for (const file of after) put(file.path, file.content, file.mode)
  for (const path of gone) rmSync(path, { force: true })
  systemctl("daemon-reload")
  run(["nft", "-f", "/etc/throne.nft"])
  const units = [...changed].filter((path) => path.startsWith("/etc/systemd/")).map(name)
  const sockets = units.filter((one) => one.endsWith(".socket"))
  if (sockets.length) {
    const resume = pause(account("agents"))
    try {
      systemctl("enable", ...sockets)
      systemctl("restart", ...sockets)
    } finally {
      resume()
    }
  }
  const proxies = units.filter((one) => one.endsWith("-proxy.service"))
  if (proxies.length) systemctl("try-restart", ...proxies)
  if (units.includes("throne-core.service") || changed.has(`${bin}/throne-as-agents`))
    systemctl("restart", "throne-core.service")
  systemctl(
    "enable",
    ...after
      .filter((file) => file.content.includes("[Install]") && file.path.endsWith(".service"))
      .map((file) => name(file.path)),
  )
}

const answers = async (port: number, path: string): Promise<Response | undefined> => {
  try {
    const response = await fetch(`http://127.0.0.1:${port}${path}`, {
      signal: AbortSignal.timeout(3000),
      redirect: "error",
    })
    return response.ok ? response : undefined
  } catch {
    return undefined
  }
}

/** throne of that version, its gateway, its link to `agents` and every socket. */
async function healthy(version: string) {
  const until = Date.now() + 90_000
  let good = 0
  while (Date.now() < until) {
    try {
      const state = (await (await answers(agentPorts.local, "/api/throne-updates"))?.json()) as
        | { current: string }
        | undefined
      const fleet = (await (await answers(agentPorts.local, "/api/machines"))?.json()) as
        | { machines: { name: string; state: string }[] }
        | undefined
      const gateway = await (await answers(agentPorts.models, "/healthz"))?.text()
      const fine =
        state?.current === version &&
        !!(await answers(agentPorts.local, "/healthz")) &&
        !!fleet?.machines.some((one) => one.name === "home" && one.state === "connected") &&
        !!gateway?.startsWith("throne-llm ") &&
        tried(["systemctl", "is-active", "--quiet", ...services]).ok &&
        agentSockets.every((one) => tried(["systemctl", "is-active", "--quiet", one]).ok)
      // Twice in a row: one answer from a program about to fall over is not health.
      good = fine ? good + 1 : 0
      if (good === 3) return true
    } catch {
      good = 0
    }
    await Bun.sleep(1000)
  }
  return false
}

const dump = () => join(work, "database")
function dumpDatabase() {
  const fd = openSync(dump(), "w", 0o600)
  try {
    run(["runuser", "-u", "postgres", "--", "pg_dump", "-Fc", "throne"], { stdout: fd })
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
}
function restoreDatabase() {
  const postgres = (...args: string[]) => ["runuser", "-u", "postgres", "--", ...args]
  run(postgres("dropdb", "--if-exists", "--force", "throne"))
  run(postgres("createdb", "-O", "throne", "throne"))
  const fd = openSync(dump(), "r")
  try {
    run(postgres("pg_restore", "--exit-on-error", "-d", "throne"), { stdin: fd })
  } finally {
    closeSync(fd)
  }
}

function replaceMod(from: string) {
  const next = `${bin}/.throne-mod`
  rmSync(next, { recursive: true, force: true })
  cpSync(from, next, { recursive: true, verbatimSymlinks: true })
  run(["chown", "-R", "root:root", next])
  run(["chmod", "-R", "u+rwX,go+rX,go-w", next])
  rmSync(`${bin}/mod`, { recursive: true, force: true })
  renameSync(next, `${bin}/mod`)
}
function replaceProgram(from: string) {
  put(`${bin}/throne`, readFileSync(from), 0o755)
  chownSync(`${bin}/throne`, 0, 0)
}

function forget() {
  rmSync(journalFile, { force: true })
  run(["sync"])
  rmSync(work, { recursive: true, force: true })
}

/** Back to what the journal kept. Safe to run again from the start at any point. */
async function restore(journal: Journal, why: string, bad: boolean) {
  tried(["systemctl", "stop", ...services])
  const before = new Map<string, string>()
  const after: LayoutFile[] = []
  journal.files.forEach((file, i) => {
    if (existsSync(file.path)) before.set(file.path, readFileSync(file.path, "utf8"))
    if (file.existed)
      after.push({
        path: file.path,
        mode: file.mode,
        content: readFileSync(join(backup, String(i)), "utf8"),
      })
  })
  replaceProgram(join(work, "updater"))
  replaceMod(join(backup, "mod"))
  apply(before, after)
  if (journal.database) restoreDatabase()
  run(["sync"])
  systemctl("restart", ...services)
  const back = await healthy(journal.from)
  report(journal.to, {
    ok: false,
    bad,
    message: back
      ? `${why} Restored ${journal.from}.`
      : `${why} ${journal.from} is back but does not answer. Check the service log.`,
  })
  // What was kept stays while the old release is not seen to work.
  if (back) forget()
  else rmSync(journalFile, { force: true })
}

async function install(version: string) {
  if (!stable(version) || !upgrades(version, throneVersion, false))
    return report(version, { ok: false, message: "Only a newer version can be installed." })
  rmSync(work, { recursive: true, force: true })
  mkdirSync(work, { recursive: true, mode: 0o700 })
  const release = join(work, "release")
  mkdirSync(release)
  let layout: Layout
  try {
    // Never without its proof: the signature is what lets root run it.
    await downloadUpdate(version, release, false, true, false)
    const uid = account("throne")
    const agents = account("agents")
    layout = checkedLayout(run([join(release, "throne"), "agent-layout", uid, agents]), version)
    for (const [i, file] of layout.files.entries()) {
      if (!file.path.startsWith("/etc/sudoers.d/") && file.path !== "/etc/throne.nft") continue
      const check = join(work, `check-${i}`)
      put(check, file.content, 0o440)
      run(file.path === "/etc/throne.nft" ? ["nft", "-c", "-f", check] : ["visudo", "-cf", check])
    }
  } catch (error) {
    rmSync(work, { recursive: true, force: true })
    const why = error instanceof Error ? error.message : "Could not fetch the release."
    console.error(why)
    return report(version, {
      ok: false,
      message: why.includes("agent-layout")
        ? "This release can't update a machine with two accounts. Nothing was changed."
        : `${why.slice(0, 200)} Nothing was changed.`,
    })
  }
  const ready = (await (
    await answers(agentPorts.local, "/api/throne-updates?switch=1")
  )
    ?.json()
    .catch(() => undefined)) as { ready?: boolean } | undefined
  if (!ready?.ready) {
    rmSync(work, { recursive: true, force: true })
    return report(version, {
      ok: false,
      later: true,
      message: "Waiting for agents and jobs to finish.",
    })
  }
  const current = new Map<string, string>()
  const old = agentLayout(account("throne"), account("agents"))
  const paths = [...new Set([...old, ...layout.files].map((file) => file.path))]
  for (const path of paths) if (existsSync(path)) current.set(path, readFileSync(path, "utf8"))
  const journal = keep(throneVersion, version, paths)
  writeJournal(journal)
  try {
    systemctl("stop", ...services)
    // A release that may change the database's tables keeps a copy of it, so
    // that the old one can be put back with it.
    if (layout.build.split(".")[1] !== releaseBuild().split(".")[1]) {
      dumpDatabase()
      journal.database = true
      writeJournal(journal)
    }
    replaceProgram(join(release, "throne"))
    replaceMod(join(release, "mod"))
    apply(current, layout.files)
    run(["sync"])
    systemctl("start", ...services)
    if (!(await healthy(version))) return restore(journal, `Throne ${version} did not start.`, true)
  } catch (error) {
    console.error(error instanceof Error ? error.message : error)
    return restore(journal, `Throne ${version} could not be installed.`, true)
  }
  report(version, { ok: true, message: `Updated to Throne ${version}.` })
  forget()
}

export async function runAgentUpdate() {
  if (process.getuid?.() !== 0) throw new Error("The updater runs as root.")
  if (existsSync(journalFile)) {
    rmSync(request, { force: true })
    const journal = JSON.parse(readFileSync(journalFile, "utf8")) as Journal
    return restore(journal, "The update was interrupted.", false)
  }
  if (!existsSync(request)) return
  const version = readFileSync(request, "utf8").trim()
  rmSync(request, { force: true })
  await install(version)
}
