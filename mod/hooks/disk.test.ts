import { describe, expect, test } from "claude-code/testing"
import { diskPercent, diskWarnAt, diskWatch, parseDf, type DiskFolder } from "./disk.ts"

const GB = 1024 ** 3

const folder = (percent: number, more: Partial<DiskFolder> = {}): DiskFolder => ({
  id: "a",
  role: "working folder",
  path: "/w",
  used: percent * GB,
  available: (100 - percent) * GB,
  writable: true,
  ...more,
})

/** A watch whose disks the test sets, a minute on with each look. */
function rig(at = 85) {
  let clock = 0
  let disks: DiskFolder[] = []
  let measured = 0
  const watch = diskWatch(
    async () => {
      measured += 1
      return disks
    },
    at,
    () => clock,
  )
  return {
    watch,
    measured: () => measured,
    async look(...now: DiskFolder[]) {
      disks = now
      clock += 60_000
      return watch.check()
    },
  }
}

describe("the levels", () => {
  test("each is told once, and again only after the disk fell clearly below", async () => {
    const { look } = rig()
    expect(await look(folder(84))).toBe(undefined)
    expect(await look(folder(85))).toContain("85% full")
    expect(await look(folder(89))).toBe(undefined)
    expect(await look(folder(90))).toContain("90% full")
    // Down a point or two and back is not news.
    expect(await look(folder(88))).toBe(undefined)
    expect(await look(folder(90))).toBe(undefined)
    expect(await look(folder(87))).toBe(undefined)
    expect(await look(folder(90))).toContain("90% full")
    const last = await look(folder(95))
    expect(last).toContain("Don't start anything large.")
    expect(await look(folder(70))).toBe(undefined)
    const again = await look(folder(86))
    expect(again).toContain("86% full, 14 GB left")
    expect(again?.includes("anything large")).toBe(false)
  })

  test("a forgotten conversation is told once more", async () => {
    const { look, watch } = rig()
    expect(await look(folder(91))).toContain("91% full")
    watch.forget()
    expect(await watch.check()).toContain("91% full")
    expect(await watch.check()).toBe(undefined)
  })

  test("a disk is measured at most once a minute, and calls at once tell once", async () => {
    const { look, watch, measured } = rig()
    await look(folder(50))
    await watch.check()
    expect(measured()).toBe(1)
    const both = rig()
    const said = await Promise.all([both.look(folder(92)), both.watch.check()])
    expect(said.filter(Boolean).length).toBe(1)
    expect(both.measured()).toBe(1)
  })

  test("folders on one filesystem are one disk; two full ones are one note", async () => {
    const { look } = rig()
    const said = await look(
      folder(86),
      folder(86, { role: "home folder", path: "/h" }),
      folder(97, { id: "t", role: "temp folder", path: "/tmp" }),
    )
    expect(said).toContain("working folder and home folder (/w) is 86% full")
    expect(said).toContain("temp folder (/tmp) is 97% full, 3 GB left")
    expect(said?.match(/Avoid writing/g)?.length).toBe(1)
  })

  test("a full volume nobody can write, or one with no size, is silent", async () => {
    const { look } = rig()
    expect(await look(folder(100, { writable: false }))).toBe(undefined)
    // the same disk, writable from another folder
    expect(
      await look(folder(100, { writable: false }), folder(100, { role: "home folder" })),
    ).toContain("100% full")
    expect(await look(folder(100, { used: 0, available: 0 }))).toBe(undefined)
  })

  test("off, another threshold, and a measurement that fails", async () => {
    expect(await rig(0).look(folder(99))).toBe(undefined)
    const high = rig(92)
    expect(await high.look(folder(91))).toBe(undefined)
    expect(await high.look(folder(92))).toContain("92% full")
    const failing = diskWatch(() => Promise.reject(new Error("no df")), 85)
    expect(await failing.check()).toBe(undefined)
  })
})

describe("what is read", () => {
  test("THRONE_DISK_WARN", () => {
    expect([undefined, "", "nonsense", "101", "-3"].map(diskWarnAt)).toEqual([85, 85, 85, 85, 85])
    expect(["70", " 92% ", "0", "off", "OFF"].map(diskWarnAt)).toEqual([70, 92, 0, 0, 0])
  })

  test("percent as df says it", () => {
    // Reserved blocks are not what an ordinary user can write.
    expect(diskPercent(90, 5)).toBe(95)
    expect(diskPercent(1, 999)).toBe(1)
    expect(diskPercent(10, -5)).toBe(100)
    expect(diskPercent(0, 0)).toBe(undefined)
  })

  test("df -Pk of Linux and of macOS", () => {
    expect(
      parseDf(
        "Filesystem     1024-blocks     Used Available Capacity Mounted on\n/dev/sda1        100000000 80000000  15000000      85% /\n",
      ),
    ).toEqual({ id: "/dev/sda1 /", used: 80000000 * 1024, available: 15000000 * 1024 })
    expect(
      parseDf(
        "Filesystem    1024-blocks      Used Available Capacity  Mounted on\n//me@nas/My Share  1000 900 -10 100% /Volumes/My Share\n",
      ),
    ).toEqual({ id: "//me@nas/My Share /Volumes/My Share", used: 900 * 1024, available: 0 })
    expect(parseDf("box.example.test\n")).toBe(undefined)
    expect(parseDf("")).toBe(undefined)
  })
})
