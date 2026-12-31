import type { Db } from "@throne/chat-server/pg"
import { cloudUpdates, type UpdateState } from "@throne/protocol"
import { accessSync, constants, existsSync, lstatSync, readdirSync, readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { homedir } from "node:os"
import { defaultTime, dueDay, localZone, newer, timeRule, validZone } from "./claude-updates.ts"
import { throneVersion } from "./version.ts"
import type { RunSummary } from "./jobs/store.ts"
import { verificationProblem } from "./update-provenance.ts"
import { agentMachine } from "./agent-machine.ts"
import { updateState } from "./agent-layout.ts"
import { updateHost } from "./update-host.ts"
import { standIn } from "./update-stand-in.ts"

const repo = "execution-associates/throne"
const testApi = standIn()
  ? `${standIn()}/releases`
  : Bun.env.NODE_ENV === "test"
    ? process.env.THRONE_TEST_RELEASE_API
    : undefined
export const stable = (v: unknown): v is string =>
  typeof v === "string" && /^(?:0|[1-9]\d{0,8})(?:\.(?:0|[1-9]\d{0,8})){2}$/.test(v)
export const upgrades = (v: string, current: string, auto: boolean) =>
  stable(v) &&
  stable(current) &&
  newer(v, current) &&
  (!auto || v.split(".")[0] === current.split(".")[0])
export const selectedDay = (
  s: Pick<UpdateState, "enabled" | "time" | "zone" | "days">,
  now: number,
) => {
  const day = dueDay({ ...s, timezone: s.zone }, now)
  return day && s.days.includes(new Date(day).getUTCDay()) ? day : undefined
}
/** A machine with two accounts takes a release by itself only once it is this old: time to find
 * out that one is bad or not ours, and to take it back. A press on Update doesn't wait. */
const settleDays = 3
const settled = (at: number, now = Date.now()) => now - at >= settleDays * 86_400_000
export const installFolder = () => updateHost.folder
// The split install's root worker verifies and installs the release independently.
// Only the version crosses the privilege boundary, never the server's update record.
export const splitHost = {
  machine: agentMachine,
  async request(version: string) {
    const child = Bun.spawn(
      ["/usr/bin/sudo", "-n", "/usr/local/sbin/throne-update-request", version],
      { cwd: "/", stdin: "ignore", stdout: "ignore", stderr: "ignore", timeout: 10000 },
    )
    if ((await child.exited) !== 0) throw new Error("Could not start the updater.")
  },
  result(): unknown {
    const path = `${updateState}/result.json`
    try {
      const file = lstatSync(path)
      if (file.isFile() && file.uid === 0 && !(file.mode & 0o022))
        return JSON.parse(readFileSync(path, "utf8"))
    } catch {
      // The worker publishes its result after the server comes back up.
    }
    return null
  },
}
function installMode(): UpdateState["mode"] {
  if (process.env.THRONE_INSTALL_KIND === "source" || !releaseBuild()) return "source"
  if (splitHost.machine) return "service"
  if (process.env.THRONE_INSTALL_KIND === "unsupported") return "unsupported"
  if (process.env.THRONE_INSTALL_KIND === "service")
    return updateHost.hasUnit() ? "service" : "legacy"
  if (
    process.env.INVOCATION_ID &&
    process.platform === "linux" &&
    existsSync("/proc/self/cgroup") &&
    readFileSync("/proc/self/cgroup", "utf8").includes("/throne.service\n")
  )
    return "legacy"
  const dir = installFolder()
  if (dir !== join(homedir(), ".local/share/throne") && !existsSync(join(dir, ".throne-program")))
    return "readonly"
  try {
    // A custom program path can be a shared bin directory. Never exchange that directory.
    if (
      readdirSync(dir).some(
        (name) =>
          !["throne", "mod", "throne-ask", "throne-ask-wait", ".throne-program"].includes(name),
      )
    )
      return "readonly"
    accessSync(dirname(dir), constants.W_OK)
    accessSync(dir, constants.W_OK)
    return "program"
  } catch {
    return "readonly"
  }
}
// Only release builds carry the deployment history. A source build cannot opt itself in.
declare const THRONE_RELEASE_INFO: string
export const releaseBuild = (): string =>
  typeof THRONE_RELEASE_INFO === "string" ? THRONE_RELEASE_INFO : ""
export interface Attempt {
  version: string
  from: string
  automatic: boolean
  unverified: boolean
  started: number
  stage?: string
  safe?: boolean
  gatewayChanged?: boolean
  before?: { server: string; gateway: string }
  rollback?: { server: string; gateway: string }
}
interface RecordState extends UpdateState {
  pending?: Attempt
  failedVersions?: string[]
  automaticVersion?: string | undefined
  staged?: string
  backup?: string
  day?: string
  installer?: string
}
const key = "throne_release_updates"
export async function readUpdates(db: Db, worker = false): Promise<RecordState> {
  const row = await db.get<{ value: string }>("SELECT value FROM kv WHERE key = ?", key)
  const s: RecordState = {
    ...cloudUpdates(),
    checks: true,
    time: defaultTime,
    zone: localZone(),
    ...(row ? JSON.parse(row.value) : {}),
    current: throneVersion,
    waitDays: splitHost.machine ? settleDays : 0,
    mode: installMode(),
  }
  // The worker may already be the staged binary while its server still runs the old one.
  if (!worker && s.staged && !newer(s.staged, s.current)) {
    if (s.staged === s.current && !s.busy && !s.failed) s.result = `Updated to Throne ${s.current}.`
    delete s.staged
  }
  if (s.latest && (!upgrades(s.latest, s.current, false) || s.staged === s.latest)) s.latest = null
  if (splitHost.machine) s.unverified = null
  if (s.latest && s.latest === s.installer && s.mode === "service") s.mode = "legacy"
  return s
}
export async function writeUpdates(db: Db, s: RecordState) {
  await db.run(
    "INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
    key,
    JSON.stringify(s),
  )
}
interface Release {
  tag_name: string
  draft: boolean
  prerelease: boolean
  published_at?: string
  body?: string
  assets?: { name: string; updated_at?: string }[]
}
const usable = (r: Release) =>
  !r.draft && !r.prerelease && r.tag_name.startsWith("v") && stable(r.tag_name.slice(1))
// Its files too: one put in an old release later makes that release new again.
const old = (r: Release) =>
  [r.published_at, ...(r.assets ?? []).map((a) => a.updated_at)].every((at) =>
    settled(Date.parse(at ?? "")),
  )
/** The newest releases. For a machine that waits, as many pages as it takes to reach an old one. */
async function published(): Promise<Release[]> {
  const all: Release[] = []
  const size = splitHost.machine ? 100 : 30
  for (let page = 1; page <= 5; page++) {
    const response = await fetch(
      testApi ?? `https://api.github.com/repos/${repo}/releases?per_page=${size}&page=${page}`,
      {
        headers: { "user-agent": "Throne" },
        signal: AbortSignal.timeout(12000),
        redirect: "error",
      },
    )
    if (!response.ok) throw new Error()
    const some = (await response.json()) as Release[]
    all.push(...some)
    if (testApi || !splitHost.machine || some.length < size || all.some((r) => usable(r) && old(r)))
      break
  }
  return all.filter(usable)
}
async function check(s: RecordState) {
  if (!s.checks) return
  s.checkedAt = Date.now()
  try {
    const candidates = (await published()).sort((a, b) =>
      Bun.semver.order(b.tag_name.slice(1), a.tag_name.slice(1)),
    )
    const release = candidates[0]
    if (!release) throw new Error()
    const v = release.tag_name.slice(1)
    s.latest = upgrades(v, s.staged && newer(s.staged, s.current) ? s.staged : s.current, false)
      ? v
      : null
    const mode = installMode()
    // A machine with two accounts takes its host files from the release itself.
    const fits = (r: typeof release) =>
      !!splitHost.machine ||
      mode !== "service" ||
      r.assets?.some((a) => a.name === `throne-host-${releaseBuild().split(".")[0]}`)
    if (mode === "service" && !fits(release)) s.installer = v
    s.mode = mode === "service" && s.installer === v ? "legacy" : mode
    s.automaticVersion = candidates
      .find(
        (r) =>
          fits(r) &&
          (!splitHost.machine || old(r)) &&
          upgrades(r.tag_name.slice(1), s.current, true),
      )
      ?.tag_name.slice(1)
    s.url = `https://github.com/${repo}/releases/tag/v${v}`
    s.notes = (release.body ?? "")
      .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
      .replace(/[#*`]/g, "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 340)
    s.checkingError = null
  } catch {
    s.checkingError = "Could not reach GitHub. Try again later."
  }
}
let database: Db
/** Whether the root updater may switch now: it asks once the release is fetched and checked. */
export async function maySwitch(
  quiet: () => Promise<boolean>,
  signed?: number,
): Promise<{ ready: boolean; young?: boolean }> {
  const s = await readUpdates(database)
  if (!s.busy || !s.pending) return { ready: false }
  if (!s.pending.automatic) return { ready: true }
  // By its signature, whatever date it was listed with.
  if (splitHost.machine && !settled(signed ?? NaN)) return { ready: false, young: true }
  return { ready: !!s.day && s.day === selectedDay(s, Date.now()) && (await quiet()) }
}
export function configureUpdates(db: Db) {
  database = db
}
let changing = false
async function start(db: Db, s: RecordState, automatic: boolean, day?: string, unverified = false) {
  if (splitHost.machine && unverified)
    throw new Error("This installation requires verified updates.")
  const version = automatic ? s.automaticVersion : s.latest
  if (
    !version ||
    version === s.installer ||
    !upgrades(version, throneVersion, automatic) ||
    (s.staged !== undefined && !upgrades(version, s.staged, automatic)) ||
    !["service", "program"].includes(installMode())
  )
    throw new Error("This update needs the installer.")
  if (!automatic) s.failedVersions = s.failedVersions?.filter((item) => item !== version) ?? []
  s.pending = {
    version,
    automatic,
    from: s.staged ?? throneVersion,
    unverified: !automatic && unverified,
    started: Date.now(),
  }
  s.busy = true
  s.failed = false
  s.result = `Downloading Throne ${version}.`
  if (day) s.day = day
  await writeUpdates(db, s)
  try {
    if (splitHost.machine) await splitHost.request(version)
    else await updateHost.start(installMode() === "service")
  } catch {
    s.busy = false
    s.failed = true
    delete s.pending
    s.result = "Could not start the update. Run the installer."
    if (splitHost.machine) s.result = "Could not start the update. Try again later."
    else if (installMode() === "service") s.installer = version
    await writeUpdates(db, s)
  }
}
// Called under the same lock as starts so a delayed read cannot finish a retry.
async function reconcile(s: RecordState) {
  if (!splitHost.machine || !s.busy || !s.pending) return
  const { version, started } = s.pending
  const result = splitHost.result() as Partial<{
    version: string
    at: number
    ok: boolean
    message: string
    bad: boolean
    later: boolean
  }> | null
  if (
    result?.version !== version ||
    typeof result.at !== "number" ||
    !Number.isSafeInteger(result.at) ||
    result.at < started ||
    typeof result.ok !== "boolean" ||
    typeof result.message !== "string"
  )
    return
  s.busy = false
  delete s.pending
  s.failed = !result.ok
  s.result = result.message
  if (result.later === true) delete s.day
  if (result.bad === true) s.failedVersions = [...new Set([...(s.failedVersions ?? []), version])]
  else if (!s.failed) {
    if (s.latest === version) s.latest = null
    if (s.automaticVersion === version) delete s.automaticVersion
  }
  await writeUpdates(database, s)
}
function publicState(s: RecordState, owner: boolean): UpdateState {
  const out = cloudUpdates()
  for (const key of Object.keys(out) as (keyof UpdateState)[]) Object.assign(out, { [key]: s[key] })
  return { ...out, owner }
}
export async function throneUpdates(owner: boolean, body?: unknown): Promise<UpdateState> {
  if (body === undefined && (!splitHost.machine || changing))
    return publicState(await readUpdates(database), owner)
  if (body !== undefined && !owner) throw new Error("Only the owner can change updates.")
  // The hourly look takes a moment: a press that lands in it waits.
  for (const over = Date.now() + 15_000; changing && Date.now() < over;) await Bun.sleep(50)
  if (changing) throw new Error("An update check is already running.")
  changing = true
  try {
    const s = await readUpdates(database)
    await reconcile(s)
    if (body === undefined) return publicState(s, owner)
    if (s.busy) throw new Error("An update is already running.")
    const b = body as Partial<Omit<UpdateState, "unverified">> & { unverified?: boolean } & {
      action?: string
      version?: string
    }
    if (!s.checks && b?.action !== "save")
      throw new Error("Turn on Check for new versions in Settings first.")
    switch (b?.action) {
      case "check":
        await check(s)
        break
      case "dismiss":
        if (!s.latest || s.latest !== b.version) throw new Error("The version changed.")
        s.dismissed = s.latest
        break
      case "save": {
        if (b.checks !== undefined) {
          if (
            typeof b.checks !== "boolean" ||
            Object.keys(b).some((name) => name !== "checks" && name !== "action")
          )
            throw new Error("Choose whether to check for new versions.")
          s.checks = b.checks
          if (!s.checks) {
            s.enabled = false
            s.latest = null
            s.checkedAt = null
            s.checkingError = null
            s.verificationError = null
            s.unverified = null
            delete s.automaticVersion
          }
          break
        }
        if (!s.checks) throw new Error("Turn on Check for new versions first.")
        if (!["service", "program"].includes(installMode()))
          throw new Error("This installation does not manage updates.")
        const { enabled = s.enabled, time = s.time, zone = s.zone, days = s.days } = b
        if (
          typeof enabled !== "boolean" ||
          typeof time !== "string" ||
          !timeRule.test(time) ||
          typeof zone !== "string" ||
          !validZone(zone) ||
          !Array.isArray(days) ||
          !days.length ||
          days.length > 7 ||
          days.some((d) => !Number.isInteger(d) || d < 0 || d > 6)
        )
          throw new Error("Choose days, a time and a time zone.")
        if (enabled && !s.enabled) {
          const error = await verificationProblem()
          s.verificationError = error
          if (error) break
        }
        Object.assign(s, { enabled, time, zone, days: [...new Set(days)] })
        break
      }
      case "update":
        if (!s.latest || s.latest !== b.version) throw new Error("Check for updates again.")
        await start(database, s, false, undefined, b.unverified === true)
        return publicState(s, owner)
      default:
        throw new Error("Unknown update action.")
    }
    await writeUpdates(database, s)
    return publicState(s, owner)
  } finally {
    changing = false
  }
}
// Service jobs run continuously and resume under their supervisor. A parked
// workflow waits for input and has no active step to interrupt.
export const jobsQuiet = (runs: ReadonlyArray<Pick<RunSummary, "status" | "trigger_kind">>) =>
  !runs.some(
    (run) =>
      run.trigger_kind !== "service" && (run.status === "queued" || run.status === "running"),
  )
export async function tickUpdates(quiet: () => Promise<boolean>) {
  if (changing || (!releaseBuild() && !testApi && process.env.THRONE_INSTALL_KIND !== "source"))
    return
  changing = true
  try {
    const s = await readUpdates(database)
    if (s.busy) {
      await reconcile(s)
      if (!s.busy) return
      // A pending exchange belongs to the recovery worker even after a long power cut.
      if (s.pending?.stage && installMode() === "service") return
      if (s.pending && Date.now() - s.pending.started > 15 * 60_000) {
        s.failed = true
        s.busy = false
        delete s.pending
        s.result = "The update was interrupted. Check the installed version before trying again."
        await writeUpdates(database, s)
      }
      return
    }
    if (!s.checks) return
    if (!s.checkedAt || Date.now() - s.checkedAt >= 86400000) {
      await check(s)
      await writeUpdates(database, s)
    }
    const day = selectedDay(s, Date.now())
    // Asked again as its hour comes: a release may have been taken back since the daily look.
    if (
      splitHost.machine &&
      day &&
      day !== s.day &&
      s.automaticVersion &&
      Date.now() - (s.checkedAt ?? 0) >= 600_000
    ) {
      await check(s)
      await writeUpdates(database, s)
    }
    const v = s.automaticVersion
    if (
      day &&
      day !== s.day &&
      v &&
      !s.checkingError &&
      !s.failedVersions?.includes(v) &&
      v !== s.installer &&
      upgrades(v, s.current, true) &&
      (!s.staged || upgrades(v, s.staged, true)) &&
      ["program", "service"].includes(installMode()) &&
      (await quiet())
    )
      await start(database, s, true, day)
  } finally {
    changing = false
  }
}
