import { dlopen, FFIType } from "bun:ffi"
import {
  existsSync,
  linkSync,
  mkdtempSync,
  mkdirSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { basename, dirname, join } from "node:path"
import { homedir } from "node:os"
import { deployLockPath, tryLock } from "../../../infra/src/lock.ts"
import { openStore } from "./store.ts"
import { LlmService } from "./llm-service.ts"
import { TrustUnavailable } from "./update-provenance.ts"
import { downloadUpdate, DownloadUnavailable, MissingProof } from "./update-download.ts"
import {
  installFolder,
  selectedDay,
  readUpdates,
  releaseBuild,
  upgrades,
  writeUpdates,
} from "./throne-updates.ts"
import { throneVersion } from "./version.ts"

// An exchange has no interval in which either name is absent. In particular
// there is no copy or two-rename fallback on unsupported filesystems.
export function exchange(left: string, right: string) {
  const a = Buffer.from(left + "\0"),
    b = Buffer.from(right + "\0")
  const { i32, ptr } = FFIType
  const mac = process.platform === "darwin"
  const code = mac
    ? dlopen("libc.dylib", {
        renamex_np: { args: [ptr, ptr, i32], returns: i32 },
      }).symbols.renamex_np(a, b, 2)
    : dlopen("libc.so.6", {
        renameat2: { args: [i32, ptr, i32, ptr, i32], returns: i32 },
      }).symbols.renameat2(-100, a, -100, b, 2)
  if (code !== 0) throw new Error("This disk cannot switch releases safely. Run the installer.")
}
const info = (path: string) => {
  const child = Bun.spawnSync([join(path, "throne"), "update-info"], {
    stdin: "ignore",
    stderr: "ignore",
    timeout: 10000,
  })
  if (child.exitCode !== 0) throw new Error("Could not read the release version.")
  const [version, build] = child.stdout.toString().trim().split(" ")
  if (!version || !build || !/^([a-f0-9]{40})\.([a-f0-9]{40})$/.test(build))
    throw new Error("This release needs the installer.")
  return { version, build }
}
const pid = (service: string) =>
  Number(
    Bun.spawnSync(["/usr/bin/systemctl", "show", "--property=MainPID", "--value", service])
      .stdout.toString()
      .trim(),
  )
function restart() {
  // All run as this account, with Restart=always. Never signal a process group.
  for (const service of ["throne-llm.service", "throne.service"]) {
    const id = pid(service)
    if (Number.isSafeInteger(id) && id > 1) {
      try {
        process.kill(id, "SIGTERM")
      } catch {
        /* Already stopped. */
      }
    }
  }
}
async function healthy(version: string) {
  const base = `http://127.0.0.1:${Number(process.env.THRONE_PORT ?? 8290)}`
  const until = Date.now() + 90000
  const gateway = new LlmService()
  while (Date.now() < until) {
    try {
      const get = (path: string) =>
        fetch(base + path, { signal: AbortSignal.timeout(3000), redirect: "error" })
      const state = (await (await get("/api/throne-updates")).json()) as { current: string }
      if (state.current === version && (await get("/healthz")).ok && (await gateway.check()))
        return true
    } catch {
      /* Between processes. */
    }
    await Bun.sleep(1000)
  }
  return false
}
export function compatible(a: string, b: string) {
  const [host, schema] = a.split(".")
  const [other, migrations] = b.split(".")
  return { install: !!host && host === other, rollback: !!schema && schema === migrations }
}
// A database service may be running before it accepts connections. Never run
// migrations, and let systemd retry the worker if this bounded wait expires.
async function readyDatabase() {
  const until = Date.now() + 120000
  for (;;) {
    try {
      return await openStore({ owner: false })
    } catch (error) {
      if (Date.now() >= until) throw error
      await Bun.sleep(2000)
    }
  }
}
export function cleanStages(folder: string, keep: (string | undefined)[]) {
  if (!existsSync(folder)) return
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    if (!entry.isDirectory() || !/^\.throne-(release|download)-[a-zA-Z0-9]{6}$/.test(entry.name))
      continue
    const path = join(folder, entry.name)
    if (!keep.includes(path)) rmSync(path, { recursive: true, force: true })
  }
}
export async function stillQuiet(
  day: string | undefined,
  schedule: Parameters<typeof selectedDay>[0],
  base = `http://127.0.0.1:${Number(process.env.THRONE_PORT ?? 8290)}`,
) {
  if (!day || day !== selectedDay(schedule, Date.now())) return false
  try {
    const r = await fetch(base + "/api/throne-updates?quiet=1", {
      redirect: "error",
      signal: AbortSignal.timeout(3000),
    })
    return r.ok && ((await r.json()) as { quiet?: boolean }).quiet === true
  } catch {
    return false
  }
}
export async function runUpdate() {
  const db = await readyDatabase()
  try {
    const s = await readUpdates(db)
    const request = s.pending
    const service = process.env.THRONE_INSTALL_KIND === "service"
    const dir = service ? join(homedir(), ".local/share/throne") : installFolder()
    const recovery = join(dirname(dir), ".throne-recovery")
    const folder = join(dirname(dir), ".throne-updates")
    if (service && process.getuid?.() === 0)
      throw new Error("The updater must run as the service account.")
    if (!tryLock(deployLockPath())) {
      if (request?.stage) throw new Error("Recovery is waiting for the deploy lock.")
      if (s.busy && request) {
        s.busy = false
        s.failed = true
        delete s.pending
        delete s.day
        s.result = "Another install is running. Try again later."
        await writeUpdates(db, s)
      }
      return
    }
    cleanStages(folder, [s.backup, request?.stage])
    if (!request || !s.busy) {
      if (service) rmSync(recovery, { force: true })
      return
    }
    const { version, from, automatic } = request
    const previous = s.backup
    const sibling = (path: string) =>
      dirname(path) === folder && /^\.throne-release-[a-zA-Z0-9]{6}$/.test(basename(path))
    const save = async (result: string) => {
      s.result = result
      await writeUpdates(db, s)
    }
    const finish = async (result: string, failed: boolean, retry = false) => {
      s.failed = failed
      if (failed) console.error(`Throne ${version}: ${result}`)
      s.busy = false
      delete s.pending
      if (failed) {
        if (!retry) s.failedVersions = [...(s.failedVersions ?? []), version]
      } else {
        s.staged = version
        if (s.latest === version) s.latest = null
      }
      if (switched && stage) s.backup = stage
      await save(result)
      // Only remove the backup created by an earlier successful exchange, after
      // the replacement and its recovery record have both reached disk.
      if (switched && stage && previous && previous !== stage && sibling(previous)) {
        try {
          rmSync(previous, { recursive: true, force: true })
        } catch {
          console.warn("Could not remove the older Throne backup.")
        }
      }
      if (service) rmSync(recovery, { force: true })
    }
    let stage: string | undefined
    let switched = false
    try {
      if (
        !upgrades(version, from, automatic) ||
        from !== throneVersion ||
        (!service && s.mode !== "program")
      )
        throw new Error("The installed version changed. Check again.")
      const installed = info(dir)
      if (request.stage && installed.version === version) {
        if (!sibling(request.stage) || !service) throw new Error("Invalid recovery location.")
        // The machine booted during the switch. Never repeat the download.
        switched = true
        stage = request.stage
      } else {
        if (installed.version !== from || installed.build !== releaseBuild() || request.stage)
          throw new Error("The install changed. Check for updates again.")
        mkdirSync(folder, { recursive: true, mode: 0o700 })
        stage = mkdtempSync(join(folder, ".throne-release-"))
        if (!s.checks) throw new Error("Checks are off.")
        s.unverified = null
        await downloadUpdate(version, stage, automatic, true, request.unverified)
        const candidate = info(stage)
        if (candidate.version !== version) throw new Error("The download has the wrong version.")
        const policy = compatible(installed.build, candidate.build)
        if (service && !policy.install) {
          s.installer = version
          throw new Error("This release needs the installer.")
        }
        if (service) {
          rmSync(recovery, { force: true })
          linkSync(join(dir, "throne"), recovery)
        } else writeFileSync(join(stage, ".throne-program"), "")
        request.safe = policy.rollback
        request.stage = stage
        await save(service ? "Restarting Throne." : "Installing Throne.")
        if (Bun.spawnSync(["sync"]).exitCode !== 0)
          throw new Error("Could not save the new release.")
        if (automatic && !(await stillQuiet(s.day, s))) {
          delete s.day
          await finish("Waiting for agents and jobs to finish.", true, true)
          return
        }
        exchange(dir, stage)
        switched = true
        if (!service) {
          await finish(`Throne ${version} is ready. Start Throne again to use it.`, false)
          return
        }
        restart()
      }
      if (await healthy(version)) {
        await finish(`Updated to Throne ${version}.`, false)
        return
      }
      if (!request.safe) {
        await finish(
          "Throne did not start. Database changes may prevent going back. Run the latest installer and check the service log.",
          true,
        )
        return
      }
      if (info(stage).version !== from) throw new Error("Could not verify the previous release.")
      exchange(dir, stage)
      switched = false
      restart()
      await finish(
        (await healthy(from))
          ? `Throne ${version} did not start. Restored ${from}.`
          : "The previous release is back but did not start. Check the service log.",
        true,
      )
    } catch (error) {
      if (error instanceof MissingProof && !automatic) s.unverified = version
      const retry =
        !switched &&
        (error instanceof DownloadUnavailable ||
          error instanceof TrustUnavailable ||
          error instanceof MissingProof)
      await finish(
        switched
          ? "Check the service log and run the latest installer."
          : error instanceof Error
            ? error.message
            : "Could not install the update.",
        true,
        retry,
      )
    } finally {
      if (stage && !switched && existsSync(stage)) rmSync(stage, { recursive: true, force: true })
    }
  } finally {
    await db.close()
  }
}
