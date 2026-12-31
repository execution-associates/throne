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
import { downloadUpdate, MissingProof } from "./update-download.ts"
import {
  installFolder,
  selectedDay,
  readUpdates,
  releaseBuild,
  upgrades,
  writeUpdates,
} from "./throne-updates.ts"
import { throneVersion } from "./version.ts"
import { startOf } from "./managed/running.ts"
import { updateHost, type UpdateService } from "./update-host.ts"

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
  if (!version || !build || !/^[a-f0-9]{40}\.[a-f0-9]{40}(?:\.[a-f0-9]{64})?$/.test(build))
    throw new Error("This release needs the installer.")
  return { version, build }
}
// The boot ID and process start ticks distinguish a reused pid. Recheck unit
// ownership before signalling, including at the end of the grace period.
export async function stopService(service: UpdateService, supervisor = updateHost) {
  const id = supervisor.pid(service)
  if (!Number.isSafeInteger(id) || id <= 1) return
  const started = startOf(id)
  const ours = () => supervisor.pid(service) === id && startOf(id) === started
  if (!started || !ours()) return
  const signal = (name: "SIGTERM" | "SIGKILL") => {
    try {
      process.kill(id, name)
    } catch (error) {
      if (startOf(id) === started) throw error
    }
  }
  signal("SIGTERM")
  const until = Date.now() + supervisor.graceMs(service)
  while (startOf(id) === started && Date.now() < until) await Bun.sleep(100)
  if (ours()) signal("SIGKILL")
}
function instance(service: UpdateService) {
  const id = updateHost.pid(service)
  const started = Number.isSafeInteger(id) && id > 1 ? startOf(id) : undefined
  return started ? `${id}:${started}` : ""
}
const processes = () => ({
  server: instance("throne.service"),
  gateway: instance("throne-llm.service"),
})
async function resumeRestart(before: ReturnType<typeof processes>, gateway: boolean) {
  await Promise.all([
    before.server && before.server === instance("throne.service") && stopService("throne.service"),
    gateway &&
      before.gateway &&
      before.gateway === instance("throne-llm.service") &&
      stopService("throne-llm.service"),
  ])
}

async function restart(reloadGateway: boolean) {
  await Promise.all([
    stopService("throne.service"),
    ...(reloadGateway ? [stopService("throne-llm.service")] : []),
  ])
}
export const gatewayChanged = (a: string, b: string) =>
  !a.split(".")[2] || a.split(".")[2] !== b.split(".")[2]
async function healthy(version: string, observe?: (id: string) => void) {
  const base = `http://127.0.0.1:${Number(process.env.THRONE_PORT ?? 8290)}`
  const until = Date.now() + updateHost.healthMs(version)
  const gateway = new LlmService()
  while (Date.now() < until) {
    observe?.(instance("throne.service"))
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
    const s = await readUpdates(db, true)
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
    const finish = async (result: string, failed: boolean) => {
      s.failed = failed
      if (failed) console.error(`Throne ${version}: ${result}`)
      s.busy = false
      delete s.pending
      if (!failed) {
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
    // The rollback record and failed-version block are one database write.
    // After a crash the directory names tell us which side of the exchange
    // completed. Never exchange twice or stop an already restored process.
    const rollback = async (installed: string) => {
      const prior = request.rollback
      if (!service || !request.safe || !prior || !request.stage || !sibling(request.stage))
        throw new Error("Invalid rollback record.")
      stage = request.stage
      if (installed === version) {
        if (info(stage).version !== from) throw new Error("Could not verify the previous release.")
        exchange(dir, stage)
        switched = false
        updateHost.flush()
        await restart(request.gatewayChanged ?? true)
      } else if (installed === from) {
        await resumeRestart(prior, request.gatewayChanged ?? true)
      } else throw new Error("The installation changed during rollback.")
      await finish(
        (await healthy(from))
          ? `Throne ${version} did not start. Restored ${from}.`
          : "The previous release is back but did not start. Check the service log.",
        true,
      )
    }

    try {
      if (
        !upgrades(version, from, automatic) ||
        from !== throneVersion ||
        (!service && s.mode !== "program")
      )
        throw new Error("The installed version changed. Check again.")
      const installed = info(dir)
      if (request.rollback) {
        await rollback(installed.version)
        return
      }
      if (request.stage && installed.version === version) {
        if (!sibling(request.stage) || !service) throw new Error("Invalid recovery location.")
        // The machine booted during the switch. Never repeat the download.
        switched = true
        stage = request.stage
        // The worker can also die between the exchange and either signal.
        if (request.before) await resumeRestart(request.before, request.gatewayChanged ?? true)
      } else {
        if (
          installed.version !== from ||
          installed.build !== releaseBuild() ||
          !upgrades(version, installed.version, automatic)
        )
          throw new Error("The install changed. Check for updates again.")
        if (request.stage) {
          if (!sibling(request.stage)) throw new Error("Invalid recovery location.")
          stage = request.stage
          await finish("The update was interrupted before switching. Try again.", true)
          return
        }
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
        request.gatewayChanged = gatewayChanged(installed.build, candidate.build)
        if (service) request.before = processes()
        request.stage = stage
        await save(service ? "Restarting Throne." : "Installing Throne.")
        updateHost.flush()
        if (automatic && !(await stillQuiet(s.day, s))) {
          delete s.day
          await finish("Waiting for agents and jobs to finish.", true)
          return
        }
        exchange(dir, stage)
        switched = true
        if (!service) {
          await finish(`Throne ${version} is ready. Start Throne again to use it.`, false)
          return
        }
        await restart(request.gatewayChanged ?? true)
      }
      let started = false
      if (
        await healthy(version, (id) => {
          if (id && id !== request.before?.server) started = true
        })
      ) {
        await finish(`Updated to Throne ${version}.`, false)
        return
      }
      if (started) s.failedVersions = [...new Set([...(s.failedVersions ?? []), version])]
      if (!request.safe) {
        await finish(
          "Throne did not start. Database changes may prevent going back. Run the latest installer and check the service log.",
          true,
        )
        return
      }
      request.rollback = processes()
      await save(`Restoring Throne ${from}.`)
      await rollback(version)
    } catch (error) {
      if (request.rollback) throw error
      if (error instanceof MissingProof && !automatic) s.unverified = version
      await finish(
        switched
          ? "Check the service log and run the latest installer."
          : error instanceof Error
            ? error.message
            : "Could not install the update.",
        true,
      )
    } finally {
      if (stage && !switched && (!request.rollback || !s.pending) && existsSync(stage))
        rmSync(stage, { recursive: true, force: true })
    }
  } finally {
    await db.close()
  }
}
