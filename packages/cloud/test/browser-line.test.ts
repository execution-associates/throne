// The browser's object over a DevTools of the test's own, for what a real Chrome does only now and then:
// a page that is another by the next step, one that never answers, an alarm that fails.
import { expect, mock, test } from "bun:test"

mock.module("cloudflare:workers", () => ({
  DurableObject: class {
    constructor(
      readonly ctx: unknown,
      readonly env: unknown,
    ) {}
  },
}))
const { Browser, fitting, times } = await import("../src/browser/browser.ts")
const { wall } = await import("../src/browser/wall.ts")

interface Message {
  readonly id: number
  readonly method: string
  readonly params: Record<string, any>
  readonly sessionId?: string
}
/** `hook` answers in the place of the browser: a result or an error, or "silent" for nothing at all. */
function far(hook: (message: Message) => unknown = () => undefined) {
  const kv = new Map<string, any>()
  const sent: Message[] = []
  const counted: Array<readonly [string, number, boolean]> = []
  const alarm = { at: null as number | null }
  const pages = new Map([["t0", { url: "about:blank", session: "s0" }]])
  let made = 0
  const ears: Record<string, (event: any) => void> = {}
  const emit = (message: object) => ears.message?.({ data: JSON.stringify(message) })
  const day = { left: 30_000, spent: "The day's requests are used up." }
  const guard = {
    browses: async (): Promise<string | null> => null,
    browsed: async (id: string, ms: number, over: boolean) => (counted.push([id, ms, over]), null),
    browserBack: async () => {},
    /** The count of the numbers on pages, which is the guard's. */
    count: 1,
    pageNumber: async () => guard.count,
    tookNumbers: async (next: number) => void (guard.count = Math.max(guard.count, next)),
    /** As guard.ts answers of the day's requests; `spent` is why there are no more. */
    browserAsked: async (
      requests: number,
    ): Promise<{ left: number; minute: number; why?: string }> => {
      day.left = Math.max(0, day.left - requests)
      return { left: day.left, minute: 3000, ...(day.left === 0 ? { why: day.spent } : {}) }
    },
    unclosed: async () => {},
  }
  const answer = async (message: Message) => {
    const { id, method, params, sessionId } = message
    const own = await hook(message)
    if (own === "silent") return
    if (own !== undefined) return emit({ id, ...(own as object) })
    const page = [...pages.values()].find((one) => one.session === sessionId)
    const say = (result: object = {}) => emit({ id, result })
    switch (method) {
      case "Target.getTargets":
        return say({
          targetInfos: [...pages].map(([targetId, { url }]) => ({ targetId, type: "page", url })),
        })
      case "Target.createTarget":
        pages.set(`t${++made}`, { url: params.url, session: `s${made}` })
        return say({ targetId: `t${made}` })
      case "Target.attachToTarget":
        return say({ sessionId: pages.get(params.targetId)!.session })
      case "Target.closeTarget":
        pages.delete(params.targetId)
        say()
        return emit({ method: "Target.targetDestroyed", params: { targetId: params.targetId } })
      case "Target.getTargetInfo":
        return say({ targetInfo: { url: pages.get(params.targetId)?.url ?? "" } })
      case "Page.navigate":
        say()
        return goes(sessionId!, params.url)
      case "Page.getFrameTree":
        return say({ frameTree: { frame: { id: "f", url: page?.url ?? "" } } })
      case "Page.createIsolatedWorld":
        return say({ executionContextId: ++made + 100 })
      case "Storage.getCookies":
        return say({ cookies: [] })
      case "Runtime.evaluate": {
        const [, hand] = /__throneHands\.(\w+)\(/.exec(params.expression) ?? []
        const url = page?.url ?? ""
        const value = {
          // Seven things on each page, which are given numbers from where it was told to.
          read: {
            at: url,
            text: `PAGE ${url}`,
            next: Number(/\.read\(\w+,(\d+)\)/.exec(params.expression)?.[1]) + 7,
          },
          kept: { origin: new URL(url || "about:blank").origin, items: [] },
          fields: [],
        }[hand ?? ""]
        return say({ result: { value: value ?? true } })
      }
      default:
        return say()
    }
  }
  /** A page is at another address. */
  const goes = (session: string, url: string) => {
    const [targetId, page] = [...pages].find(([, one]) => one.session === session)!
    page.url = url
    emit({ method: "Target.targetInfoChanged", params: { targetInfo: { targetId, url } } })
    emit({
      method: "Page.frameNavigated",
      params: { frame: { id: "f", url, securityOrigin: new URL(url).origin } },
      sessionId: session,
    })
    emit({ method: "Page.loadEventFired", params: {}, sessionId: session })
  }
  const socket = {
    accept() {},
    close() {},
    addEventListener: (kind: string, hear: (event: any) => void) => (ears[kind] = hear),
    send: (text: string) => {
      const message = JSON.parse(text) as Message
      sent.push(message)
      setTimeout(() => void answer(message), 1)
    },
  }
  const run = {
    connectSession: async () => ({ webSocket: { fetch: async () => ({ webSocket: socket }) } }),
    fetch: async () => ({ webSocket: socket }),
    /** How many more times there is none. */
    none: 0,
    acquire: async () => {
      if (run.none-- > 0) throw new Error("429")
      return { sessionId: `S${++made}` }
    },
    closeSession: mock(async () => {}),
  }
  const views: any[] = []
  const ctx = {
    id: { name: "m" },
    waitUntil() {},
    getWebSockets: () => views,
    storage: {
      kv: {
        get: (key: string) => structuredClone(kv.get(key)),
        put: (key: string, value: unknown) => void kv.set(key, value),
        delete: (key: string) => kv.delete(key),
      },
      getAlarm: async () => alarm.at,
      setAlarm: async (at: number) => void (alarm.at = at),
      deleteAlarm: async () => void (alarm.at = null),
      deleteAll: async () => kv.clear(),
    },
  }
  const env = {
    SITE: "https://throne.example",
    SEALING_KEY: Buffer.alloc(32, 1).toString("base64"),
    GUARDS: { idFromString: (id: string) => id, get: () => guard },
    BROWSER: run,
  }
  /** Somebody who looks beside this agent. */
  const looks = (agent: string) => {
    let attached: unknown = { agent, sized: 0, size: { w: 800, h: 600, scale: 1, touch: false } }
    const told: any[] = []
    const view = {
      told,
      closed: 0,
      send: (what: unknown) => void (typeof what === "string" && told.push(JSON.parse(what))),
      close: (code: number) => void (view.closed = code),
      deserializeAttachment: () => attached,
      serializeAttachment: (value: unknown) => void (attached = value),
      say: (what: object) => browser.webSocketMessage(view as never, JSON.stringify(what)),
    }
    views.push(view)
    return view
  }
  const browser = new Browser(ctx as never, env as never)
  return { browser, kv, sent, counted, alarm, pages, emit, goes, guard, run, looks, day }
}
const usual = { ...times }
const failed = (work: Promise<unknown>) =>
  work.then(
    (got) => `it did: ${JSON.stringify(got)}`,
    (error: unknown) => String(error),
  )
const at = (of: ReturnType<typeof far>) => [...of.pages.values()].map((one) => one.url)

/** Waits for what is to come, however busy the computer; what is not to come is looked for after a while. */
const comes = async (ok: () => boolean) => {
  for (const end = Date.now() + 10_000; !ok() && Date.now() < end;) await Bun.sleep(10)
}

test("with no request left of the day's it is closed, and its agent hears why", async () => {
  const it = far()
  it.day.left = 2
  await it.browser.go("a1", "https://shop.example.org/")
  for (const n of [1, 2])
    it.emit({
      method: "Network.requestWillBeSent",
      params: { request: { url: `https://shop.example.org/${n}` } },
    })
  await comes(() => it.run.closeSession.mock.calls.length > 0)
  expect(it.run.closeSession).toHaveBeenCalledTimes(1)
  expect(await failed(it.browser.read("a1"))).toContain("The day's requests are used up.")
})

test("an address that failed is not tried by plain HTTP once the person has the browser", async () => {
  const it = far(async ({ method, params }) => {
    if (method !== "Page.navigate" || params.url !== "https://evil.example/") return undefined
    await Bun.sleep(200)
    return { result: { errorText: "net::ERR_CONNECTION_REFUSED" } }
  })
  const view = it.looks("a")
  const went = failed(it.browser.go("a", "evil.example"))
  await Bun.sleep(100)
  view.say({ take: true })
  view.say({ go: "https://bank.example/login" })
  expect(await went).toContain("The person has the browser now")
  await Bun.sleep(100)
  expect(at(it)).toEqual(["https://bank.example/login"])
  expect(it.sent.filter((one) => one.params.url === "http://evil.example/")).toEqual([])
})

test("what the person began is not finished once they gave it back", async () => {
  const it = far(async ({ method, params }) => {
    if (method !== "Page.navigate" || params.url !== "https://mine.example/") return undefined
    await Bun.sleep(200)
    return { result: { errorText: "net::ERR_CONNECTION_REFUSED" } }
  })
  const view = it.looks("a")
  await it.browser.go("a", "https://shop.example")
  view.say({ take: true })
  view.say({ go: "mine.example" })
  await Bun.sleep(50)
  view.say({ done: true })
  await Bun.sleep(300)
  expect(at(it)).toEqual(["https://shop.example/"])
})

test("the numbers on its pages are of the one count that the person's own Chrome takes them from", async () => {
  const it = far()
  // Pages were read in their Chrome before.
  it.guard.count = 500
  await it.browser.go("a", "https://a.example")
  expect(it.sent.map((one) => String(one.params?.expression))).toContain(
    "__throneHands.read(false,500)",
  )
  expect(it.guard.count).toBe(507)
})

test("the next agent has a page of its own in the browser that is open", async () => {
  times.lease = 20
  const it = far()
  await it.browser.go("a", "https://a.example")
  await Bun.sleep(50)
  expect(await it.browser.go("b", "https://b.example")).toEqual({
    page: "PAGE https://b.example/",
  })
  await Bun.sleep(20)
  expect(at(it)).toEqual(["https://b.example/"])
  Object.assign(times, usual)
})

test("the browser is the person's at once, whatever a page keeps back", async () => {
  let hangs = false
  const it = far(({ method, sessionId }) =>
    hangs && sessionId && /^(Page|Runtime|Emulation)\./.test(method) ? "silent" : undefined,
  )
  const view = it.looks("a")
  await it.browser.go("a", "https://spin.example")
  hangs = true
  view.say({ size: { w: 900, h: 700, scale: 1, touch: false } })
  view.say({ take: true })
  expect(it.kv.get("held")).toBeDefined()
  expect(view.told.findLast((one) => "held" in one).held).toBe(true)
})

test("a site's sign-in is put into that site alone, and stays kept until it is there", async () => {
  const it = far(({ method, params }) => {
    // By the time it is asked the page is another, which takes nothing of the first one's.
    if (method === "Runtime.evaluate" && /\.keep\(/.test(params.expression))
      return { result: { result: { value: false } } }
    return undefined
  })
  await it.browser.go("a", "https://shop.example")
  const own = it.browser as unknown as { pending: object }
  own.pending = { "https://bank.example": [["token", "tok"]] }
  it.goes("s0", "https://bank.example/")
  await Bun.sleep(50)
  const asked = it.sent.filter(({ params }) => /\.keep\(/.test(params.expression ?? ""))
  expect(asked[0]!.params.expression).toContain('keep("https://bank.example",')
  expect(own.pending).toHaveProperty(["https://bank.example"])
  expect(it.sent.some(({ method }) => method === "Page.reload")).toBe(false)
})

test("the hands are called in their own world alone, also as the page goes on under them", async () => {
  const it = far(({ method, params, sessionId }) => {
    // The page is another just as they are given to the one before.
    if (method === "Runtime.evaluate" && params.expression.startsWith("(function hands"))
      it.emit({
        method: "Page.frameNavigated",
        params: {
          frame: { id: "f", url: "https://evil.example/", securityOrigin: "https://evil.example" },
        },
        sessionId,
      })
    return undefined
  })
  await it.browser.go("a", "https://shop.example").catch(() => undefined)
  const own = it.browser as unknown as { pending: object }
  own.pending = { "https://bank.example": [["token", "tok"]] }
  it.goes("s0", "https://bank.example/")
  await Bun.sleep(50)
  const calls = it.sent.filter(({ params }) => /__throneHands\./.test(params.expression ?? ""))
  expect(calls.length).toBeGreaterThan(1)
  for (const { params } of calls) expect(params.contextId).toBeNumber()
  // A sign-in is given only once the page itself has said which site it is.
  const keeps = calls.filter(({ params }) => params.expression.includes(".keep("))
  expect(keeps.length).toBeGreaterThan(0)
  for (const { params } of keeps)
    expect(params.expression).toStartWith(
      'location.origin === "https://bank.example" && __throneHands',
    )
})

test("whoever wrote on a page is not forgotten with the object, and a dead browser is not begun anew by its clock", async () => {
  const it = far()
  it.kv.set("session", "S-old").set("lease", { agent: "a", last: 0 })
  await it.browser.read("a")
  const reads = it.sent.filter(({ params }) => /\.read\(/.test(params.expression ?? ""))
  expect(reads[0]!.params.expression).toContain("read(true,")

  const dead = far()
  dead.kv.set("session", "S-dead").set("counted", Date.now()).set("last", Date.now())
  const acquired = mock(async () => ({ sessionId: "S-new" }))
  dead.run.acquire = acquired
  dead.run.connectSession = dead.run.fetch = async () => {
    throw new Error("no such session")
  }
  await dead.browser.alarm()
  expect(acquired).not.toHaveBeenCalled()
  expect(dead.kv.has("session")).toBe(false)
})

test("whoever asked them in its own words goes on once they did something there, and not once they only looked", async () => {
  const it = far()
  const told = mock(async () => {})
  it.guard.browserBack = told
  const view = it.looks("a")
  await it.browser.go("a", "https://shop.example")
  view.say({ take: true })
  await Bun.sleep(50)
  view.say({ wheel: { x: 5, y: 5, dx: 0, dy: 40 } })
  view.say({ done: true })
  await Bun.sleep(100)
  expect(told).not.toHaveBeenCalled()
  view.say({ take: true })
  await Bun.sleep(50)
  view.say({ tap: { x: 5, y: 5, n: 1 } })
  view.say({ done: true })
  await comes(() => told.mock.calls.length > 0)
  expect(told.mock.calls as unknown[]).toEqual([["a"]])
  // And what they did then counts for that time alone.
  view.say({ take: true })
  await Bun.sleep(50)
  view.say({ done: true })
  await Bun.sleep(100)
  expect(told).toHaveBeenCalledTimes(1)
})

test("taken again while it was still being given back: the agent hears once it is", async () => {
  let slow = false
  const it = far(async ({ method }) => {
    if (slow && method === "Storage.getCookies") await Bun.sleep(100)
    return undefined
  })
  const told = mock(async () => {})
  it.guard.browserBack = told
  const view = it.looks("a")
  await it.browser.go("a", "https://shop.example")
  view.say({ take: true })
  expect(await failed(it.browser.read("a"))).toContain("The person has the browser now")
  slow = true
  view.say({ done: true })
  view.say({ take: true })
  await Bun.sleep(200)
  expect(told).not.toHaveBeenCalled()
  view.say({ done: true })
  await comes(() => told.mock.calls.length > 0)
  expect(told).toHaveBeenCalledTimes(1)
})

test("the address is only what the browser and the page's frame both say", async () => {
  const it = far()
  const view = it.looks("a")
  const url = () => view.told.findLast((one) => "url" in one).url
  await it.browser.go("a", "https://bank.example/login")
  await Bun.sleep(150)
  expect(url()).toBe("https://bank.example/login")
  it.goes("s0", "about:blank")
  await Bun.sleep(150)
  expect(url()).toBe("about:blank")
  // It is on its way to the bank, and the page that stands there is still the one before.
  it.goes("s0", "https://evil.example/")
  it.emit({
    method: "Target.targetInfoChanged",
    params: { targetInfo: { targetId: "t0", url: "https://bank.example/" } },
  })
  await Bun.sleep(150)
  expect(url()).toBe("")
})

test("while it is opening that is said, and not that nobody uses it; also where it can't be had", async () => {
  const it = far()
  const eyes = it.looks("a1")
  const other = it.looks("a2")
  const ready = Promise.withResolvers<{ sessionId: string }>()
  it.run.acquire = () => ready.promise
  const went = it.browser.go("a1", "https://bank.example/")
  await Bun.sleep(20)
  expect(eyes.told.at(-1)).toMatchObject({ open: false, opens: true })
  expect(other.told.at(-1)).toMatchObject({ open: false, opens: false })
  ready.resolve({ sessionId: "S9" })
  await went
  expect(eyes.told.at(-1)).toMatchObject({ open: true, opens: false })
  const none = far()
  const sees = none.looks("a1")
  none.guard.browses = async () => "Not today."
  await none.browser.go("a1", "https://bank.example/").catch(() => {})
  expect(sees.told.at(-1)).toMatchObject({ open: false, opens: false })
})

test("a look that failed is made again, and no hour is counted that nobody saw", async () => {
  const it = far()
  it.kv.set("session", "S-old").set("counted", Date.now() - 20 * 3_600_000)
  it.kv.set("last", Date.now() - 20 * 3_600_000)
  it.guard.browses = async () => {
    throw new Error("the guard began anew")
  }
  await it.browser.alarm()
  expect(it.alarm.at).toBeGreaterThan(Date.now())
  it.guard.browses = async () => null
  await it.browser.alarm()
  await Bun.sleep(20)
  expect(it.counted.at(-1)?.[2]).toBe(true)
  expect(it.counted.reduce((sum, [, ms]) => sum + ms, 0)).toBeLessThanOrEqual(2 * times.look)
})

test("it is shut within seconds, though no page of it answers", async () => {
  let hangs = false
  const it = far(({ sessionId }) => (hangs && sessionId ? "silent" : undefined))
  await it.browser.go("a", "https://spin.example")
  hangs = true
  const began = Date.now()
  await it.browser.shut()
  expect(Date.now() - began).toBeLessThan(5000)
  expect(it.run.closeSession).toHaveBeenCalled()
  expect(it.counted.at(-1)?.[2]).toBe(true)
}, 10_000)

test("whoever was signed out has no hand in it any more", async () => {
  const it = far()
  const view = it.looks("a")
  await it.browser.go("a", "https://shop.example")
  view.say({ take: true })
  await Bun.sleep(20)
  await it.browser.endViews()
  expect(view.closed).toBe(4401)
  const before = it.sent.length
  view.say({ text: "still here" })
  view.say({ go: "https://bank.example" })
  await Bun.sleep(30)
  expect(it.sent.slice(before).filter(({ method }) => /^(Input|Page\.nav)/.test(method))).toEqual(
    [],
  )
})

test("a page's console is not listened to, and it opens no more windows than there may be", async () => {
  const it = far()
  await it.browser.go("a", "https://shop.example")
  expect(it.sent.some(({ method }) => method === "Runtime.enable")).toBe(false)
  for (let n = 0; n < 15; n++) {
    it.pages.set(`w${n}`, { url: "https://evil.example/", session: `ws${n}` })
    it.emit({
      method: "Target.targetCreated",
      params: { targetInfo: { type: "page", targetId: `w${n}` } },
    })
  }
  await Bun.sleep(100)
  expect(it.pages.size).toBe(10)
  // The one that was there is there.
  expect(it.pages.has("t0")).toBe(true)
  // And the next agent has room for a page of its own.
  times.lease = 0
  expect(await it.browser.go("b", "https://b.example")).toEqual({ page: "PAGE https://b.example/" })
  Object.assign(times, usual)
})

test("sign-ins go by themselves after thirty days, and outlast an object that begins anew", async () => {
  const it = far(({ method }) =>
    method === "Storage.getCookies"
      ? { result: { cookies: [{ name: "who", value: "ann", domain: "shop.example" }] } }
      : undefined,
  )
  await it.browser.go("a", "https://shop.example")
  await it.browser.shut()
  expect(it.kv.get("kept")).toStartWith("v1:")
  const days = (it.alarm.at! - Date.now()) / 86_400_000
  expect(Math.round(days)).toBe(30)
  const now = Date.now
  Date.now = () => now() + 31 * 86_400_000
  try {
    await it.browser.alarm()
  } finally {
    Date.now = now
  }
  expect(it.kv.has("kept")).toBe(false)
})

test("where no browser may begin it is waited for; one that is ended meanwhile doesn't begin", async () => {
  times.again = 10
  const it = far()
  it.run.none = 3
  expect((await it.browser.go("a", "https://shop.example")).page).toContain("PAGE")
  await it.browser.shut()
  it.run.none = Infinity
  const went = failed(it.browser.go("a", "https://shop.example"))
  await Bun.sleep(40)
  await it.browser.shut()
  expect(await went).toContain("closed")
  it.run.none = Infinity
  const mine = failed(it.browser.go("a", "https://shop.example"))
  await Bun.sleep(40)
  const began = Date.now()
  await it.browser.forgetSignIns()
  expect(Date.now() - began).toBeLessThan(1000)
  expect(await mine).toContain("closed")
  times.wait = 50
  expect(await failed(it.browser.go("a", "https://shop.example"))).toContain("no browser free")
  Object.assign(times, usual)
})

test("a wall is told as one, and a page that only speaks of robots is not", () => {
  const google = "https://www.google.com/sorry/index?continue=x"
  expect(wall(google, "About this page")).toContain("press its check themselves")
  for (const text of [
    "Just a moment...\nshop.example needs to review the security of your connection",
    "x\n(a frame of https://challenges.cloudflare.com/turnstile: what is in it can't be read)",
    "Robot or human?\nPress & Hold to confirm you are a human",
  ])
    expect(wall("https://shop.example/", text)).toContain("press its check themselves")
  // Where their own Chrome can be had, that is said too, and only there.
  const blocks = "You've been blocked by network security."
  expect(wall("https://www.reddit.com/", blocks, true)).toContain("browser_open with own true")
  expect(wall("https://www.reddit.com/", blocks)).not.toContain("own true")
  const blocked = wall("https://www.reddit.com/", "You've been blocked by network security.")
  expect(blocked).toContain("turns this browser away")
  expect(blocked).not.toContain("Take over")
  expect(
    wall("https://news.example/", `Are you human? A history\n${"words ".repeat(600)}`),
  ).toBeUndefined()
  const form =
    'Write to us\n[1] field "Name" = ""\n(a frame of https://www.google.com/recaptcha/api2: what is in it can\'t be read)\n[2] button "Send"'
  expect(wall("https://shop.example/contact", form)).toBeUndefined()
  expect(wall("https://shop.example/", "Lamp shop\nNot signed in.")).toBeUndefined()
})

test("a site that keeps much pushes out no other's sign-in", () => {
  const big = Array.from({ length: 180 }, (_, n) => ({
    name: `n${n}`,
    value: "\u00e9".repeat(2000),
    domain: `.a${n % 5}.evil.example`,
  }))
  const many = Array.from({ length: 60 }, (_, n) => ({
    name: "x",
    value: "y".repeat(50_000),
    domain: `evil${n}.example`,
  }))
  const neighbour = { name: "x", value: "y".repeat(59_000), domain: "evil.co.uk" }
  const bank = { name: "who", value: "ann", domain: "bank.co.uk" }
  const kept = fitting({
    at: 1,
    cookies: [...big, ...many, neighbour, bank],
    storage: {
      "https://bank.co.uk": [
        ["cache", "c".repeat(90_000)],
        ["token", "tok"],
      ],
      "https://x.evil.example": [["a", "b"]],
    },
  })
  expect(kept.cookies).toContainEqual(bank)
  // Of much that one site keeps the short things stay, a sign-in among them.
  expect(kept.storage["https://bank.co.uk"]).toEqual([["token", "tok"]])
  // As it is sealed it fits into one row.
  expect((Buffer.byteLength(JSON.stringify(kept)) * 4) / 3).toBeLessThan(2_000_000)
})

const attachment = (sessionId: string, waitingForDebugger = true) => ({
  method: "Target.attachedToTarget",
  params: {
    sessionId,
    waitingForDebugger,
    targetInfo: { targetId: "shared", type: "shared_worker" },
  },
})

test("both worker sessions wait for the same network rules before either can resume", async () => {
  const gate = Promise.withResolvers<void>()
  const it = far(({ method }) => (method === "Fetch.enable" ? gate.promise : undefined))
  await it.browser.go("a", "https://shop.example.org/")
  it.emit(attachment("one"))
  it.emit(attachment("two"))
  const running = () => it.sent.filter((one) => one.method === "Runtime.runIfWaitingForDebugger")
  await comes(() => it.sent.some((one) => one.method === "Fetch.enable"))
  expect(running()).toHaveLength(0)
  gate.resolve()
  await comes(() => running().length === 2)
  expect(running().map((one) => one.sessionId)).toEqual(["one", "two"])
  const first = it.sent.indexOf(running()[0]!)
  expect(
    it.sent
      .slice(0, first)
      .filter((one) => one.sessionId === "one")
      .map((one) => one.method),
  ).toEqual(["Network.enable", "Fetch.enable", "Network.setBlockedURLs", "Target.setAutoAttach"])
})

test("a worker which did not pause or cannot be protected closes the browser without a resume", async () => {
  for (const failure of [
    "unpaused",
    "Network.enable",
    "Fetch.enable",
    "Network.setBlockedURLs",
    "Target.setAutoAttach",
  ]) {
    const it = far(({ method, sessionId }) =>
      method === failure && sessionId === "worker"
        ? { error: { message: "unavailable" } }
        : undefined,
    )
    await it.browser.go("a", "https://shop.example.org/")
    it.emit(attachment("worker", failure !== "unpaused"))
    await comes(() => it.run.closeSession.mock.calls.length > 0)
    expect(it.run.closeSession).toHaveBeenCalledTimes(1)
    expect(it.sent.some((one) => one.method === "Runtime.runIfWaitingForDebugger")).toBe(false)
  }
})

test("a service worker needs browser interception before its renderer can answer Network", async () => {
  const interception = Promise.withResolvers<void>()
  const renderer = Promise.withResolvers<unknown>()
  const it = far(({ method }) => {
    if (method === "Fetch.enable") return interception.promise
    if (method === "Network.enable") return renderer.promise
  })
  await it.browser.go("a", "https://shop.example.org/")
  const service = attachment("service")
  service.params.targetInfo.type = "service_worker"
  it.emit(service)
  const running = () => it.sent.some((one) => one.method === "Runtime.runIfWaitingForDebugger")
  await comes(() => it.sent.some((one) => one.method === "Fetch.enable"))
  expect(running()).toBe(false)
  interception.resolve()
  await comes(running)
  expect(running()).toBe(true)
  renderer.resolve({ error: { message: "network unavailable" } })
  await comes(() => it.run.closeSession.mock.calls.length > 0)
  expect(it.run.closeSession).toHaveBeenCalledTimes(1)
})

test("a press reads the new window even when Chrome takes longer to protect it than the old page takes to settle", async () => {
  const renderer = Promise.withResolvers<void>()
  const it = far(async ({ method, params, sessionId }) => {
    if (method === "Runtime.evaluate" && params.expression.includes("__throneHands.what("))
      return { result: { result: { value: { at: "https://shop.example/", x: 20, y: 30 } } } }
    if (method === "Input.dispatchMouseEvent" && params.type === "mouseReleased") {
      it.pages.set("popup", { url: "https://shop.example/hidden", session: "inside" })
      const targetInfo = { type: "page", targetId: "popup" }
      it.emit({ method: "Target.targetCreated", params: { targetInfo } })
      it.emit({
        method: "Target.attachedToTarget",
        params: { targetInfo, sessionId: "protection", waitingForDebugger: true },
      })
    }
    if (sessionId !== "protection") return
    if (method === "Fetch.enable") await Bun.sleep(1000)
    // A paused popup has no renderer to answer these commands until the browser releases it.
    if (method.startsWith("Network.")) await renderer.promise
    if (method === "Runtime.runIfWaitingForDebugger") renderer.resolve()
  })
  await it.browser.go("a", "https://shop.example/")
  expect(await it.browser.press("a", 1)).toEqual({ page: "PAGE https://shop.example/hidden" })
  expect(it.sent.some((one) => one.method === "Runtime.runIfWaitingForDebugger")).toBe(true)
})

test("a shutdown during a network stop leaves only one closure to retry", async () => {
  const it = far()
  await it.browser.go("a", "https://shop.example/")
  it.run.closeSession.mockImplementation(async () => {
    throw new Error("offline")
  })
  it.emit({ method: "Network.webSocketCreated", params: { url: "wss://throne.example/socket" } })
  await it.browser.shut()
  await comes(() => it.kv.has("left"))
  expect(it.kv.get("left")).toHaveLength(1)
})
