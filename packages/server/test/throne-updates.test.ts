import { test, expect } from "bun:test"
import { readdirSync, mkdtempSync, writeFileSync, readFileSync, rmSync, mkdirSync } from "node:fs"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { memoryStore } from "../src/store.ts"
import {
  configureUpdates,
  readUpdates,
  writeUpdates,
  splitHost,
  throneUpdates,
  tickUpdates,
  upgrades,
  selectedDay,
  jobsQuiet,
  maySwitch,
} from "../src/throne-updates.ts"
import { updateHost } from "../src/update-host.ts"
import {
  compatible,
  exchange,
  cleanStages,
  stillQuiet,
  stopService,
  gatewayChanged,
} from "../src/update-worker.ts"

test("accepts only strictly newer stable releases and keeps majors manual", () => {
  for (const v of ["1.2.3", "0.9.2", "1.2.3-rc.1", "v1.9.0", "1.2.4/other", "01.2.4", "1.2.4\n"])
    expect(upgrades(v, "1.2.3", false)).toBe(false)
  expect(upgrades("1.10.0", "1.9.10", true)).toBe(true)
  expect(upgrades("2.0.0", "1.9.9", true)).toBe(false)
  expect(upgrades("2.0.0", "1.9.9", false)).toBe(true)
})
test("a late window belongs to the selected weekday even after midnight", () => {
  const s = { enabled: true, days: [1], time: "23:30", zone: "America/New_York" }
  const at = (t: string) => selectedDay(s, Date.parse(`2026-12-29T${t}:00Z`))
  expect(at("04:29")).toBeUndefined()
  expect(at("04:30")).toBe("2026-12-28")
  expect(at("07:29")).toBe("2026-12-28")
  expect(at("07:30")).toBeUndefined()
  expect(selectedDay({ ...s, enabled: false }, Date.parse("2026-12-29T05:00Z"))).toBeUndefined()
  expect(selectedDay({ ...s, days: [2] }, Date.parse("2026-12-29T05:00Z"))).toBeUndefined()
})
test("changed host files need an installer and changed migrations prevent rollback", () => {
  expect(compatible("a.b", "a.b")).toEqual({ install: true, rollback: true })
  expect(compatible("a.b", "c.b").install).toBe(false)
  expect(compatible("a.b", "a.c").rollback).toBe(false)
})
test("a failed exchange leaves the old release intact and a second exchange restores it", () => {
  const root = mkdtempSync(join(tmpdir(), "exchange-"))
  const current = join(root, "current"),
    stage = join(root, "stage")
  try {
    for (const path of [current, stage]) {
      mkdirSync(path)
      for (const file of ["throne", "mod"]) writeFileSync(join(path, file), path)
    }
    expect(() => exchange(current, join(root, "missing"))).toThrow()
    expect(readFileSync(join(current, "throne"), "utf8")).toBe(current)
    exchange(current, stage)
    for (const file of ["throne", "mod"])
      expect(readFileSync(join(current, file), "utf8")).toBe(stage)
    exchange(current, stage)
    for (const file of ["throne", "mod"])
      expect(readFileSync(join(current, file), "utf8")).toBe(current)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("cleanup keeps the recovery program, last good release and unrelated files", () => {
  const folder = mkdtempSync(join(tmpdir(), "throne-stages-"))
  const keep = [".throne-release-abcdef", ".throne-release-123456"]
  try {
    for (const name of [...keep, ".throne-release-old345", ".throne-download-old567", "unrelated"])
      mkdirSync(join(folder, name))
    cleanStages(
      folder,
      keep.map((name) => join(folder, name)),
    )
    expect(readdirSync(folder).sort()).toEqual([...keep, "unrelated"].sort())
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
})
test("the final check defers the switch if activity starts or the window closes", async () => {
  let quiet = true
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () => Response.json({ quiet }),
  })
  try {
    const schedule = {
      days: [0, 1, 2, 3, 4, 5, 6],
      enabled: true,
      time: new Date(Date.now() - 60000).toISOString().slice(11, 16),
      zone: "UTC",
    }
    const day = selectedDay(schedule, Date.now())
    expect(await stillQuiet(day, schedule, server.url.origin)).toBe(true)
    quiet = false
    expect(await stillQuiet(day, schedule, server.url.origin)).toBe(false)
    quiet = true
    expect(await stillQuiet("2000-01-01", schedule, server.url.origin)).toBe(false)
  } finally {
    await server.stop(true)
  }
})

test("ongoing services and parked jobs allow updates, queued and executing work defer them", () => {
  const service = { trigger_kind: "service", status: "running" } as const
  expect(jobsQuiet([service, { trigger_kind: "schedule", status: "waiting" }])).toBe(true)
  for (const status of ["queued", "running"] as const)
    expect(jobsQuiet([service, { trigger_kind: "manual", status }])).toBe(false)
})

test("gateway restart follows the gateway digest independently of migrations", () => {
  expect(gatewayChanged("a.b.same", "a.c.same")).toBe(false)
  expect(gatewayChanged("a.b.same", "a.b.changed")).toBe(true)
  expect(gatewayChanged("a.b", "a.b.same")).toBe(true)
})
test("a unit changing its main PID cancels escalation against the old process", async () => {
  const p = Bun.spawn(
    [
      process.execPath,
      "-e",
      `process.on('SIGTERM',()=>console.log('draining'));console.log('ready');setInterval(()=>{},500)`,
    ],
    { stdout: "pipe" },
  )
  try {
    const r = p.stdout.getReader()
    expect(new TextDecoder().decode((await r.read()).value).trim()).toBe("ready")
    let id = p.pid
    const stop = stopService("throne.service", { ...updateHost, pid: () => id, graceMs: () => 500 })
    expect(new TextDecoder().decode((await r.read()).value).trim()).toBe("draining")
    id = 0
    await stop
    await Bun.sleep(100)
    expect(p.exitCode).toBeNull()
    expect(p.signalCode).toBeNull()
  } finally {
    p.kill("SIGKILL")
    await p.exited
  }
})

test("split service requests only a checked upgrade and reconciles the matching root result", async () => {
  const db = await memoryStore()
  const host = { ...splitHost }
  const globals = globalThis as typeof globalThis & { THRONE_RELEASE_INFO?: string }
  const info = globals.THRONE_RELEASE_INFO
  let result: unknown = null
  const requests: string[] = []
  try {
    configureUpdates(db)
    splitHost.machine = "home"
    splitHost.request = async (version) => {
      requests.push(version)
    }
    splitHost.result = () => result
    globals.THRONE_RELEASE_INFO = "host.schema.gateway"
    const s = await readUpdates(db)
    expect(s.mode).toBe("service")
    expect(s.enabled).toBe(false)
    const major = Number(s.current.split(".")[0])
    const version = `${major}.999999.0`
    const next = `${major + 1}.0.0`
    s.latest = version
    s.checkedAt = Date.now()
    s.automaticVersion = next
    await writeUpdates(db, s)
    const update = { action: "update", version }
    await expect(throneUpdates(false, update)).rejects.toThrow("owner")
    await expect(throneUpdates(true, { ...update, version: next })).rejects.toThrow("again")
    await expect(throneUpdates(true, { ...update, unverified: true })).rejects.toThrow("verified")
    expect(requests).toEqual([])
    expect(
      (await throneUpdates(true, { ...update, pending: { version: next }, ok: true })).busy,
    ).toBe(true)
    expect(requests).toEqual([version])
    const started = (await readUpdates(db)).pending!.started
    const success = { version, ok: true, at: started + 1, message: "Installed." }
    for (result of [
      null,
      { ...success, at: started - 1 },
      { ...success, version: next },
      { ...success, ok: "yes" },
    ])
      expect((await throneUpdates(true)).busy).toBe(true)
    result = { ...success, ok: false, bad: true, message: "Verification failed." }
    expect(await throneUpdates(true)).toMatchObject({
      busy: false,
      failed: true,
      result: "Verification failed.",
    })
    const schedule = await readUpdates(db)
    expect(schedule.failedVersions).toContain(version)
    schedule.enabled = true
    schedule.time = new Date(Date.now() - 60000).toISOString().slice(11, 16)
    schedule.zone = "UTC"
    await writeUpdates(db, schedule)
    await tickUpdates(async () => true)
    expect(requests).toEqual([version])
    schedule.automaticVersion = version
    schedule.failedVersions = []
    await writeUpdates(db, schedule)
    await tickUpdates(async () => false)
    expect(requests).toEqual([version])
    await tickUpdates(async () => true)
    expect(requests).toEqual([version, version])
    const days = (n: number) => Date.now() - n * 86_400_000
    expect(await maySwitch(async () => false, days(4))).toEqual({ ready: false })
    expect(await maySwitch(async () => true, days(4))).toEqual({ ready: true })
    // listed as old, and signed yesterday: its files were replaced. No time at all is no better.
    for (const signed of [days(2.9), undefined])
      expect(await maySwitch(async () => true, signed)).toEqual({ ready: false, young: true })
    // A turn that could not switch yet leaves the release and the day to try again.
    result = { ...success, at: Date.now(), ok: false, later: true, message: "Waiting." }
    expect(await throneUpdates(true)).toMatchObject({ busy: false, result: "Waiting." })
    expect((await readUpdates(db)).day).toBeUndefined()
    await tickUpdates(async () => true)
    expect(requests).toEqual([version, version, version])
    result = { ...success, at: Date.now() }
    await tickUpdates(async () => true)
    expect(await readUpdates(db)).toMatchObject({
      busy: false,
      failed: false,
      result: "Installed.",
    })
    expect((await readUpdates(db)).pending).toBeUndefined()
    expect((await throneUpdates(true)).latest).toBeNull()
    // A press on Update takes a release as soon as it is there.
    const pressed = await readUpdates(db)
    pressed.latest = version
    await writeUpdates(db, pressed)
    await throneUpdates(true, update)
    expect(await maySwitch(async () => false, days(0))).toEqual({ ready: true })
  } finally {
    Object.assign(splitHost, host)
    if (info === undefined) delete globals.THRONE_RELEASE_INFO
    else globals.THRONE_RELEASE_INFO = info
    await db.close()
  }
})

test("a split machine takes the newest release that is three days old, unless it was taken back", async () => {
  const db = await memoryStore()
  const host = { ...splitHost }
  const globals = globalThis as typeof globalThis & { THRONE_RELEASE_INFO?: string }
  const info = globals.THRONE_RELEASE_INFO
  const requests: string[] = []
  const pages: string[] = []
  const realFetch = globalThis.fetch
  try {
    configureUpdates(db)
    splitHost.request = async (version) => {
      requests.push(version)
    }
    splitHost.result = () => null
    globals.THRONE_RELEASE_INFO = "host.schema.gateway"
    const major = (await readUpdates(db)).current.split(".")[0]
    const day = 86_400_000
    // several releases a day: the first that is old enough is on the second page
    const release = (minor: number, age: number) => ({
      tag_name: `v${major}.${minor}.0`,
      draft: false,
      prerelease: false,
      published_at: new Date(Date.now() - age * day).toISOString(),
    })
    const many = Array.from({ length: 100 }, (_, i) => release(9999 - i, 0.02 * i))
    // old by its own date, with a file put in it yesterday
    const swapped = {
      ...release(9002, 3.05),
      assets: [{ name: "checksums.txt", updated_at: release(0, 1).published_at }],
    }
    let old = [swapped, release(9001, 2.9), release(9000, 3.1), release(8999, 3.2)]
    globalThis.fetch = (async (url: string) => {
      pages.push(new URL(url).search)
      return Response.json(url.endsWith("page=1") ? many : old)
    }) as unknown as typeof fetch
    const look = async () => {
      const s = await readUpdates(db)
      s.enabled = true
      s.time = new Date(Date.now() - 60000).toISOString().slice(11, 16)
      s.zone = "UTC"
      s.checkedAt = Date.now() - 2 * day
      await writeUpdates(db, s)
      await tickUpdates(async () => false)
      return readUpdates(db)
    }
    splitHost.machine = "home"
    expect(await look()).toMatchObject({
      latest: `${major}.9999.0`,
      automaticVersion: `${major}.9000.0`,
      waitDays: 3,
    })
    expect(pages).toEqual(["?per_page=100&page=1", "?per_page=100&page=2"])

    // Taken back since the daily look. It is asked again as the hour comes.
    old = [release(9001, 2.9), release(8999, 3.2)]
    const s = await readUpdates(db)
    s.checkedAt = Date.now() - 3_600_000
    await writeUpdates(db, s)
    await tickUpdates(async () => true)
    expect(requests).toEqual([`${major}.8999.0`])

    // Every other installation takes the newest, from one page.
    const free = await readUpdates(db)
    free.busy = false
    delete free.pending
    delete free.day
    await writeUpdates(db, free)
    splitHost.machine = null
    pages.length = 0
    expect(await look()).toMatchObject({ automaticVersion: `${major}.9999.0`, waitDays: 0 })
    expect(pages).toEqual(["?per_page=30&page=1"])
  } finally {
    globalThis.fetch = realFetch
    Object.assign(splitHost, host)
    if (info === undefined) delete globals.THRONE_RELEASE_INFO
    else globals.THRONE_RELEASE_INFO = info
    await db.close()
  }
})
