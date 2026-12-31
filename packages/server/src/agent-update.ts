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
  linkSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statfsSync,
  statSync,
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
  updateGo,
  updateState,
} from "./agent-layout.ts"
import { releaseBuild, stable, upgrades } from "./throne-updates.ts"
import { downloadUpdate, NoCore } from "./update-download.ts"
import { throneVersion } from "./version.ts"

const unit = "throne-update.service"
const request = join(updateFolder, "request")
const journalFile = join(updateFolder, "journal.json")
const work = join(updateFolder, "work")
const backup = join(work, "backup")
const services = ["throne.service", "throne-llm.service", "throne-tap.service"]
const core = `${bin}/herdr-core`
const env = { PATH: "/usr/sbin:/usr/bin:/sbin:/bin" }

const tried = (
  argv: string[],
  options: { stdin?: number; stdout?: number; timeout?: number } = {},
) => {
  const ran = Bun.spawnSync(argv, {
    cwd: "/",
    env,
    stdin: options.stdin ?? "ignore",
    stdout: options.stdout ?? "pipe",
    stderr: "pipe",
    // A database's copy and its restore take as long as it is large.
    timeout: options.timeout ?? 600_000,
    // One that was stopped (SIGSTOP) would never see a gentler end.
    killSignal: "SIGKILL",
  })
  return {
    ok: ran.exitCode === 0,
    code: ran.exitCode,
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
export const owned =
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
  // A journal left behind is no bar: this start puts it back first.
  if (/^activ|^reload/.test(tried(["systemctl", "is-active", unit]).out))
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
  console.log(`throne update to ${version}: ${outcome.message}`)
  try {
    put(
      join(updateState, "result.json"),
      JSON.stringify({ version, at: Date.now(), ...outcome }),
      0o644,
    )
  } catch (error) {
    // A full disk. The journal still says what is left to do.
    console.error(error instanceof Error ? error.message : error)
  }
}

interface Journal {
  from: string
  to: string
  /** The database was dumped, and a rollback restores it. */
  database: boolean
  /** Why it is being put back, for a later try to say the same. */
  why?: string
  bad?: boolean
  files: { path: string; mode: number; existed: boolean }[]
}
// The journal is what a boot trusts: what it names is on the disk before it is.
const writeJournal = (journal: Journal) => {
  run(["sync"])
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
  copyFileSync(core, join(backup, "herdr-core"))
  rmSync(join(work, "updater"), { force: true })
  copyFileSync(`${bin}/throne`, join(work, "updater"))
  chmodSync(join(work, "updater"), 0o700)
  return { from, to, database: false, files }
}
const modeOf = (path: string, existed: boolean) =>
  existed ? Number.parseInt(run(["stat", "-c", "%a", path]), 8) : 0o644

/** `agents` can't take a port while its socket is made again: nothing of theirs runs meanwhile. */
function pause(uid: string): () => void {
  // Their slice holds what they started themselves, under whatever user id.
  const slice = `user-${uid}.slice`
  tried(["systemctl", "freeze", slice])
  const stopped = new Set<number>()
  // Bounded: a program of theirs can wake the others and have them fork.
  for (let round = 0; round < 50; round++) {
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
    tried(["systemctl", "thaw", slice])
    for (const pid of stopped) {
      try {
        process.kill(pid, "SIGCONT")
      } catch {
        /* Gone. */
      }
    }
  }
}

/** `start`, and should it fail, once more after `clear`. */
export function orAfter(start: () => void, clear: () => void) {
  try {
    start()
  } catch (error) {
    console.error(error instanceof Error ? error.message : error)
    clear()
    start()
  }
}

/** Every process of an account at once, by the kernel: a fork can't slip between. */
function endAll(name: string) {
  const [uid, gid] = [account(name), run(["id", "-g", name])]
  const kill = ["setpriv", `--reuid=${uid}`, `--regid=${gid}`, "--clear-groups"]
  // It runs as theirs, so one of theirs may stop it first: then it is ended and tried again.
  for (let i = 0; i < 5; i++) {
    tried([...kill, "sh", "-c", "kill -KILL -1"], { timeout: 3000 })
    if (!tried(["pgrep", "-U", uid]).ok) return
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
  // Only what differs: putting a release back should need no more room than that.
  for (const file of after) if (changed.has(file.path)) put(file.path, file.content, file.mode)
  for (const path of gone) rmSync(path, { force: true })
  systemctl("daemon-reload")
  run(["nft", "-f", "/etc/throne.nft"])
  const units = [...changed].filter((path) => path.startsWith("/etc/systemd/")).map(name)
  // Also one that isn't listening: an update cut off here finds its files already in place.
  const sockets = after
    .filter((file) => file.path.startsWith("/etc/systemd/") && file.path.endsWith(".socket"))
    .map((file) => name(file.path))
    .filter((one) => units.includes(one) || !tried(["systemctl", "is-active", "-q", one]).ok)
  if (sockets.length) {
    const resume = pause(account("agents"))
    try {
      // systemd won't start a socket whose service runs, and a connection that
      // waits would start it again: each pair stops together.
      const pairs = sockets.flatMap((one) => [one, one.replace(".socket", ".service")])
      orAfter(
        () => {
          systemctl("stop", ...pairs)
          systemctl("enable", ...sockets)
          systemctl("start", ...sockets)
        },
        // One of theirs outran the pause and has the port: all of theirs end.
        () => endAll("agents"),
      )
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

const homeConnected = async (): Promise<boolean> => {
  try {
    const fleet = (await (await answers(agentPorts.local, "/api/machines"))?.json()) as
      | { machines: { name: string; state: string }[] }
      | undefined
    return !!fleet?.machines.some((one) => one.name === "home" && one.state === "connected")
  } catch {
    return false
  }
}

/** What to add when the `agents` machine was there before and is not now. It is
 * theirs to break, so it never decides whether a release stays. */
async function homeWarning(was: boolean) {
  if (!was) return ""
  for (const until = Date.now() + 60_000; Date.now() < until; await Bun.sleep(1000))
    if (await homeConnected()) return ""
  return " The agents machine is not connected: check it."
}

/** throne of that version, its gateway, its tap, its own core and every socket. */
async function healthy(version: string) {
  const until = Date.now() + 90_000
  let good = 0
  while (Date.now() < until) {
    try {
      const state = (await (await answers(agentPorts.local, "/api/throne-updates"))?.json()) as
        | { current: string }
        | undefined
      const gateway = await (await answers(agentPorts.models, "/healthz"))?.text()
      const tap = await (await answers(agentPorts.tap, "/healthz"))?.text()
      const fine =
        state?.current === version &&
        !!(await answers(agentPorts.local, "/healthz")) &&
        !!(await answers(agentPorts.local, "/api/machines")) &&
        !!gateway?.startsWith("throne-llm ") &&
        !!tap?.startsWith("throne-tap ") &&
        tried(["systemctl", "is-active", "--quiet", "throne-core.service", ...services]).ok &&
        agentSockets.every((one) => tried(["systemctl", "is-active", "--quiet", one]).ok)
      // Three in a row: one answer from a program about to fall over is not health.
      good = fine ? good + 1 : 0
      if (good === 3) return true
    } catch {
      good = 0
    }
    await Bun.sleep(1000)
  }
  return false
}

/** throne's core onto the program now installed. Terminals are kept by
 * processes of their own, which go on. */
const restartThroneCore = () => systemctl("restart", "throne-core.service")

/** The core of `agents`, which is theirs to stop or break: nothing waits for it.
 * It runs in a unit of its own, which systemd ends with SIGKILL after 30 s. */
function restartAgentsCore() {
  tried([
    "systemd-run",
    "--collect",
    "--no-block",
    "--uid=agents",
    "--property=KillMode=process",
    "--property=KillSignal=SIGKILL",
    "--property=RuntimeMaxSec=30",
    `${bin}/throne-as-agents`,
    `exec ${core} server restart`,
  ])
}

const dump = () => join(work, "database")
const postgres = (...args: string[]) => ["runuser", "-u", "postgres", "--", ...args]
const sql = (query: string) =>
  run(postgres("psql", "-XAtq", "-1", "-v", "ON_ERROR_STOP=1", "-c", query))
/** throne's own address in Postgres, or the second database's beside it. */
function address(database?: string) {
  const url = new URL(process.env.THRONE_DATABASE_URL ?? "")
  if (database) url.pathname = `/${database}`
  return url.toString()
}
const asThrone = (...args: string[]) => ["runuser", "-u", "throne", "--", ...args]

/** Whether the disks hold the copy and, should it go back, a second database. */
function room() {
  const size = Number(sql("SELECT pg_database_size('throne')")) + 256 * 1024 ** 2
  const folders = [updateFolder, sql("SHOW data_directory")]
  const need = new Map<number, number>()
  for (const folder of folders) {
    const device = statSync(folder).dev
    need.set(device, (need.get(device) ?? 0) + size)
  }
  return folders.every((folder) => {
    const disk = statfsSync(folder)
    return disk.bavail * disk.bsize > need.get(statSync(folder).dev)!
  })
}
// As throne, never the superuser: what is in the database is throne's to write,
// and a restore runs what it says.
function dumpDatabase() {
  const fd = openSync(dump(), "w", 0o600)
  try {
    run(asThrone("pg_dump", "-Fc", "-d", address()), { stdout: fd })
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
}
/** Ubuntu's unit does not restart Postgres by itself, as after a full disk. */
function startPostgres() {
  const up = () => tried(postgres("psql", "-XAtq", "-c", "SELECT 1")).ok
  // After a power loss it reads its log first and turns connections away (1): a restart would make
  // it begin again.
  for (let i = 0; i < 600; i++, Bun.sleepSync(1000)) {
    if (up()) return
    if (tried(postgres("pg_isready", "-q")).code !== 1) break
  }
  systemctl("restart", "postgresql.service")
  for (let i = 0; i < 60; i++, Bun.sleepSync(1000)) if (up()) return
  throw new Error("Postgres does not answer.")
}

/** Into a second database, which takes the live one's name only when it is whole. */
function restoreDatabase() {
  run(postgres("dropdb", "--if-exists", "--force", "throne_restore"))
  run(postgres("createdb", "-O", "throne", "throne_restore"))
  const fd = openSync(dump(), "r")
  try {
    run(asThrone("pg_restore", "--exit-on-error", "--no-owner", "-d", address("throne_restore")), {
      stdin: fd,
    })
  } finally {
    closeSync(fd)
  }
  run(postgres("dropdb", "--if-exists", "--force", "throne_old"))
  sql(
    "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = 'throne'; ALTER DATABASE throne RENAME TO throne_old; ALTER DATABASE throne_restore RENAME TO throne",
  )
  run(postgres("dropdb", "--force", "throne_old"))
}

function replaceMod(from: string, link = false) {
  const next = `${bin}/.throne-mod`
  rmSync(next, { recursive: true, force: true })
  if (link) run(["cp", "-al", from, next])
  else cpSync(from, next, { recursive: true, verbatimSymlinks: true })
  run(["chown", "-R", "root:root", next])
  run(["chmod", "-R", "u+rwX,go+rX,go-w", next])
  rmSync(`${bin}/mod`, { recursive: true, force: true })
  renameSync(next, `${bin}/mod`)
}
function replaceProgram(from: string) {
  put(`${bin}/throne`, readFileSync(from), 0o755)
  chownSync(`${bin}/throne`, 0, 0)
}
/** A kept program back in place by a link and a rename, which need no room. */
function putBack(from: string, to: string) {
  chmodSync(from, 0o755)
  const next = join(dirname(to), ".throne-next")
  rmSync(next, { force: true })
  linkSync(from, next)
  renameSync(next, to)
}

function forget() {
  rmSync(journalFile, { force: true })
  run(["sync"])
  rmSync(work, { recursive: true, force: true })
}

/** throne stays stopped, over a reboot too, until `letRun`. */
const hold = () => rmSync(updateGo, { force: true })
const letRun = () => writeFileSync(updateGo, "")

/** Back to what the journal kept. Safe to run again from the start at any
 * point: the journal stays until every step has worked. */
async function restore(journal: Journal, why: string, bad: boolean, home = false) {
  journal.why ??= why
  journal.bad ??= bad
  const failed: string[] = []
  const step = (what: string, work: () => void) => {
    try {
      work()
      return true
    } catch (error) {
      console.error(error instanceof Error ? error.message : error)
      failed.push(what)
      return false
    }
  }
  // Only a note for a later try: a full disk must not make a failure of it.
  try {
    writeJournal(journal)
  } catch (error) {
    console.error(error instanceof Error ? error.message : error)
  }
  hold()
  tried(["systemctl", "stop", ...services])
  // Each by itself: a full disk must not keep the program from going back.
  step("the program", () => putBack(join(work, "updater"), `${bin}/throne`))
  step("herdr-core", () => putBack(join(backup, "herdr-core"), core))
  step("the mod", () => replaceMod(join(backup, "mod"), true))
  step("its units", () => {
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
    apply(before, after)
    restartThroneCore()
  })
  // The copy is renamed once the database is back, which needs no room, so that
  // a later try never puts it over what was written since. While it is not
  // back, throne stays stopped: it must not write to what the copy will replace.
  const waiting = () => journal.database && existsSync(dump())
  step("Postgres", startPostgres)
  if (waiting())
    step("the database", () => {
      restoreDatabase()
      renameSync(dump(), `${dump()}.back`)
    })
  tried(["sync"])
  if (waiting()) {
    report(journal.to, {
      ok: false,
      bad: journal.bad,
      message: `${journal.why} The database could not be put back, so Throne is stopped. Free disk space; it is tried again every minute.`,
    })
    throw new Error("The database is not back.")
  }
  letRun()
  step("its services", () => systemctl("restart", ...services))
  const back = await healthy(journal.from)
  // The journal goes before anything that waits for `agents`: a power cut then
  // must not undo this again.
  if (!failed.length) {
    if (back) forget()
    else rmSync(journalFile, { force: true })
  }
  restartAgentsCore()
  report(journal.to, {
    ok: false,
    bad: journal.bad,
    message:
      (back
        ? `${journal.why} Restored ${journal.from}.`
        : `${journal.why} ${journal.from} is back but does not answer. Check the service log.`) +
      (failed.length ? ` Not put back: ${failed.join(", ")}. It will be tried again.` : "") +
      (await homeWarning(home)),
  })
  if (failed.length) throw new Error(`Not put back: ${failed.join(", ")}`)
}

/** What a release that could not be fetched or read says. */
export function refusal(error: unknown) {
  if (error instanceof NoCore)
    return "This release isn't ready for machines with two accounts yet. Nothing was changed."
  const why = error instanceof Error ? error.message : "Could not fetch the release."
  return why.includes("agent-layout")
    ? "This release can't update a machine with two accounts. Nothing was changed."
    : `${why.slice(0, 200)} Nothing was changed.`
}

/** Whether throne says the switch may happen now, or that the release is too new to take by
 * itself. No answer is no. */
export async function switchReady(ask: () => Promise<Response | undefined>) {
  const answer = (await (await ask())?.json().catch(() => undefined)) as
    | { ready?: boolean; young?: boolean }
    | undefined
  return answer?.ready === true ? "ready" : answer?.young === true ? "young" : "later"
}

async function install(version: string) {
  if (!stable(version) || !upgrades(version, throneVersion, false))
    return report(version, { ok: false, message: "Only a newer version can be installed." })
  rmSync(work, { recursive: true, force: true })
  mkdirSync(work, { recursive: true, mode: 0o700 })
  const release = join(work, "release")
  mkdirSync(release)
  let layout: Layout
  let signed: number | undefined
  const may = () =>
    switchReady(() =>
      answers(agentPorts.local, `/api/throne-updates?switch=1&signed=${signed ?? ""}`),
    )
  const wait = (young: boolean) => {
    rmSync(work, { recursive: true, force: true })
    return report(
      version,
      young
        ? {
            ok: false,
            message:
              "This release was signed too recently to install by itself. Nothing was changed.",
          }
        : { ok: false, later: true, message: "Waiting for agents and jobs to finish." },
    )
  }
  try {
    // Never without its proof: the signature is what lets root run it.
    signed = await downloadUpdate(version, release, false, true, false)
    // Before anything of it runs: root is about to start its program.
    const early = await may()
    if (early !== "ready") return wait(early === "young")
    const uid = account("throne")
    const agents = account("agents")
    layout = checkedLayout(run([join(release, "throne"), "agent-layout", uid, agents]), version)
    mkdirSync(join(work, "core"))
    // Fetched with a proof of its own, which must be the same one.
    if ((await downloadUpdate(version, join(work, "core"), false, false, false, true)) !== signed)
      throw new Error("The release changed while it was fetched.")
    for (const [i, file] of layout.files.entries()) {
      if (!file.path.startsWith("/etc/sudoers.d/") && file.path !== "/etc/throne.nft") continue
      const check = join(work, `check-${i}`)
      put(check, file.content, 0o440)
      run(file.path === "/etc/throne.nft" ? ["nft", "-c", "-f", check] : ["visudo", "-cf", check])
    }
  } catch (error) {
    rmSync(work, { recursive: true, force: true })
    console.error(error instanceof Error ? error.message : error)
    return report(version, { ok: false, message: refusal(error) })
  }
  // Asked again now the release is here: work may have begun during the download.
  const ready = await may()
  if (ready !== "ready") return wait(ready === "young")
  // A release that may change the database's tables keeps a copy of it, so
  // that the old one can be put back with it.
  const schema = layout.build.split(".")[1] !== releaseBuild().split(".")[1]
  if (schema && !room()) {
    rmSync(work, { recursive: true, force: true })
    return report(version, {
      ok: false,
      message: "Not enough free disk space to keep a copy of the database. Nothing was changed.",
    })
  }
  const home = await homeConnected()
  const current = new Map<string, string>()
  const old = agentLayout(account("throne"), account("agents"))
  const paths = [...new Set([...old, ...layout.files].map((file) => file.path))]
  for (const path of paths) if (existsSync(path)) current.set(path, readFileSync(path, "utf8"))
  const journal = keep(throneVersion, version, paths)
  writeJournal(journal)
  // A release is held against only once it was in place: not for a copy that failed.
  let switched = false
  let cores = false
  try {
    hold()
    systemctl("stop", ...services)
    if (schema) {
      dumpDatabase()
      journal.database = true
      writeJournal(journal)
    }
    const next = readFileSync(join(work, "core", "herdr-core"))
    cores = !next.equals(readFileSync(core))
    switched = true
    replaceProgram(join(release, "throne"))
    replaceMod(join(release, "mod"))
    if (cores) put(core, next, 0o755)
    apply(current, layout.files)
    if (cores) restartThroneCore()
    run(["sync"])
    letRun()
    systemctl("start", ...services)
    if (!(await healthy(version)))
      return restore(journal, `Throne ${version} did not start.`, true, home)
  } catch (error) {
    console.error(error instanceof Error ? error.message : error)
    return restore(journal, `Throne ${version} could not be installed.`, switched, home)
  }
  // The journal goes first: nothing from here on may undo a release that works.
  forget()
  if (cores) restartAgentsCore()
  report(version, {
    ok: true,
    message: `Updated to Throne ${version}.${await homeWarning(home)}`,
  })
}

export async function runAgentUpdate() {
  if (process.getuid?.() !== 0) throw new Error("The updater runs as root.")
  if (existsSync(journalFile)) {
    const asked = existsSync(request) ? readFileSync(request, "utf8").trim() : ""
    rmSync(request, { force: true })
    const journal = JSON.parse(readFileSync(journalFile, "utf8")) as Journal
    await restore(journal, "The update was interrupted.", false)
    if (asked)
      report(asked, {
        ok: false,
        later: true,
        message: "An earlier update was put back first. Try again.",
      })
    return
  }
  if (!existsSync(request)) return
  const version = readFileSync(request, "utf8").trim()
  rmSync(request, { force: true })
  await install(version)
}
