// The way to throne of a page's shell, by a clock of the test's own (what runs there is tested in a real
// browser, packages/cloud/test/shell.test.ts).
import { afterEach, beforeEach, expect, test, vi } from "vitest"
import { Pace } from "./pace.ts"

class Socket extends EventTarget {
  static all: Socket[] = []
  static readonly OPEN = 1
  readyState = 1
  closed = false
  constructor(readonly url: string) {
    super()
    Socket.all.push(this)
  }
  send() {}
  close(code = 1000) {
    if (this.closed) return
    this.closed = true
    this.readyState = 3
    this.dispatchEvent(Object.assign(new Event("close"), { code }))
  }
  letIn() {
    this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify({ key: btoa("k") }) }))
  }
}
beforeEach(() => {
  vi.useFakeTimers()
  vi.resetModules()
  Socket.all = []
  vi.stubGlobal("WebSocket", Socket)
  vi.stubGlobal("fetch", async () => Response.json({ files: "/shell/1/", machine: "a".repeat(64) }))
  vi.stubGlobal("navigator", {
    ...navigator,
    locks: { request: (_: string, work: () => Promise<void>) => work() },
  })
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})
const minute = 60_000

test("a page's way to throne is opened anew every nine minutes, and until that comes about", async () => {
  const { setSaid } = await import("../machines/machines.ts")
  const { offerShell } = await import("./shell.ts")
  setSaid(["GET shell"])
  offerShell()
  await vi.advanceTimersByTimeAsync(10)
  expect(Socket.all).toHaveLength(1)
  const [first] = Socket.all
  first!.letIn()
  await vi.advanceTimersByTimeAsync(9 * minute + 10)
  expect(Socket.all).toHaveLength(2)
  // It doesn't come about, while the one before is still open: that is good for three minutes more.
  Socket.all[1]!.close(1006)
  await vi.advanceTimersByTimeAsync(1500)
  expect(Socket.all).toHaveLength(3)
  Socket.all[2]!.close(1006)
  await vi.advanceTimersByTimeAsync(2500)
  expect(Socket.all).toHaveLength(4)
  expect(first!.closed).toBe(false)
  Socket.all[3]!.letIn()
  await vi.advanceTimersByTimeAsync(1500)
  expect(first!.closed).toBe(true)
  // One at a time, and again in nine minutes.
  await vi.advanceTimersByTimeAsync(5 * minute)
  expect(Socket.all).toHaveLength(4)
  await vi.advanceTimersByTimeAsync(5 * minute)
  expect(Socket.all).toHaveLength(5)
  // Both end, and it is tried again once.
  Socket.all[3]!.close(1006)
  Socket.all[4]!.close(1006)
  await vi.advanceTimersByTimeAsync(1500)
  expect(Socket.all).toHaveLength(6)
})

test("a page whose first request failed offers its shell all the same, though nothing else happens", async () => {
  let asked = 0
  vi.stubGlobal("fetch", async () =>
    ++asked < 3
      ? new Response(null, { status: 502 })
      : Response.json({ files: "/shell/1/", machine: "a".repeat(64) }),
  )
  const { setSaid } = await import("../machines/machines.ts")
  const { offerShell } = await import("./shell.ts")
  setSaid(["GET shell"])
  offerShell()
  await vi.advanceTimersByTimeAsync(900)
  expect([asked, Socket.all.length]).toEqual([1, 0])
  await vi.advanceTimersByTimeAsync(4000)
  expect([asked, Socket.all.length]).toEqual([3, 1])
  // And no more is asked once it is offered.
  await vi.advanceTimersByTimeAsync(minute)
  expect(asked).toBe(3)
})

test("what goes on changing is told at once, then ever more seldom, and at once again after a rest", () => {
  const pace = new Pace(2_000, 60_000, 5_000)
  const told: number[] = []
  // It changes every second, for ten minutes.
  for (let now = 0; now < 600_000; now += 1000)
    if (pace.due(now) <= now) {
      pace.told(now)
      told.push(now / 1000)
    }
  expect(told.slice(0, 8)).toEqual([0, 2, 6, 14, 30, 62, 122, 182])
  expect(told.length).toBeLessThan(16)
  expect(pace.due(700_000)).toBe(700_000)
})
