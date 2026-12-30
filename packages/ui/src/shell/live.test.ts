import { afterEach, beforeEach, expect, test, vi } from "vitest"

/** A server that says what it is let: over sockets, over streams of their own, or over neither. */
class Wire {
  sockets: FakeSocket[] = []
  streams: FakeStream[] = []
  takes = { sockets: true, streams: true }
}
let wire: Wire

class FakeSocket extends EventTarget {
  sent: Array<Record<string, unknown>> = []
  open = false
  constructor(readonly url: string) {
    super()
    wire.sockets.push(this)
    setTimeout(() => {
      if (!wire.takes.sockets) return this.end()
      this.open = true
      this.dispatchEvent(new Event("open"))
    }, 10)
  }
  send(text: string) {
    this.sent.push(JSON.parse(text) as Record<string, unknown>)
  }
  says(text: string) {
    this.dispatchEvent(new MessageEvent("message", { data: text }))
  }
  end() {
    this.open = false
    this.dispatchEvent(new CloseEvent("close"))
  }
  close() {
    this.open = false
  }
}
class FakeStream extends EventTarget {
  static readonly CLOSED = 2
  readyState = 0
  onopen: (() => void) | null = null
  onerror: (() => void) | null = null
  readonly url: string
  constructor(at: string | URL) {
    super()
    this.url = String(at)
    wire.streams.push(this)
    setTimeout(() => (wire.takes.streams ? this.begin() : this.lost()), 10)
  }
  begin() {
    this.readyState = 1
    this.onopen?.()
  }
  says(data: string, lastEventId = "") {
    this.dispatchEvent(new MessageEvent("message", { data, lastEventId }))
  }
  lost(refused = false) {
    this.readyState = refused ? 2 : 0
    this.onerror?.()
  }
  close() {
    this.readyState = 2
  }
}
const live = () => wire.streams.filter((one) => one.readyState !== 2)

let liveStream: (path: string) => EventSource
let protocol = "http/1.1"
beforeEach(async () => {
  vi.useFakeTimers()
  vi.resetModules()
  wire = new Wire()
  protocol = "http/1.1"
  vi.stubGlobal("WebSocket", FakeSocket)
  vi.stubGlobal("EventSource", FakeStream)
  vi.spyOn(performance, "getEntriesByType").mockImplementation(
    () => [{ nextHopProtocol: protocol }] as unknown as PerformanceEntryList,
  )
  ;({ liveStream } = await import("./live.ts"))
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})
const heard = (source: EventSource) => {
  const all: string[] = []
  // Not by `on…`: this DOM's EventTarget calls those itself, which a browser's doesn't.
  source.addEventListener("message", ({ data }) => all.push(data as string))
  source.addEventListener("error", () => all.push(`lost ${source.readyState}`))
  return all
}

test("all of a page's streams go over one socket, each whole however it is cut", async () => {
  const fleet = heard(liveStream("/api/fleet"))
  const chat = liveStream("/api/chat/stream")
  const asks: string[] = []
  chat.addEventListener("ask", (event) => asks.push((event as MessageEvent<string>).data))
  // Each is the browser's own at first, so that nothing is missed while the socket opens.
  expect(live()).toHaveLength(2)
  await vi.advanceTimersByTimeAsync(20)
  expect(wire.sockets).toHaveLength(1)
  const [socket] = wire.sockets
  expect(socket!.sent).toEqual([
    { open: "fleet", id: 1 },
    { open: "chat", id: 2 },
  ])
  for (const said of [
    "1+",
    "2+",
    "1:data: o",
    "2:id: 7\nevent: ask\nda",
    "1:ne\n\n",
    "2:ta: hers\n\n",
  ])
    socket!.says(said)
  expect([fleet, asks]).toEqual([["one"], ["hers"]])
  expect(live()).toHaveLength(0)
  // Lost, both begin as an EventSource would: from the last id, where there was one.
  socket!.end()
  expect(live().map((one) => new URL(one.url).search)).toEqual(["", "?last_event_id=7"])
  await vi.advanceTimersByTimeAsync(600)
  expect(wire.sockets[1]!.sent).toEqual([
    { open: "fleet", id: 1 },
    { open: "chat", id: 2, last: "7" },
  ])
  expect(fleet).toEqual(["one", "lost 0"])
  chat.close()
  expect(wire.sockets[1]!.sent.at(-1)).toEqual({ shut: 2 })
})

test("a stream that ends is asked for again, and one that is refused is over", async () => {
  const opened = heard(liveStream("/api/files/opened"))
  const themes = liveStream("/api/themes/stream")
  const said = heard(themes)
  await vi.advanceTimersByTimeAsync(20)
  const [socket] = wire.sockets
  socket!.says("1+")
  socket!.says("1-200")
  socket!.says("2-404")
  expect([opened, said]).toEqual([["lost 0"], ["lost 2"]])
  await vi.advanceTimersByTimeAsync(2100)
  expect(socket!.sent.slice(2)).toEqual([{ open: "opened", id: 1 }])
})

test("where no socket gets through the streams are the browser's own, until one does", async () => {
  wire.takes.sockets = false
  const chat = liveStream("/api/chat/stream")
  const said = heard(chat)
  const fleet = heard(liveStream("/api/fleet"))
  await vi.advanceTimersByTimeAsync(30)
  expect(live().map((one) => new URL(one.url).pathname)).toEqual(["/api/chat/stream", "/api/fleet"])
  live()[0]!.says("one", "4")
  live()[1]!.says("state")
  // One that comes later is as the others are.
  heard(liveStream("/api/themes/stream"))
  await vi.advanceTimersByTimeAsync(30)
  expect(live()).toHaveLength(3)
  // It is tried now and then, and less and less.
  await vi.advanceTimersByTimeAsync(60_000)
  expect(wire.sockets.length).toBeGreaterThan(2)
  expect(wire.sockets.length).toBeLessThan(7)
  wire.takes.sockets = true
  while (!wire.sockets.at(-1)!.open) await vi.advanceTimersByTimeAsync(1000)
  const socket = wire.sockets.at(-1)!
  expect(socket.sent[0]).toEqual({ open: "chat", id: 1, last: "4" })
  // The browser's own goes only once the other has begun.
  live()[1]!.says("still")
  expect(live()).toHaveLength(3)
  for (const id of [1, 2, 3]) socket.says(`${id}+`)
  expect(live()).toHaveLength(0)
  socket.says("2:data: now\n\n")
  expect([said, fleet]).toEqual([["one"], ["state", "still", "now"]])
})

test("a socket that never says whether it opens keeps nothing from the page", async () => {
  class Silent extends EventTarget {
    constructor() {
      super()
      wire.sockets.push(this as unknown as FakeSocket)
    }
    close() {}
  }
  vi.stubGlobal("WebSocket", Silent)
  const opened = heard(liveStream("/api/files/opened"))
  await vi.advanceTimersByTimeAsync(20)
  live()[0]!.says("a page")
  await vi.advanceTimersByTimeAsync(60_000)
  live()[0]!.says("another")
  expect(opened).toEqual(["a page", "another"])
  expect(wire.streams).toHaveLength(1)
  expect(wire.sockets.length).toBeGreaterThan(1)
})

test("a server that is away for a while is on the socket again soon after it is back", async () => {
  const fleet = heard(liveStream("/api/fleet"))
  await vi.advanceTimersByTimeAsync(20)
  wire.sockets[0]!.says("1+")
  wire.takes = { sockets: false, streams: false }
  wire.sockets[0]!.end()
  await vi.advanceTimersByTimeAsync(10 * 60_000)
  wire.takes = { sockets: true, streams: true }
  await vi.advanceTimersByTimeAsync(3000)
  const socket = wire.sockets.at(-1)!
  expect(socket.sent).toEqual([{ open: "fleet", id: 1 }])
  socket.says("1+")
  expect(live()).toHaveLength(0)
  socket.says("1:data: back\n\n")
  expect(fleet.at(-1)).toBe("back")
})

const asks = (n: number) => wire.sockets[n]!.sent.flatMap((one) => ("open" in one ? [one.id] : []))

test("a socket that opens and passes nothing is as good as none, whatever is lost meanwhile", async () => {
  const fleet = heard(liveStream("/api/fleet"))
  await vi.advanceTimersByTimeAsync(20)
  expect(asks(0)).toEqual([1])
  // The server starts again: the browser's own is lost, and is asked for again beside the dead socket.
  live()[0]!.lost()
  await vi.advanceTimersByTimeAsync(2100)
  live()[0]!.says("back")
  // So is one that is opened anew, as the chat's is within the hour.
  const chat = heard(liveStream("/api/chat/stream"))
  await vi.advanceTimersByTimeAsync(20)
  live()[1]!.says("hello")
  expect([fleet, chat]).toEqual([["lost 0", "back"], ["hello"]])
  // It is given up, and tried less and less.
  await vi.advanceTimersByTimeAsync(10 * 60_000)
  expect(wire.sockets.length).toBeGreaterThan(3)
  expect(wire.sockets.length).toBeLessThan(12)
  live()[0]!.says("still")
  expect(fleet.at(-1)).toBe("still")
  expect(live()).toHaveLength(2)
})

test("a socket that is let in and closed at once is tried less and less", async () => {
  const fleet = heard(liveStream("/api/fleet"))
  for (let at = 0; at < 10 * 60_000; at += 100) {
    await vi.advanceTimersByTimeAsync(100)
    for (const one of wire.sockets) if (one.open) one.end()
  }
  expect(wire.sockets.length).toBeLessThan(12)
  live()[0]!.says("heard")
  expect(fleet).toEqual(["heard"])
})

test("a socket that has gone quiet is gone, though nobody said so, and a sleeping page's isn't", async () => {
  const fleet = heard(liveStream("/api/fleet"))
  await vi.advanceTimersByTimeAsync(20)
  const [first] = wire.sockets
  first!.says("1+")
  for (let n = 0; n < 10; n++) {
    first!.says("1:: beat\n\n")
    await vi.advanceTimersByTimeAsync(8000)
  }
  expect(wire.sockets).toHaveLength(1)
  // Asleep for an hour, with what came waiting: read a moment after it wakes.
  vi.setSystemTime(Date.now() + 3_600_000)
  await vi.advanceTimersByTimeAsync(11_000)
  first!.says("1:data: waited\n\n")
  await vi.advanceTimersByTimeAsync(5000)
  expect(wire.sockets).toHaveLength(1)
  // And then nothing at all.
  await vi.advanceTimersByTimeAsync(50_000)
  expect(wire.sockets.length).toBeGreaterThan(1)
  expect(fleet).toEqual(["waited", "lost 0"])
})

test("without the fleet's stream quiet says nothing", async () => {
  liveStream("/api/files/opened")
  await vi.advanceTimersByTimeAsync(20)
  wire.sockets[0]!.says("1+")
  await vi.advanceTimersByTimeAsync(10 * 60_000)
  expect(wire.sockets).toHaveLength(1)
})

test("a stream is asked for once of each socket, also where one was lost just as it had ended", async () => {
  liveStream("/api/fleet")
  liveStream("/api/chat/stream")
  await vi.advanceTimersByTimeAsync(20)
  for (const said of ["1+", "2+", "2-200"]) wire.sockets[0]!.says(said)
  await vi.advanceTimersByTimeAsync(1000)
  wire.sockets[0]!.end()
  await vi.advanceTimersByTimeAsync(600)
  wire.sockets[1]!.says("1+")
  wire.sockets[1]!.says("2+")
  await vi.advanceTimersByTimeAsync(5000)
  expect(asks(1)).toEqual([1, 2])
})

test("one whose own answer is slow takes nothing from the others", async () => {
  liveStream("/api/fleet")
  liveStream("/api/chat/stream")
  await vi.advanceTimersByTimeAsync(20)
  wire.sockets[0]!.says("1+")
  for (let n = 0; n < 4; n++) {
    await vi.advanceTimersByTimeAsync(8000)
    wire.sockets[0]!.says("1:: beat\n\n")
  }
  expect(wire.sockets).toHaveLength(1)
  expect(live()).toHaveLength(1)
  wire.sockets[0]!.says("2+")
  expect(live()).toHaveLength(0)
})

test("over HTTP/2 each stream is the browser's own, and so it is where something stands in for it", async () => {
  protocol = "h2"
  liveStream("/api/fleet")
  protocol = "http/1.1"
  class Seat extends FakeStream {}
  vi.stubGlobal("EventSource", Seat)
  expect(liveStream("/api/fleet")).toBeInstanceOf(Seat)
  await vi.advanceTimersByTimeAsync(20)
  expect([wire.sockets.length, wire.streams.length]).toEqual([0, 2])
})
