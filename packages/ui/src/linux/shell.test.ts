// The way to throne of a page's shell, by a clock of the test's own (what runs there is tested in a real
// browser, packages/cloud/test/shell.test.ts).
import { afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest"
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
// The first of these loads much of the page, which takes its time on a busy computer.
beforeAll(async () => {
  await import("../machines/machines.ts")
  await import("./shell.ts")
}, 60_000)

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

/** A Linux that begins, whose herdr-core answers as it is told. */
const aLinux = (hc: () => Promise<unknown>) => {
  const over = Promise.withResolvers<string>()
  return {
    hc,
    exited: over.promise,
    settle: async () => {},
    end: vi.fn(() => over.resolve("ended")),
    over,
  }
}
const answers = () => ({
  hello: Promise.resolve("core"),
  call: async (method: string) =>
    method === "terminal.list" ? { terminals: [{ address: "t1", created_ms: 1 }] } : { channel: 1 },
  open: () => {},
  credit: () => {},
})
test("terminals that were there are there again, however often their Linux did not start or stopped", async () => {
  const startLinux = vi.fn()
  vi.doMock("./boot.ts", () => ({ startLinux }))
  localStorage.setItem(`throne-${"a".repeat(24)}:live`, "1")
  // One that begins and answers nobody would keep the disk from the next.
  const mute = aLinux(() => Promise.reject(new Error("the shell has stopped")))
  const good = aLinux(async () => answers())
  startLinux
    .mockRejectedValueOnce(new Error("the disk is open elsewhere"))
    .mockResolvedValueOnce(mute)
    .mockResolvedValueOnce(good)
    .mockResolvedValue(aLinux(async () => answers()))
  const { setSaid } = await import("../machines/machines.ts")
  const { hearTrouble, offerShell } = await import("./shell.ts")
  const said: Array<string | undefined> = []
  hearTrouble((one) => said.push(one?.text))
  setSaid(["GET shell"])
  offerShell()
  await vi.advanceTimersByTimeAsync(10)
  Socket.all[0]!.letIn()
  await vi.advanceTimersByTimeAsync(500)
  expect(startLinux).toHaveBeenCalledTimes(1)
  await vi.advanceTimersByTimeAsync(1000)
  expect(startLinux).toHaveBeenCalledTimes(2)
  expect(mute.end).toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(5000)
  expect(startLinux).toHaveBeenCalledTimes(3)
  await vi.advanceTimersByTimeAsync(5 * minute)
  expect(startLinux).toHaveBeenCalledTimes(3)
  expect(good.end).not.toHaveBeenCalled()
  // The page says why, once it is no matter of a moment, until it is there.
  expect(said).toEqual([
    undefined,
    expect.stringMatching(
      /^The shell didn't start: the shell has stopped\. It is tried again by itself\./,
    ),
    undefined,
  ])
  // It stops by itself, and is begun once more.
  good.over.resolve("panic")
  await vi.advanceTimersByTimeAsync(5000)
  expect(startLinux).toHaveBeenCalledTimes(4)
  localStorage.clear()
  vi.doUnmock("./boot.ts")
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

test("what came of it is said once it is on the disk, an error as well", async () => {
  const said: any[] = []
  vi.spyOn(Socket.prototype, "send").mockImplementation(
    ((text: string) => void said.push(JSON.parse(text))) as never,
  )
  const settles: Array<() => void> = []
  const linux = {
    ...aLinux(async () => ({
      ...answers(),
      call: async (method: string) => {
        // herdr-core has forgotten it by the time that it says what came of it.
        if (method === "terminal.kill")
          throw Object.assign(new Error("no terminal t1"), { kind: "not_found" })
        return answers().call(method)
      },
    })),
    settle: () => new Promise<void>((done) => void settles.push(done)),
  }
  vi.doMock("./boot.ts", () => ({ startLinux: async () => linux }))
  const { setSaid } = await import("../machines/machines.ts")
  const { offerShell } = await import("./shell.ts")
  setSaid(["GET shell"])
  offerShell()
  await vi.advanceTimersByTimeAsync(10)
  const [socket] = Socket.all
  socket!.letIn()
  const asks = async (id: string, method: string) => {
    const data = JSON.stringify({ id, method, params: { terminal: "t1" } })
    socket!.dispatchEvent(new MessageEvent("message", { data }))
    await vi.advanceTimersByTimeAsync(100)
    return said.find((one) => one.id === id)
  }
  expect(await asks("a", "terminal.kill")).toBeUndefined()
  settles.pop()!()
  await vi.advanceTimersByTimeAsync(10)
  expect(said.find((one) => one.id === "a").error.kind).toBe("not_found")
  expect(await asks("b", "terminal.keys")).toBeUndefined()
  settles.pop()!()
  await vi.advanceTimersByTimeAsync(10)
  expect(said.find((one) => one.id === "b").result).toBeDefined()
  // What only looks has nothing to wait for.
  expect((await asks("c", "terminal.get")).result).toBeDefined()
  expect(settles).toEqual([])
  linux.end()
})
