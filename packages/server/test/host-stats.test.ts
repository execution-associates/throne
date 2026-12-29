import { expect, test } from "bun:test"
import { parseMeminfo, ramPercent, readHostStats } from "../src/host-stats.ts"

test("readers close together share one reading, so none measures a sliver of CPU time", async () => {
  const [one, two] = await Promise.all([readHostStats(), readHostStats()])
  expect(two).toBe(one)
  expect(await readHostStats()).toBe(one)
  for (const percent of [one.cpu, one.ram, one.disk]) {
    expect(percent).toBeGreaterThanOrEqual(0)
    expect(percent).toBeLessThanOrEqual(100)
  }
  for (const total of Object.values(one.total)) expect(total).toBeGreaterThan(0)
})

test("a container's RAM is counted against its own total, not the host's", () => {
  const meminfo = "MemTotal:       25165824 kB\nMemFree: 1 kB\nMemAvailable:   22681530 kB\n"
  const memory = parseMeminfo(meminfo)!
  expect(memory.total).toBe(25165824 * 1024)
  expect(ramPercent(memory)).toBe(10)
})

test("a meminfo without both figures gives neither", () => {
  expect(parseMeminfo("MemTotal: 25165824 kB\n")).toBeUndefined()
  expect(parseMeminfo("MemAvailable: 22681530 kB\n")).toBeUndefined()
  expect(parseMeminfo("")).toBeUndefined()
})
