// The page's end of a session, against a machine's end made of the same channel: what happens to
// what was asked when the link goes, which the journeys cannot time.
import { type Control, Mux } from "@throne/link/mux"
import { afterEach, expect, test, vi } from "vitest"
import { offline } from "./gate.ts"
import { Link, type LinkState, Lost, type OpenSession } from "./wire.ts"

afterEach(() => vi.useRealTimers())

const settle = () => new Promise((resolve) => setTimeout(resolve, 0))
const until = async (check: () => boolean) => {
  for (const end = Date.now() + 5000; !check();) {
    if (Date.now() > end) throw new Error("timed out")
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

/** Machines that answer each request with its address, one session after another. */
function machine({ answers = true, now = Date.now, removalOnly = false } = {}) {
  const asked: Control[] = []
  const sessions: Array<{ mux: Mux; cut: () => void }> = []
  const state = { answers, up: true }
  const dial: OpenSession = async ({ plain, over }) => {
    if (!state.up) throw new Error("offline")
    const mux: Mux = new Mux((bytes) => queueMicrotask(() => plain(bytes)), {
      control: (message) => {
        asked.push(message)
        const id = Number(message.id)
        if (message.t === "open") {
          mux.hear(id)
          mux.control({ t: "began", id })
        }
        if (message.t !== "request" || !state.answers) return
        mux.control({ t: "answer", id, status: 200, headers: [["content-type", "text/plain"]] })
        mux.send(id, `${message.method} ${message.path}`)
        mux.finish(id)
      },
      message: () => undefined,
      over: () => undefined,
      broken: (why) => {
        throw new Error(why)
      },
    })
    sessions.push({ mux, cut: over })
    mux.control({
      t: "opened",
      session: "s",
      until: 0,
      lasts: 0,
      version: "1",
      name: "home",
      ...(removalOnly ? { sharing: true, removalOnly } : {}),
    })
    return { send: (bytes) => mux.receive(bytes), close: () => undefined }
  }
  const states: LinkState[] = []
  const link = new Link(dial, (state) => states.push(state), now)
  return { asked, sessions, states, state, link }
}
const get = (path: string) => new Request(`http://localhost${path}`)
const post = (path: string) =>
  new Request(`http://localhost${path}`, { method: "POST", body: "{}" })
const requests = (asked: Control[]) =>
  asked.filter((one) => one.t === "request").map((one) => `${one.method} ${one.path}`)

test("asks, and hears the answer; what is asked before the link is up waits for it", async () => {
  const { link } = machine()
  const early = link.request(get("/api/early"))
  link.unlock()
  expect(await (await early).text()).toBe("GET /api/early")
  const answer = await link.request(post("/api/now"))
  expect(answer.headers.get("content-type")).toBe("text/plain")
  expect(await answer.text()).toBe("POST /api/now")
})

test("People stays available for removal until the last guest is gone", async () => {
  const { link, sessions, asked } = machine({ removalOnly: true })
  link.unlock()
  await until(() => link.state.at === "open")
  expect(link.people).toBe(true)
  expect(link.sharing).toBe(false)
  const prove = async () => ({
    id: "key",
    rawId: "key",
    type: "public-key" as const,
    response: { clientDataJSON: "", authenticatorData: "", signature: "" },
    clientExtensionResults: {},
  })
  for (const action of ["invite_person", "invite_browser", "access_view"]) {
    await expect(link.owner(action, {}, prove)).rejects.toThrow(/Open the machine/)
  }
  const list = link.owner("list_people", {}, prove)
  await until(() => asked.some((message) => message.action === "list_people"))
  const mux = sessions[0]!.mux
  mux.control({ t: "owner-result", value: { sharing: false, people: [{ id: "guest" }] } })
  await list
  const removal = link.owner("remove_person", { id: "guest" }, prove)
  await until(() => asked.some((message) => message.action === "remove_person"))
  mux.control({ t: "owner-prove", challenge: "challenge", passkey: "key" })
  await until(() => asked.some((message) => message.t === "owner-proof"))
  mux.control({ t: "owner-result", value: { sharing: false, people: [] } })
  await removal
  expect(link.people).toBe(false)
})

test("what the owner asks while the page asks something waits its turn, and not for another session", async () => {
  const { link, sessions, asked } = machine()
  link.unlock()
  await until(() => link.state.at === "open")
  link.sharing = true
  const prove = async () => {
    throw new Error("passkey cancelled")
  }
  const actions = () => asked.filter((one) => one.t === "owner").map((one) => one.action)
  // The settings load themselves again, and the owner presses Remove meanwhile.
  const view = link.owner("access_view", {}, prove)
  const removal = link.owner("remove_person", { id: "guest" }, prove)
  await until(() => actions().length > 0)
  expect(actions()).toEqual(["access_view"])
  sessions[0]!.mux.control({ t: "owner-result", value: { settings: [] } })
  expect(await view).toEqual({ settings: [] })
  await until(() => actions().length === 2)
  sessions[0]!.mux.control({ t: "owner-result", value: { sharing: true, people: [] } })
  expect(await removal).toEqual({ sharing: true, people: [] })

  // A change that was waiting as the link went is told as lost.
  const cut = link.owner("access_view", {}, prove)
  const late = link.owner("remove_person", { id: "guest" }, prove)
  void cut.catch(() => undefined)
  void late.catch(() => undefined)
  await until(() => actions().length === 3)
  sessions[0]!.cut()
  await expect(cut).rejects.toBeInstanceOf(Lost)
  await expect(late).rejects.toBeInstanceOf(Lost)
  await until(() => link.state.at === "open")
  expect(actions()).toEqual(["access_view", "remove_person", "access_view"])
})

test("an owner's answer that comes too late is not taken for the next request's", async () => {
  const { link, sessions, asked } = machine()
  link.unlock()
  await until(() => link.state.at === "open")
  link.sharing = true
  const prove = async () => {
    throw new Error("passkey cancelled")
  }
  const actions = () => asked.filter((one) => one.t === "owner").map((one) => one.action)
  vi.useFakeTimers()
  try {
    const slow = link.owner("connect_access", {}, prove)
    void slow.catch(() => undefined)
    await vi.advanceTimersByTimeAsync(20_000)
    await expect(slow).rejects.toBeInstanceOf(Lost)
  } finally {
    vi.useRealTimers()
  }
  const next = link.owner("set_access_settings", {}, prove)
  void next.catch(() => undefined)
  await new Promise((resolve) => setTimeout(resolve, 50))
  expect(actions()).toEqual(["connect_access"])
  sessions[0]!.mux.control({ t: "owner-result", value: "connected" })
  await until(() => actions().length === 2)
  sessions[0]!.mux.control({ t: "owner-result", value: "saved" })
  expect(await next).toBe("saved")
})

test("a passkey prompt left open as the link goes holds up nothing on the next session", async () => {
  const { link, sessions, asked } = machine()
  link.unlock()
  await until(() => link.state.at === "open")
  link.sharing = true
  let shown = 0
  const never = () => {
    shown++
    return new Promise<never>(() => undefined)
  }
  const left = link.owner("remove_person", { id: "guest" }, never)
  void left.catch(() => undefined)
  await until(() => asked.some((one) => one.action === "remove_person"))
  sessions[0]!.mux.control({ t: "owner-prove", challenge: "challenge", passkey: "key" })
  await until(() => shown === 1)
  sessions[0]!.cut()
  await expect(left).rejects.toBeInstanceOf(Lost)
  await until(() => link.state.at === "open")
  link.sharing = true
  const list = link.owner("list_people", {}, never)
  await until(() => asked.some((one) => one.action === "list_people"))
  sessions[1]!.mux.control({ t: "owner-result", value: { sharing: true, people: [] } })
  expect(await list).toEqual({ sharing: true, people: [] })
})

test("without sharing or guests only the update request can reach the owner channel", async () => {
  const { link, sessions, asked } = machine()
  link.unlock()
  await until(() => link.state.at === "open")
  const prove = async () => {
    throw new Error("passkey cancelled")
  }
  await expect(link.owner("access_view", {}, prove)).rejects.toThrow(/Open the machine/)
  const update = link.owner("throne_updates", { action: "check" }, prove)
  await until(() => asked.some((message) => message.t === "owner"))
  expect(asked.filter((message) => message.t === "owner")).toEqual([
    { t: "owner", action: "throne_updates", args: { action: "check" } },
  ])
  sessions[0]!.mux.control({ t: "owner-prove", challenge: "challenge", passkey: "key" })
  await expect(update).rejects.toThrow("passkey cancelled")
  expect(asked.some((message) => message.t === "owner-proof")).toBe(false)
})

test("a change under way when the link goes is told as lost, never asked again; a read is", async () => {
  const { link, sessions, asked, state } = machine()
  link.unlock()
  await until(() => link.state.at === "open")
  state.answers = false
  const change = link.request(post("/api/change"))
  const read = link.request(get("/api/read"))
  void change.catch(() => undefined)
  await until(() => requests(asked).length === 2)
  state.answers = true
  sessions[0]!.cut()
  await expect(change).rejects.toThrow(/Look before you do it again/)
  expect(await (await read).text()).toBe("GET /api/read")
  expect(requests(asked).sort()).toEqual(["GET /api/read", "GET /api/read", "POST /api/change"])
})

test("a change asked for while the link is down is refused, not kept for later", async () => {
  const { link, sessions, asked, state } = machine()
  link.unlock()
  await until(() => link.state.at === "open")
  state.up = false
  sessions[0]!.cut()
  await until(() => link.state.at === "lost")
  await expect(link.request(post("/api/change"))).rejects.toBeInstanceOf(Lost)
  state.up = true
  await until(() => link.state.at === "open")
  expect(requests(asked)).toEqual([])
})

test("streams close when the link goes, and are opened anew by whoever wants them", async () => {
  const { link, sessions } = machine()
  link.unlock()
  await until(() => link.state.at === "open")
  const heard: string[] = []
  link.listen("/ws/term?t=t1", (event) => heard.push(`${event.type} ${event.code ?? ""}`.trim()))
  await until(() => heard.length === 1)
  sessions[0]!.cut()
  expect(heard).toEqual(["open", "close 1006"])
  const again: string[] = []
  link.listen("/ws/term?t=t1", (event) => again.push(event.type))
  await until(() => again.length === 1)
  expect(again).toEqual(["open"])
  expect(sessions).toHaveLength(2)
})

test("idle locks it until the person opens it; taken away is over", async () => {
  const { link, sessions } = machine()
  link.unlock()
  await until(() => link.state.at === "open")
  sessions[0]!.mux.control({ t: "ended", why: "idle" })
  await settle()
  sessions[0]!.cut()
  expect(link.state.at).toBe("locked")
  await new Promise((resolve) => setTimeout(resolve, 20))
  expect(sessions).toHaveLength(1)
  link.unlock()
  await until(() => link.state.at === "open")
  sessions[1]!.mux.control({ t: "ended", why: "revoked" })
  await settle()
  sessions[1]!.cut()
  expect(link.state.at).toBe("revoked")
})

test("a touch says how long after the opening it was, and a page that comes back says how long before", async () => {
  let now = 1_000_000
  const { link, asked, sessions } = machine({ now: () => now })
  const touches = () => asked.filter((one) => one.t === "active").map((one) => one.since)
  link.unlock()
  await until(() => touches().length === 1)
  now += 90_000
  link.touch()
  await until(() => touches().length === 2)
  now += 60_000
  sessions[0]!.cut()
  await until(() => touches().length === 3)
  expect(touches()).toEqual([0, 90_000, -60_000])
})

test("a machine is said to be offline since when, or never to have been online", () => {
  const at = new Date()
  at.setHours(14, 2, 0, 0)
  const text = offline({ id: "m", online: false, since: at.getTime() }, "home")
  expect(text).toMatch(/^home has been offline since .*2/)
  expect(offline({ id: "m", online: false, since: null }, "home")).toMatch(/not been online yet/)
  expect(offline(undefined, "home")).toMatch(/taken off your account/)
})

test("a browser shows the passkey when it opens, comes back once by its ticket, and tells what ended it", async () => {
  const asked: Control[] = []
  const sessions: Array<{ mux: Mux; cut: () => void }> = []
  const refuses = { why: undefined as string | undefined }
  let ticket = 0
  const dial: OpenSession = async ({ plain, over }) => {
    const opened = () =>
      mux.control({
        t: "opened",
        session: "s",
        until: 0,
        lasts: 0,
        version: "1",
        name: "home",
        ticket: `t${++ticket}`,
      })
    const mux: Mux = new Mux((bytes) => queueMicrotask(() => plain(bytes)), {
      control: (message) => {
        asked.push(message)
        if (message.t === "resume" || message.t === "proof") {
          if (!refuses.why) return opened()
          mux.control({ t: "ended", why: refuses.why })
          setTimeout(over)
        }
      },
      message: () => undefined,
      over: () => undefined,
      broken: () => undefined,
    })
    sessions.push({ mux, cut: over })
    mux.control({ t: "prove", challenge: "c", passkey: "p" })
    return { send: (bytes) => mux.receive(bytes), close: () => setTimeout(over) }
  }
  const states: string[] = []
  let tap = async () => ({ id: "p" }) as never
  const link = new Link(
    dial,
    (state) => states.push(state.at),
    Date.now,
    () => tap(),
  )
  const shown = () => asked.filter((one) => one.t !== "active").map((one) => one.ticket ?? one.t)
  link.unlock()
  await until(() => link.state.at === "open")
  sessions[0]!.cut()
  await until(() => link.state.at === "open" && sessions.length === 2)
  sessions[1]!.cut()
  await until(() => link.state.at === "open" && sessions.length === 3)
  expect(shown()).toEqual(["proof", "t1", "t2"])
  // Locked by the person: the ticket goes with it.
  link.lock()
  link.unlock()
  await until(() => link.state.at === "open")
  expect(shown().at(-1)).toBe("proof")

  // Not taken, or not shown: closed until the person opens it, and never tried by itself.
  link.lock()
  refuses.why = "unproved"
  link.unlock()
  await until(() => link.state.at === "locked" && states.at(-2) !== "open")
  refuses.why = undefined
  tap = () => Promise.reject(new Error("closed"))
  link.unlock()
  await until(() => states.at(-1) === "locked" && states.at(-2) === "passkey")
  const dialled = sessions.length
  await new Promise((resolve) => setTimeout(resolve, 50))
  expect(sessions).toHaveLength(dialled)
  tap = async () => ({ id: "p" }) as never
  refuses.why = "apps-only"
  link.unlock()
  await until(() => link.state.at === "apps-only")
  await new Promise((resolve) => setTimeout(resolve, 50))
  expect(link.state.at).toBe("apps-only")
})

test("one that is locked while it is being opened doesn't open", async () => {
  const { link, asked } = machine()
  link.unlock()
  link.lock()
  await new Promise((done) => setTimeout(done, 50))
  expect(link.state.at).toBe("locked")
  expect(asked.some((one) => one.t === "active")).toBe(false)
  // And the next press opens it.
  link.unlock()
  await until(() => link.state.at === "open")
})
