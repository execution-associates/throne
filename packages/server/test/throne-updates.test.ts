import { test, expect } from "bun:test"
import { readdirSync, mkdtempSync, writeFileSync, readFileSync, rmSync, mkdirSync } from "node:fs"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { upgrades, selectedDay, jobsQuiet } from "../src/throne-updates.ts"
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
