import type { Db } from "@throne/chat-server/pg"
import { cloudUpdates, type UpdateState } from "@throne/protocol"
import { accessSync, constants, existsSync, readdirSync, readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { homedir } from "node:os"
import { defaultTime, dueDay, localZone, newer, timeRule, validZone } from "./claude-updates.ts"
import { throneVersion } from "./version.ts"
import { verificationProblem } from "./update-provenance.ts"

const repo = "execution-associates/throne"
const unit = "/etc/systemd/system/throne-update.service"
const testApi = Bun.env.NODE_ENV === "test" ? process.env.THRONE_TEST_RELEASE_API : undefined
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
export const installFolder = () => dirname(process.execPath)
function installMode(): UpdateState["mode"] {
  if (process.env.THRONE_INSTALL_KIND === "source" || !releaseBuild()) return "source"
  if (process.env.THRONE_INSTALL_KIND === "service") return existsSync(unit) ? "service" : "legacy"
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
  started: number
  stage?: string
  safe?: boolean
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
export async function readUpdates(db: Db): Promise<RecordState> {
  const row = await db.get<{ value: string }>("SELECT value FROM kv WHERE key = ?", key)
  const s: RecordState = {
    ...cloudUpdates(),
    time: defaultTime,
    zone: localZone(),
    ...(row ? JSON.parse(row.value) : {}),
    current: throneVersion,
    mode: installMode(),
  }
  if (s.staged && !newer(s.staged, s.current)) {
    if (s.staged === s.current && !s.busy && !s.failed) s.result = `Updated to Throne ${s.current}.`
    delete s.staged
  }
  if (s.latest && (!upgrades(s.latest, s.current, false) || s.staged === s.latest)) s.latest = null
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
async function check(s: RecordState) {
  s.checkedAt = Date.now()
  try {
    const response = await fetch(
      testApi ?? `https://api.github.com/repos/${repo}/releases?per_page=30`,
      {
        headers: { "user-agent": "Throne" },
        signal: AbortSignal.timeout(12000),
        redirect: "error",
      },
    )
    if (!response.ok) throw new Error()
    const releases = (await response.json()) as {
      tag_name: string
      draft: boolean
      prerelease: boolean
      body?: string
      assets?: { name: string }[]
    }[]
    const candidates = releases
      .filter(
        (r) =>
          !r.draft && !r.prerelease && r.tag_name.startsWith("v") && stable(r.tag_name.slice(1)),
      )
      .sort((a, b) => Bun.semver.order(b.tag_name.slice(1), a.tag_name.slice(1)))
    const release = candidates[0]
    if (!release) throw new Error()
    const v = release.tag_name.slice(1)
    s.latest = upgrades(v, s.staged && newer(s.staged, s.current) ? s.staged : s.current, false)
      ? v
      : null
    const mode = installMode()
    const fits = (r: typeof release) =>
      mode !== "service" ||
      r.assets?.some((a) => a.name === `throne-host-${releaseBuild().split(".")[0]}`)
    if (mode === "service" && !fits(release)) s.installer = v
    s.mode = mode === "service" && s.installer === v ? "legacy" : mode
    s.automaticVersion = candidates
      .find((r) => fits(r) && upgrades(r.tag_name.slice(1), s.current, true))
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
export function configureUpdates(db: Db) {
  database = db
}
let changing = false
async function start(db: Db, s: RecordState, automatic: boolean, day?: string) {
  const version = automatic ? s.automaticVersion : s.latest
  if (
    !version ||
    version === s.installer ||
    !upgrades(version, throneVersion, automatic) ||
    !["service", "program"].includes(installMode())
  )
    throw new Error("This update needs the installer.")
  s.pending = { version, automatic, from: throneVersion, started: Date.now() }
  s.busy = true
  s.failed = false
  s.result = `Downloading Throne ${version}.`
  if (day) s.day = day
  await writeUpdates(db, s)
  try {
    if (installMode() === "service") {
      const child = Bun.spawn(
        [
          "/usr/bin/sudo",
          "-n",
          "/usr/bin/systemctl",
          "start",
          "--no-block",
          "throne-update.service",
        ],
        { stdin: "ignore", stdout: "ignore", stderr: "ignore", timeout: 10000 },
      )
      if ((await child.exited) !== 0) throw new Error()
    } else {
      const child = Bun.spawn([process.execPath, "update-worker"], {
        stdin: "ignore",
        stdout: "ignore",
        stderr: "ignore",
      })
      child.unref()
    }
  } catch {
    s.busy = false
    s.failed = true
    s.failedVersions = [...(s.failedVersions ?? []), version]
    delete s.pending
    s.result = "Could not start the update. Run the installer."
    if (installMode() === "service") s.installer = version
    await writeUpdates(db, s)
  }
}
async function publicState(s: RecordState, owner: boolean, refresh = false): Promise<UpdateState> {
  s.verificationError =
    owner && !s.busy && ["service", "program"].includes(s.mode)
      ? await verificationProblem(refresh)
      : null
  const out = cloudUpdates()
  for (const key of Object.keys(out) as (keyof UpdateState)[]) Object.assign(out, { [key]: s[key] })
  return { ...out, owner }
}
export async function throneUpdates(owner: boolean, body?: unknown): Promise<UpdateState> {
  if (body === undefined) return publicState(await readUpdates(database), owner)
  if (!owner) throw new Error("Only the owner can change updates.")
  if (changing) throw new Error("An update check is already running.")
  changing = true
  try {
    const s = await readUpdates(database)
    if (s.busy) throw new Error("An update is already running.")
    const b = body as Partial<UpdateState> & { action?: string; version?: string }
    switch (b?.action) {
      case "check":
        await check(s)
        break
      case "dismiss":
        if (!s.latest || s.latest !== b.version) throw new Error("The version changed.")
        s.dismissed = s.latest
        break
      case "save": {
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
          if (error) throw new Error(error)
        }
        Object.assign(s, { enabled, time, zone, days: [...new Set(days)] })
        break
      }
      case "update":
        if (!s.latest || s.latest !== b.version) throw new Error("Check for updates again.")
        await start(database, s, false)
        return publicState(s, owner)
      default:
        throw new Error("Unknown update action.")
    }
    await writeUpdates(database, s)
    return publicState(s, owner, b.action === "check")
  } finally {
    changing = false
  }
}
export async function tickUpdates(quiet: () => boolean) {
  if (changing || (!releaseBuild() && !testApi && process.env.THRONE_INSTALL_KIND !== "source"))
    return
  changing = true
  try {
    const s = await readUpdates(database)
    if (s.busy) {
      if (s.pending && Date.now() - s.pending.started > 15 * 60_000) {
        s.failedVersions = [...(s.failedVersions ?? []), s.pending.version]
        s.failed = true
        s.busy = false
        delete s.pending
        s.result = "The update was interrupted. Check the installed version before trying again."
        await writeUpdates(database, s)
      }
      return
    }
    if (!s.checkedAt || Date.now() - s.checkedAt >= 86400000) {
      await check(s)
      await writeUpdates(database, s)
    }
    const day = selectedDay(s, Date.now())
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
      quiet()
    )
      await start(database, s, true, day)
  } finally {
    changing = false
  }
}
