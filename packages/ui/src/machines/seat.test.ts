// What an app began on its machine ends there: nothing of it reaches the one that comes after.
import { expect, test } from "vitest"
import { uploadPasteWithProgress } from "../terminal/clipboard.ts"
import { Machines, setMachines, setSteady, type Way } from "./machines.ts"
import { takeSeat } from "./seat.ts"

const settle = () => new Promise((done) => setTimeout(done, 5))
const never = (() => Promise.reject(new Error("the page's own"))) as unknown as typeof fetch
const native = { fetch: never, EventSource: undefined, WebSocket }

const machine = (answer: (request: Request) => Promise<Response> | Response) => {
  const heard: string[] = []
  const way: Way = {
    open: (path) => (heard.push(path), { send: () => undefined, close: () => undefined }),
    request: async (request) => {
      heard.push(`${request.method} ${new URL(request.url).pathname}`)
      return answer(request)
    },
  }
  return { way, heard }
}

const page = (a: Way, b: Way) => {
  const all = new Machines()
  all.put({ id: "m_aaaaaaaa", name: "a", kind: "own", way: a, reach: { at: "open" } })
  all.put({ id: "m_bbbbbbbb", name: "b", kind: "own", way: b, reach: { at: "open" } })
  all.bringForward("m_aaaaaaaa")
  setMachines(all)
  const sit = (id: string) => {
    const seat = takeSeat(all, id, "m_aaaaaaaa", native)
    globalThis.fetch = seat.fetch
    setSteady({ machine: id, fetch: seat.steady })
    return seat
  }
  return { all, sit }
}

test("a read that ends after its app is over tells nobody, so no next step is another machine's", async () => {
  let answer = () => {}
  const a = machine(async () => {
    await new Promise<void>((done) => (answer = done))
    return Response.json({})
  })
  const b = machine(() => Response.json({}))
  const { sit } = page(a.way, b.way)
  const first = sit("m_aaaaaaaa")
  void (async () => {
    await (await fetch("/api/terminals/t7/transcript")).json()
    await fetch("/api/terminals/t7/send", { method: "POST" })
  })()
  await settle()
  first.end()
  sit("m_bbbbbbbb")
  answer()
  await settle()
  expect(a.heard).toEqual(["GET /api/terminals/t7/transcript"])
  expect(b.heard).toEqual([])
})

test("an upload goes to its end on the machine it began on, and one for another machine goes there", async () => {
  let more = () => {}
  const paste = async (request: Request) => {
    const { pathname } = new URL(request.url)
    if (pathname.endsWith("/finish")) return Response.json({ path: "/tmp/one" })
    if (request.method === "PUT") {
      await new Promise<void>((done) => (more = done))
      return Response.json({ received: 3 })
    }
    return Response.json({ id: "u1", part: 100 }, { status: 201 })
  }
  ;(globalThis as { __throneLinked?: boolean }).__throneLinked = true
  const [a, b] = [machine(paste), machine(paste)]
  const { sit } = page(a.way, b.way)
  const file = () => new File(["abc"], "a.txt")
  const first = sit("m_aaaaaaaa")
  const mine = uploadPasteWithProgress(file(), "", () => {})
  await settle()
  first.end()
  sit("m_bbbbbbbb")
  more()
  expect(await mine).toBe("/tmp/one")
  expect(a.heard).toHaveLength(3)
  expect(b.heard).toEqual([])

  // B's own, while A is in front.
  sit("m_aaaaaaaa")
  const other = uploadPasteWithProgress(file(), "m_bbbbbbbb!", () => {})
  await settle()
  more()
  await other
  expect(b.heard).toHaveLength(3)
  expect(a.heard).toHaveLength(3)
  Reflect.deleteProperty(globalThis, "__throneLinked")
})

test("a call of the page's own ends though its app is over: the links of the desktop app run on it", async () => {
  const a = machine(() => Response.json({}))
  const { all } = page(a.way, a.way)
  let answer = () => {}
  const seat = takeSeat(all, "m_aaaaaaaa", "m_aaaaaaaa", {
    ...native,
    fetch: (async () => {
      await new Promise<void>((done) => (answer = done))
      return new Response("sent")
    }) as unknown as typeof fetch,
  })
  const sent = seat.fetch("ipc://localhost/link_send")
  await settle()
  seat.end()
  answer()
  expect(await (await sent).text()).toBe("sent")
})

test("with the machine that keeps the look away, its stream is one that was lost, and no fault", async () => {
  const [a, b] = [machine(() => Response.json({})), machine(() => Response.json({}))]
  const { all } = page(a.way, b.way)
  all.reached("m_aaaaaaaa", { at: "offline", since: null })
  const seat = takeSeat(all, "m_bbbbbbbb", "m_aaaaaaaa", native)
  const stream = new seat.EventSource("/api/themes/stream")
  const lost = await new Promise((done) => stream.addEventListener("error", () => done(true)))
  stream.close()
  expect(lost).toBe(true)
  await expect(seat.fetch("/api/appearance")).rejects.toThrow(/away/)
  expect([...a.heard, ...b.heard]).toEqual([])
})
