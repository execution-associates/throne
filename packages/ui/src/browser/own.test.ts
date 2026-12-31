// The page between an agent in the cloud and Throne's extension: that it stays there, and does nothing late.
import { afterEach, beforeEach, expect, it, vi } from "vitest"

// Each test loads the page's modules anew, which takes a busy machine longer than the usual 5 s.
vi.setConfig({ testTimeout: 30_000 })

class Socket extends EventTarget {
  static readonly OPEN = 1
  static all: Socket[] = []
  readyState = 1
  sent: string[] = []
  readonly url: string
  constructor(url: string | URL) {
    super()
    this.url = String(url)
    Socket.all.push(this)
  }
  send(text: string) {
    this.sent.push(text)
  }
  close() {
    this.readyState = 3
    this.dispatchEvent(new Event("close"))
  }
}
/** An answer read at once: a real one's body takes turns of the event loop, which the timers here don't wait for. */
const says = (status: number, body?: object) =>
  ({ ok: status < 400, status, json: async () => body }) as Response
/** What the site answers for each path. */
let answers: Record<string, () => Response>
let asked: any[]
beforeEach(() => {
  vi.useFakeTimers()
  vi.resetModules()
  Socket.all = []
  asked = []
  answers = {
    "/api/own-chrome": () => says(200, { id: "ext", machine: "m1" }),
    "/api/me": () => says(200, { user: { email: "ann@example.org" } }),
  }
  vi.stubGlobal("WebSocket", Socket)
  vi.stubGlobal("fetch", async (path: string) => (answers[path] ?? (() => says(404)))())
  vi.stubGlobal("chrome", {
    runtime: {
      sendMessage: (_: string, message: any, done: (answer: unknown) => void) => {
        asked.push(message)
        done({ value: message.do === "hello" ? { connected: true, on: true } : { says: "done" } })
      },
    },
  })
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})
const begins = async () => {
  const { setSaid } = await import("../machines/machines.ts")
  setSaid(["GET own-chrome"])
  const { offerChrome } = await import("./own.ts")
  offerChrome()
  await vi.advanceTimersByTimeAsync(100)
  const [socket] = Socket.all
  socket!.dispatchEvent(new Event("open"))
  return socket!
}
const hears = async (socket: Socket, id: string, what: object) => {
  socket.dispatchEvent(new MessageEvent("message", { data: JSON.stringify({ id, asked: what }) }))
  await vi.advanceTimersByTimeAsync(10)
}

it("comes back after the site was gone for a while", async () => {
  const first = await begins()
  expect(first.url).toContain("machine=m1")
  answers["/api/own-chrome"] = () => says(502)
  first.close()
  await vi.advanceTimersByTimeAsync(5000)
  answers["/api/own-chrome"] = () => says(200, { id: "ext", machine: "m1" })
  await vi.advanceTimersByTimeAsync(60_000)
  expect(Socket.all.length).toBeGreaterThan(1)
  // Signed out, nothing is kept open, and signed in again it is there.
  Socket.all.at(-1)!.dispatchEvent(new Event("open"))
  answers["/api/own-chrome"] = () => says(401)
  Socket.all.at(-1)!.close()
  const had = Socket.all.length
  await vi.advanceTimersByTimeAsync(60_000)
  expect(Socket.all).toHaveLength(had)
  answers["/api/own-chrome"] = () => says(200, { id: "ext", machine: "m1" })
  await vi.advanceTimersByTimeAsync(60_000)
  expect(Socket.all).toHaveLength(had + 1)
})

it("does what is still waited for, and nothing that a sleeping computer hears too late", async () => {
  const socket = await begins()
  answers["/api/own-chrome/waits/1"] = () => says(200, { waits: true })
  answers["/api/own-chrome/waits/2"] = () => says(200, { waits: false })
  await hears(socket, "1", { do: "press", ref: 1 })
  await hears(socket, "2", { do: "press", ref: 2 })
  // Nor where that can't be asked.
  await hears(socket, "3", { do: "type", ref: 3 })
  expect(asked.filter((one) => one.do !== "hello").map((one) => one.ref)).toEqual([1])
  expect(socket.sent.map((one) => JSON.parse(one).id)).toEqual(["1"])
})

it("links to the site's installation page when the extension is missing", async () => {
  const { setSaid } = await import("../machines/machines.ts")
  setSaid(["GET own-chrome"])
  vi.stubGlobal("chrome", {})
  const { ownChrome } = await import("./own.ts")
  expect(await ownChrome()).toEqual({ stands: "missing", get: "/extension" })
})
