import { test, expect } from "bun:test"
import { mkdtempSync, writeFileSync, readFileSync, rmSync, mkdirSync } from "node:fs"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { upgrades, selectedDay } from "../src/throne-updates.ts"
import { compatible, exchange } from "../src/update-worker.ts"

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
