import { expect, test } from "bun:test"
import {
  duSizes,
  HostTop,
  largestFolders,
  memoryShares,
  ownerOf,
  topOf,
  type TopList,
  type TopRow,
} from "../src/host-top.ts"

test("a process counts towards its container or service, and a terminal's towards its program", () => {
  expect(ownerOf("/lxc.payload.billing-dev/.lxc/system.slice/cron.service", "bun")).toEqual({
    name: "billing-dev",
    kind: "container",
  })
  expect(ownerOf("/system.slice/throne.service", "throne")).toEqual({
    name: "throne",
    kind: "service",
  })
  expect(ownerOf("/system.slice/a\\x2db.service", "x").name).toBe("a-b")
  const user = "/user.slice/user-1000.slice/user@1000.service"
  expect(ownerOf(`${user}/app.slice/hc-hold-c7d7.service`, "node-MainThread")).toEqual({
    name: "node",
    kind: "program",
  })
  expect(ownerOf(`${user}/init.scope`, "systemd").kind).toBe("program")
})

test("shares add up by owner, the largest first, and what rounds to nothing is left out", () => {
  const bun = { name: "bun", kind: "program" } as const
  const box = { name: "box", kind: "container" } as const
  const rows = topOf(
    [
      { owner: bun, value: 2 },
      { owner: box, value: 4 },
      { owner: bun, value: 3 },
      { owner: { name: "idle", kind: "program" }, value: 0.01 },
    ],
    (value) => ({ percent: Math.round(value * 10) / 10 }),
  )
  expect(rows).toEqual([
    { name: "bun", detail: "2 processes", percent: 5 },
    { name: "box", detail: "container", percent: 4 },
  ])
})

test("shared memory counts once: a container's by its cgroup, another's by its largest process", () => {
  const postgres = { name: "postgres", kind: "program" } as const
  const box = { name: "box", kind: "container" } as const
  const shares = memoryShares(
    [
      { owner: postgres, bytes: 1, shared: 80 },
      { owner: postgres, bytes: 2, shared: 100 },
      { owner: box, bytes: 5, shared: 7 },
      { owner: box, bytes: 5, shared: 7 },
    ],
    new Map([["box", 50]]),
  )
  expect(topOf(shares, (bytes) => ({ percent: 1, bytes })).map((one) => one.bytes)).toEqual([
    103, 60,
  ])
})

test("the largest folders: the home opened, a folder that is mostly one other named by that one", () => {
  const sizes = duSizes(
    [
      "60\t/home/me/work",
      "20\t/home/me/work/a",
      "25\t/home/me/work/b",
      "30\t/home/me/.cache",
      "28\t/home/me/.cache/uv dir",
      "95\t/home/me",
      "95\t/home",
      "40\t/var",
      "140\t/",
    ].join("\n"),
  )
  expect(largestFolders(sizes, "/", "/home/me").map((one) => one.path)).toEqual([
    "/home/me/work",
    "/var",
    "/home/me/.cache/uv dir",
  ])
})

const until = async (ready: () => boolean) => {
  const end = Date.now() + 15_000
  while (!ready()) {
    if (Date.now() > end) throw new Error("not in time")
    await Bun.sleep(20)
  }
}
const rows: ReadonlyArray<TopRow> = [{ name: "~/work", percent: 40, bytes: 4 }]

test("each list is absent until read, and the folders' reading is kept", async () => {
  const walk = Promise.withResolvers<ReadonlyArray<TopRow>>()
  const saved: Array<TopList> = []
  const top = new HostTop({
    folders: () => walk.promise,
    kept: { load: async () => undefined, save: async (list) => void saved.push(list) },
  })
  expect(top.read()).toEqual({})
  top.start()
  try {
    await until(() => top.read().cpu !== undefined && top.read().ram !== undefined)
    expect(top.read().ram!.rows[0]!.bytes).toBeGreaterThan(0)
    expect(top.read().disk).toBeUndefined()
    walk.resolve(rows)
    await until(() => saved.length === 1)
    expect(top.read().disk?.rows).toEqual(rows)
  } finally {
    top.stop()
  }
})

test("a restart shows the kept folders at once, and walks the disk again only when they are old", async () => {
  for (const [minutes, walks] of [
    [10, 0],
    [90, 1],
  ] as const) {
    let walked = 0
    const kept = { asOf: new Date(Date.now() - minutes * 60_000).toISOString(), rows }
    const top = new HostTop({
      folders: async () => {
        walked++
        throw new Error("no du")
      },
      kept: { load: async () => kept, save: async () => undefined },
    })
    top.start()
    try {
      await until(() => top.read().disk !== undefined)
      await Bun.sleep(20)
      expect(walked).toBe(walks)
      // A walk that fails leaves the older reading up.
      expect(top.read().disk).toEqual(kept)
    } finally {
      top.stop()
    }
  }
})
