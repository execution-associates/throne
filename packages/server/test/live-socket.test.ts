import { afterEach, expect, test } from "bun:test"
import { connect } from "node:net"
import { liveSocketData, type LiveSocketData, liveSockets } from "../src/live-socket.ts"

const until = async (what: string, so: () => boolean) => {
  for (const over = Date.now() + 10_000; Date.now() < over; await Bun.sleep(5)) if (so()) return
  throw new Error(`timed out waiting for ${what}`)
}

/** What was asked of throne's routes, by whom, and what each answers. */
const asked: Array<{
  path: string
  accept: string | null
  last: string | null
  signal: AbortSignal
}> = []
let answers: (path: string) => Response = () => new Response("no", { status: 404 })
/** How long a socket has, for the test of its end. */
let lasts: number | undefined
const server = Bun.serve<LiveSocketData>({
  hostname: "127.0.0.1",
  port: 0,
  fetch: (request, bun) =>
    bun.upgrade(request, {
      data: liveSocketData(
        async (one) => {
          const { pathname: path } = new URL(one.url)
          const { headers, signal } = one
          asked.push({
            path,
            accept: headers.get("accept"),
            last: headers.get("last-event-id"),
            signal,
          })
          return answers(path)
        },
        lasts === undefined ? undefined : Date.now() + lasts,
      ),
    })
      ? undefined
      : new Response(null, { status: 400 }),
  websocket: {
    open: (ws) => liveSockets.open(ws),
    message: (ws, message) => liveSockets.message(ws, message),
    close: (ws) => liveSockets.close(ws),
  },
})
afterEach(() => void asked.splice(0))

const open = async () => {
  const socket = new WebSocket(`ws://127.0.0.1:${server.port}`)
  const said: string[] = []
  let code: number | undefined
  socket.addEventListener("message", ({ data }) => said.push(String(data)))
  socket.addEventListener("close", (event) => (code = event.code))
  await until("the socket", () => socket.readyState === 1)
  return {
    said,
    code: () => code,
    say: (what: unknown) => socket.send(typeof what === "string" ? what : JSON.stringify(what)),
    close: () => socket.close(),
  }
}
/** A stream that says what it is told to, and hears when nobody reads it. */
const stream = () => {
  let into!: ReadableStreamDefaultController<Uint8Array>
  let left = false
  const body = new ReadableStream<Uint8Array>({
    start: (controller) => void (into = controller),
    cancel: () => void (left = true),
  })
  const bytes = new TextEncoder()
  return {
    answer: () => new Response(body, { headers: { "content-type": "text/event-stream" } }),
    say: (text: string | Uint8Array) =>
      into.enqueue(typeof text === "string" ? bytes.encode(text) : text),
    end: () => into.close(),
    left: () => left,
  }
}

test("each of the four goes by its name, begins from its last id, and ends as it does by itself", async () => {
  const all = new Map<string, ReturnType<typeof stream>>()
  answers = (path) => {
    all.set(path, stream())
    return all.get(path)!.answer()
  }
  const page = await open()
  for (const [id, name] of ["fleet", "opened", "themes", "chat"].entries())
    page.say({ open: name, id, ...(name === "chat" ? { last: "41" } : {}) })
  await until("all four", () => page.said.length === 4)
  expect(page.said.toSorted()).toEqual(["0+", "1+", "2+", "3+"])
  expect(asked.map(({ path, accept, last }) => [path, accept, last])).toEqual([
    ["/api/fleet", "text/event-stream", null],
    ["/api/files/opened", "text/event-stream", null],
    ["/api/themes/stream", "text/event-stream", null],
    ["/api/chat/stream", "text/event-stream", "41"],
  ])
  // A letter that comes in two parts is whole.
  const [a, b] = [
    new TextEncoder().encode("data: h\u00f6").slice(0, 8),
    new TextEncoder().encode("\u00f6\n\n").slice(1),
  ]
  all.get("/api/fleet")!.say(a)
  all.get("/api/fleet")!.say(b)
  await until("its text", () => page.said.slice(4).join("").includes("\n\n"))
  expect(
    page.said
      .slice(4)
      .map((one) => one.slice(2))
      .join(""),
  ).toBe("data: h\u00f6\n\n")
  all.get("/api/chat/stream")!.end()
  await until("its end", () => page.said.includes("3-200"))
  page.say({ shut: 1 })
  await until("one let go", () => all.get("/api/files/opened")!.left())
  // The page goes: nothing is read for it any more.
  page.close()
  await until(
    "all let go",
    () => all.get("/api/fleet")!.left() && all.get("/api/themes/stream")!.left(),
  )
})

test("nothing but those four is asked for, whatever the page says", async () => {
  answers = () => stream().answer()
  for (const what of [
    { open: "/api/fleet", id: 1 },
    { open: "../secrets", id: 1 },
    { open: "/api/secrets/values", id: 1 },
    { open: "toString", id: 1 },
    { open: "__proto__", id: 1 },
    { open: "fleet?x=1", id: 1 },
    { open: ["fleet"], id: 1 },
    { open: "fleet", id: "1" },
    { open: "chat", id: 1, last: "4\r\nauthorization: Bearer x" },
    { open: "chat", id: 1, last: "9".repeat(65) },
    { path: "/api/fleet", id: 1 },
    `{"open":"fleet","id":1,"x":"${"y".repeat(200)}"}`,
    "not json",
    "null",
  ]) {
    const page = await open()
    page.say(what)
    await until(`${JSON.stringify(what)} refused`, () => page.code() !== undefined)
    expect([page.code(), page.said, asked]).toEqual([1008, [], []])
  }
  // Nor more of them than a page needs, or one under a number that is taken.
  const page = await open()
  for (let id = 0; id < 9; id++) page.say({ open: "fleet", id })
  await until("too many", () => page.code() === 1008)
  expect(asked).toHaveLength(8)
  await until("all let go", () => asked.every((one) => one.signal.aborted))
})

test("one that is refused is said to be, and the others go on", async () => {
  answers = (path) =>
    path === "/api/fleet" ? stream().answer() : new Response("not here", { status: 404 })
  const page = await open()
  page.say({ open: "chat", id: 1 })
  page.say({ open: "fleet", id: 2 })
  await until("both", () => page.said.length === 2)
  expect(page.said.toSorted()).toEqual(["1-404", "2+"])
  page.close()
})

test("it ends when it has to be asked for again, with all that it carried", async () => {
  const told = stream()
  answers = () => told.answer()
  lasts = 300
  const page = await open()
  lasts = undefined
  page.say({ open: "fleet", id: 1 })
  await until("the stream", () => page.said.length === 1)
  await until("its end", () => page.code() !== undefined)
  expect(page.code()).toBe(1000)
  await until("the stream let go", told.left)
})

test("a page that reads nothing is let go, before much is held for it", async () => {
  const told = stream()
  answers = () => told.answer()
  const socket = connect(server.port!, "127.0.0.1")
  let closed = false
  socket.on("close", () => (closed = true)).on("error", () => {})
  socket.write(
    `GET / HTTP/1.1\r\nHost: 127.0.0.1\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: ${btoa("0123456789abcdef")}\r\n\r\n`,
  )
  await new Promise((done) => socket.once("data", done))
  socket.pause()
  // {"open":"fleet","id":1}, as a browser sends it: masked, here with nothing.
  const words = Buffer.from('{"open":"fleet","id":1}')
  socket.write(Buffer.concat([Buffer.from([0x81, 0x80 | words.length, 0, 0, 0, 0]), words]))
  await until("the stream", () => asked.length === 1)
  const part = new Uint8Array(256 * 1024).fill(97)
  let sent = 0
  while (!told.left() && sent < 200) {
    told.say(part)
    sent++
    await Bun.sleep(1)
  }
  // Eight megabytes here, and what the two ends' own buffers take.
  expect(told.left()).toBe(true)
  expect(sent * part.length).toBeLessThan(32 * 1024 * 1024)
  socket.resume()
  await until("its end", () => closed)
})
