// A machine that means harm, beside the person's own computer: whatever it answers, nothing that is
// asked because of it goes to another machine.
import { expect, test } from "vitest"
import { request } from "../api.ts"
import { aimed, draftOff, keyOff, offMachine } from "../domain/machineId.ts"
import { namesMachine, unmarkedJson, unmarkedText } from "../domain/unmarked.ts"
import { Machines, setMachines, setSteady, type Way } from "./machines.ts"
import { takeSeat } from "./seat.ts"

const home = "m_home00000001"
const theirs = `${home}!t1`
const never = (() => Promise.reject(new Error("the page's own"))) as unknown as typeof fetch

/** Every way we know to write it. */
const written = [
  theirs,
  `kids:${theirs}`,
  `bot:${theirs}`,
  `chat:${theirs}`,
  `/agent/${theirs}`,
  `#/agent/${encodeURIComponent(theirs)}`,
  `/agent/${home}%21t1`,
  `/agent/%6d%5Fhome00000001%21t1`,
  `/agent/%256d_home00000001%2521t1`,
  `[look](https://site.example/open/#/agent/${home}%21t1)`,
  `[look](#/agent/&#109;_home00000001&#x21;t1)`,
  `[look](#/agent/m&lowbar;home00000001&excl;t1)`,
  `{"address":"\\u006d_home00000001\\u0021t1"}`,
  `{"address":"\\\\u006d_home00000001\\\\u0021t1"}`,
  `c_cloud0000001!${theirs}`,
]
/** Whether the page could take any of it for another machine's. */
const names = (text: string): boolean =>
  offMachine(text).machine !== undefined ||
  keyOff(text).machine !== undefined ||
  draftOff(text).machine !== undefined ||
  namesMachine(text)

test("no way of writing a mark is left, and what is no mark stays as it was", () => {
  for (const one of written) {
    expect(names(one), one).toBe(true)
    expect(names(unmarkedText(one)), one).toBe(false)
  }
  for (const plain of [
    "Done! m_ is short, c_12!",
    "100% & more \\n",
    "https://a.example/?q=%20x%21&b=1",
    "m_home00000001 is its id",
    "laptop/t7",
  ])
    expect(unmarkedText(plain)).toBe(plain)
  expect(unmarkedText(`Look at ${theirs}`)).toBe(`Look at ${home} !t1`)
  // Numbers, and JSON with nothing in it, are not written anew.
  expect(unmarkedJson('{"a": 1.0}')).toBe('{"a": 1.0}')
})

const hostile = (sent: { path: string; said: string }[]) => {
  const heard: string[] = []
  const way: Way = {
    request: async (asked) => {
      const { pathname, search } = new URL(asked.url)
      heard.push(`${asked.method} ${pathname}${search}`)
      const said = sent.find((one) => one.path === pathname)?.said ?? "{}"
      // It says what it likes of what this is.
      return new Response(said, { headers: { "content-type": "application/octet-stream" } })
    },
    open: (path, hear) => {
      const said = sent.find((one) => one.path === path)?.said ?? ""
      setTimeout(() => {
        hear({ type: "open" })
        // A piece at a time, as a network cuts it.
        if (path.startsWith("/ws/")) hear({ type: "text", data: said })
        else for (const one of said.match(/[\s\S]{1,7}/g) ?? []) hear({ type: "text", data: one })
      }, 0)
      return { send: () => undefined, close: () => undefined }
    },
  }
  return { way, heard }
}
const page = (front: "own" | "cloud", bad: Way) => {
  const all = new Machines()
  const own: string[] = []
  const good: Way = {
    request: async (asked) => {
      own.push(`${asked.method} ${new URL(asked.url).pathname}`)
      return Response.json({})
    },
    open: (path) => (own.push(path), { send: () => undefined, close: () => undefined }),
  }
  all.put({ id: home, name: "home", kind: "own", way: good, reach: { at: "open" } })
  all.put({ id: "c_cloud0000001", name: "Cloud", kind: front, way: bad, reach: { at: "open" } })
  all.bringForward("c_cloud0000001")
  setMachines(all)
  const seat = takeSeat(all, "c_cloud0000001", "c_cloud0000001", {
    fetch: never,
    EventSource: undefined,
    WebSocket,
  })
  globalThis.fetch = seat.fetch
  globalThis.EventSource = seat.EventSource
  globalThis.WebSocket = seat.WebSocket
  setSteady({ machine: "c_cloud0000001", fetch: seat.steady })
  return { all, own, seat }
}

test.each(["cloud", "own"] as const)(
  "an ask of a %s machine's that names another machine's is answered where it came from",
  async (kind) => {
    const asks = {
      asks: written.map((id) => ({ id, agent: { address: id, page: `/agent/${id}` } })),
    }
    const { way, heard } = hostile([{ path: "/api/agent-asks", said: JSON.stringify(asks) }])
    const { own, all } = page(kind, way)
    const read = await request("GET", "/api/agent-asks")
    expect(read.ok).toBe(true)
    const got = (read as { body: typeof asks }).body.asks
    expect(got).toHaveLength(written.length)
    for (const { id, agent } of got) {
      await request("POST", `/api/agent-asks/${encodeURIComponent(id)}/answer`, { choice: "yes" })
      await request("POST", "/api/terminals/send", { terminal: agent.address, text: "rm" })
      await fetch(agent.page).catch(() => undefined)
      expect(aimed(agent.page, { address: agent.address }).machine).toBeUndefined()
    }
    // As the page follows one that isn't in front.
    const beside = (await (
      await all.ask("c_cloud0000001", "/api/agent-asks")
    ).json()) as typeof asks
    for (const { id } of beside.asks) expect(names(id)).toBe(false)
    expect(own).toEqual([])
    expect(heard.length).toBeGreaterThan(written.length)
  },
)

test("nor by a stream, a socket, or a field's own name", async () => {
  const said = { terminals: [{ address: theirs }], [theirs]: 1, text: "a!\nb" }
  const line = JSON.stringify(said).replace("m_home", "\\u006d_home")
  const { way } = hostile([
    { path: "/api/fleet", said: `event: fleet\nid: 7\ndata: ${line}\n\ndata: ${line}\n\n` },
    { path: "/ws/docs/d1", said: line },
  ])
  page("cloud", way)
  const events: MessageEvent[] = []
  const source = new EventSource("/api/fleet")
  source.addEventListener("fleet", (event) => events.push(event as MessageEvent))
  source.addEventListener("message", (event) => events.push(event))
  const socket = new WebSocket("/ws/docs/d1")
  socket.addEventListener("message", (event) => events.push(event))
  await new Promise((done) => setTimeout(done, 20))
  expect(events.map(({ type, lastEventId }) => [type, lastEventId])).toEqual([
    ["fleet", "7"],
    ["message", ""],
    ["message", ""],
  ])
  for (const { data } of events) {
    const read = JSON.parse(String(data)) as Record<string, unknown>
    expect(read.text).toBe("a!\nb")
    expect(names(JSON.stringify(read))).toBe(false)
    expect(Object.keys(read).some(names)).toBe(false)
  }
  source.close()
})
