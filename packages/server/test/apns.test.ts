import { afterEach, expect, test } from "bun:test"
import { generateKeyPairSync, verify } from "node:crypto"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { Subscription, Transport } from "@throne/chat-server"
import type { Db } from "@throne/chat-server/pg"
import { serveAction } from "../src/actions.ts"
import { Apns, apnsRequest, pemOf } from "../src/apns.ts"
import { settingsActions } from "../src/api-settings.ts"
import { Chat } from "../src/chat.ts"
import { Access } from "../src/cloudflare.ts"
import { Projects } from "../src/projects.ts"
import { AdminPush, eachPerson, type Held, PushGate, sentTags } from "../src/push.ts"
import { decide } from "../src/managed/routes.ts"
import { fromDoor } from "../src/people.ts"
import { memoryStore } from "../src/store.ts"
import { Usage } from "../src/usage.ts"
import { HostTop } from "../src/host-top.ts"

const token = "a1".repeat(32)
const sub: Subscription = { endpoint: token, p256dh: "production", auth: "https://throne.example" }

const made: Array<{ chat: Chat; dir: string; db: Db }> = []
afterEach(async () => {
  for (const one of made.splice(0)) {
    await one.chat.close()
    await one.db.close()
    rmSync(one.dir, { recursive: true, force: true })
  }
})

test("a notice, a bot's ask and a close, as APNs requests", () => {
  const notice = apnsRequest(
    JSON.stringify({ title: "t3 asks", body: "Ship it?", tag: "ask:a1", url: "/agent/t3" }),
    "https://throne.example",
  )
  expect(notice).toEqual({
    type: "alert",
    tag: "ask:a1",
    body: {
      aps: {
        alert: { title: "t3 asks", body: "Ship it?" },
        sound: "default",
        "thread-id": "ask:a1",
      },
      url: "/agent/t3",
      origin: "https://throne.example",
      tag: "ask:a1",
    },
  })
  // chat's notifier sends a bot's ask in its own shape, read as throne's service worker reads it.
  const ask = apnsRequest(
    JSON.stringify({ type: "ask", bot: "jessica", ask_id: "q9", title: "jessica", body: "Which?" }),
    "https://throne.example",
  )
  expect(ask).toMatchObject({ type: "alert", tag: "ask:q9", body: { url: "/now?ask=q9" } })
  expect(apnsRequest(JSON.stringify({ close: ["ask:a1", 3] }), "")).toEqual({
    type: "background",
    body: { aps: { "content-available": 1 }, close: ["ask:a1"] },
  })
  expect(apnsRequest("not json", "")).toBeUndefined()
})

test("send: a signed provider token, the topic, the collapse id; Apple's answers", async () => {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" })
  const pem = privateKey.export({ type: "pkcs8", format: "pem" }).toString()
  const seen: Array<{ host: string; headers: Record<string, string>; body: string }> = []
  let answer: { status: number; reason?: string } = { status: 200 }
  const apns = new Apns({
    settings: () => ({ keyId: "KEY1234567", teamId: "TEAM123456", key: pem }),
    request: async (host, headers, body) => {
      seen.push({ host, headers, body })
      return answer
    },
  })
  const notice = JSON.stringify({ title: "a", body: "b", tag: "agent:t3", url: "/agent/t3" })
  expect(await apns.send(sub, notice, { ttl: 600, urgent: true })).toBe("sent")
  const [first] = seen
  expect(first?.host).toBe("https://api.push.apple.com")
  expect(first?.headers).toMatchObject({
    ":method": "POST",
    ":path": `/3/device/${token}`,
    "apns-topic": "com.orangecountyai.Lasso.ios",
    "apns-push-type": "alert",
    "apns-priority": "10",
    "apns-collapse-id": "agent:t3",
  })
  const jwt = (first?.headers.authorization ?? "").replace(/^bearer /, "")
  const [head, claims, signature] = jwt.split(".")
  expect(JSON.parse(Buffer.from(head ?? "", "base64url").toString())).toEqual({
    alg: "ES256",
    kid: "KEY1234567",
  })
  expect(JSON.parse(Buffer.from(claims ?? "", "base64url").toString()).iss).toBe("TEAM123456")
  expect(
    verify(
      "sha256",
      Buffer.from(`${head}.${claims}`),
      { key: publicKey, dsaEncoding: "ieee-p1363" },
      Buffer.from(signature ?? "", "base64url"),
    ),
  ).toBe(true)

  // A close is a background push, at priority 5, to the sandbox for a development build.
  await apns.send({ ...sub, p256dh: "development" }, JSON.stringify({ close: ["agent:t3"] }), {
    ttl: 60,
    urgent: false,
  })
  expect(seen[1]?.host).toBe("https://api.sandbox.push.apple.com")
  expect(seen[1]?.headers).toMatchObject({ "apns-push-type": "background", "apns-priority": "5" })
  expect(seen[1]?.headers["apns-collapse-id"]).toBeUndefined()

  answer = { status: 410, reason: "Unregistered" }
  expect(await apns.send(sub, notice, { ttl: 60, urgent: true })).toBe("gone")
  answer = { status: 400, reason: "BadDeviceToken" }
  expect(await apns.send(sub, notice, { ttl: 60, urgent: true })).toBe("gone")
  answer = { status: 429, reason: "TooManyRequests" }
  expect(await apns.send(sub, notice, { ttl: 60, urgent: true })).toBe("retry")
  expect(await apns.send({ ...sub, endpoint: "nope" }, notice, { ttl: 60, urgent: true })).toBe(
    "gone",
  )
})

test("a key pasted on one line, or with literal \\n, is a usable key again", () => {
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" })
  const pem = privateKey.export({ type: "pkcs8", format: "pem" }).toString().trim()
  expect(pemOf(pem.replaceAll("\n", ""))).toBe(pem)
  expect(pemOf(pem.replaceAll("\n", " "))).toBe(pem)
  expect(pemOf(pem.replaceAll("\n", "\\n"))).toBe(pem)
  expect(pemOf(pem)).toBe(pem)
})

test("send: a reference is read once, not on every push", async () => {
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" })
  process.env.THRONE_APNS_TEST_KEY = privateKey.export({ type: "pkcs8", format: "pem" }).toString()
  const apns = new Apns({
    settings: () => ({
      keyId: "KEY1234567",
      teamId: "TEAM123456",
      key: "env:THRONE_APNS_TEST_KEY",
    }),
    request: async () => ({ status: 200 }),
  })
  const notice = JSON.stringify({ title: "a", body: "b", tag: "t", url: "/" })
  expect(await apns.send(sub, notice, { ttl: 60, urgent: true })).toBe("sent")
  // Read again, this would sign with a broken key and fail: it is not, until the token is due.
  process.env.THRONE_APNS_TEST_KEY = "not a key"
  expect(await apns.send(sub, notice, { ttl: 60, urgent: true })).toBe("sent")
  delete process.env.THRONE_APNS_TEST_KEY
})

test("send: nothing goes while the key is not set", async () => {
  let asked = 0
  const apns = new Apns({
    settings: () => ({ keyId: "KEY1234567", teamId: "", key: "" }),
    request: async () => {
      asked++
      return { status: 200 }
    },
  })
  expect(apns.configured()).toBe(false)
  expect(await apns.send(sub, "{}", { ttl: 60, urgent: true })).toBe("retry")
  expect(asked).toBe(0)
})

test("the iPhone app: added from its token, the same token is the same device, pushed and closed through APNs", async () => {
  const dir = mkdtempSync(join(tmpdir(), "throne-apns-"))
  const db = await memoryStore()
  const sent: Array<{ sub: Subscription; payload: string }> = []
  const fake: Transport = {
    send: async (one, payload) => {
      sent.push({ sub: one, payload })
      return "sent"
    },
  }
  const chat = new Chat({ db, dataDir: dir, runnerTickMs: 0, transports: { apns: fake } })
  made.push({ chat, dir, db })
  const push = new AdminPush(chat)
  const actions = settingsActions({
    store: db,
    usage: new Usage({ credentials: async () => undefined }),
    hostTop: new HostTop(),
    projectList: new Projects(db, async () => []),
    push,
    access: new Access(
      db,
      { token: undefined, account: undefined, hostname: "", envAdmins: [] },
      () => [],
    ),
  })
  const http = async (method: string, path: string, body?: unknown) => {
    const url = new URL(`http://throne.test/api/${path}`)
    const answer = await serveAction(
      new Request(url, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }),
      url,
      url.pathname.slice(5).split("/").filter(Boolean).map(decodeURIComponent),
      actions,
    )
    return { status: answer?.status ?? 404, text: (await answer?.text()) ?? "" }
  }

  const register = {
    token: token.toUpperCase(),
    environment: "production",
    origin: "https://throne.example/now",
    name: "iPhone",
  }
  const added = await http("POST", "push/apns", register)
  expect(added.status).toBe(200)
  const id = JSON.parse(added.text).device.id
  // Each launch registers again: still one device.
  await http("POST", "push/apns", { ...register, name: "Stephan's iPhone" })
  const listed = JSON.parse((await http("GET", "push")).text)
  expect(listed.devices).toHaveLength(1)
  expect(listed.devices[0]).toMatchObject({ id, name: "Stephan's iPhone" })
  expect((await http("GET", "push")).text).not.toContain(token)

  expect((await http("POST", "push/apns", { ...register, token: "zz" })).status).toBe(400)
  expect((await http("POST", "push/apns", { ...register, origin: "javascript:1" })).status).toBe(
    400,
  )

  const notice = { title: "t3 asks", body: "Ship it?", tag: "ask:a1", url: "/agent/t3" }
  expect(await push.send("agent_question", notice)).toBe(1)
  expect(sent[0]?.sub).toMatchObject({
    endpoint: token,
    p256dh: "production",
    auth: "https://throne.example",
  })
  expect(JSON.parse(sent[0]?.payload ?? "{}")).toEqual(notice)
  expect(await push.close(["ask:a1"])).toBe(1)
  expect(JSON.parse(sent[1]?.payload ?? "{}")).toEqual({ close: ["ask:a1"] })
})

test("whoever was let in has settings, devices and a chat of their own, and the owner's stay as they are", async () => {
  const dir = mkdtempSync(join(tmpdir(), "throne-apns-"))
  const db = await memoryStore()
  const sent: string[] = []
  const fake: Transport = { send: async (one) => (sent.push(one.endpoint), "sent") }
  const chat = new Chat({ db, dataDir: dir, runnerTickMs: 0, transports: { apns: fake } })
  made.push({ chat, dir, db })
  const ann = { id: "a".repeat(20), name: "Ann", owner: false }
  const owner = { id: "owner", name: "", owner: true }
  const push = new AdminPush(chat, () => [owner, ann])
  const actions = settingsActions({
    store: db,
    usage: new Usage({ credentials: async () => undefined }),
    hostTop: new HostTop(),
    projectList: new Projects(db, async () => []),
    push,
    access: new Access(
      db,
      { token: undefined, account: undefined, hostname: "", envAdmins: [] },
      () => [],
    ),
  })
  const http = async (method: string, path: string, body?: unknown) => {
    const url = new URL(`http://throne.test/api/${path}`)
    const answer = await serveAction(
      new Request(url, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }),
      url,
      url.pathname.slice(5).split("/").filter(Boolean).map(decodeURIComponent),
      actions,
    )
    return { status: answer?.status ?? 404, json: (await answer?.json()) as any }
  }
  const hers = <A>(work: () => A) => fromDoor(ann, work)
  const register = (name: string, of: string) =>
    http("POST", "push/apns", {
      token: of,
      environment: "production",
      origin: "https://throne.example",
      name,
    })
  const [mine, theirs] = ["a1".repeat(32), "b2".repeat(32)]
  await register("the owner's", mine)
  await hers(() => register("Ann's", theirs))
  const names = async () => (await http("GET", "push")).json.devices.map((one: any) => one.name)
  expect(await names()).toEqual(["the owner's"])
  expect(await hers(names)).toEqual(["Ann's"])

  const notice = { title: "t3 asks", body: "Ship it?", tag: "ask:a1", url: "/agent/t3" }
  await push.send("agent_question", notice)
  expect(sent.splice(0)).toEqual([mine])
  await push.send("agent_question", notice, undefined, ann)
  expect(sent.splice(0)).toEqual([theirs])
  await push.close(["ask:a1"])
  expect(sent.splice(0).sort()).toEqual([mine, theirs])

  await http("PATCH", "ui-state", { draft: "mine", panes: { "agent-one": { tabs: ["files"] } } })
  const read = async () => (await http("GET", "ui-state")).json
  expect((await hers(read)).draft).toBeUndefined()
  expect((await hers(read)).panes).toHaveProperty("agent-one")
  await hers(() => http("PATCH", "ui-state", { draft: "hers", folded: { agents: true } }))
  expect((await hers(read)).draft).toBe("hers")
  expect(await read()).toMatchObject({ draft: "mine", folded: {} })
  await hers(() => http("PATCH", "ui-state", { railFolded: true }))
  expect([(await hers(read)).railFolded, (await read()).railFolded]).toEqual([true, undefined])

  const appearance = async () => (await http("GET", "appearance")).json.appearance
  const was = await appearance()
  await hers(() => http("PUT", "appearance", { appearance: { ...was, mode: "dark" }, themes: [] }))
  expect((await hers(appearance)).mode).toBe("dark")
  expect(await appearance()).toEqual(was)

  const me = async () =>
    await (await chat.serveAdmin(new Request("http://throne.test/api/chat/me"), "/me")).json()
  const owners = await me()
  expect(await hers(me)).not.toEqual(owners)
  expect(await me()).toEqual(owners)
})

test("over the link a guest adds and removes devices of their own, no one else's, and they end with their access", async () => {
  const dir = mkdtempSync(join(tmpdir(), "throne-apns-"))
  const db = await memoryStore()
  const chat = new Chat({ db, dataDir: dir, runnerTickMs: 0 })
  made.push({ chat, dir, db })
  const ann = { id: "a".repeat(20), name: "Ann", owner: false }
  const push = new AdminPush(chat, () => [{ id: "owner", name: "", owner: true }, ann])
  const actions = settingsActions({
    store: db,
    usage: new Usage({ credentials: async () => undefined }),
    hostTop: new HostTop(),
    projectList: new Projects(db, async () => []),
    push,
    access: new Access(
      db,
      { token: undefined, account: undefined, hostname: "", envAdmins: [] },
      () => [],
    ),
  })
  // Who may ask: the owner as before, a guest for their own.
  for (const [method, path] of [
    ["POST", "/api/push/devices"],
    ["POST", "/api/push/apns"],
    ["DELETE", "/api/push/devices/d_1"],
  ] as const) {
    expect(decide(method, path, actions)).toEqual({ ok: false, why: "trust" })
    expect(decide(method, path, actions, true).ok).toBe(true)
  }
  expect(decide("POST", "/api/push/devices/d_1/test", actions, true).ok).toBe(false)

  const device = { token, environment: "production" as const, origin: "https://throne.example" }
  const owners = await push.addApns({ ...device, name: "owner's" })
  await fromDoor(ann, async () => {
    // The owner's own token, sent by her, makes a device of hers and leaves the owner's be.
    const hers = await push.addApns({ ...device, name: "hers" })
    expect(hers.id).not.toBe(owners.id)
    expect((await push.devices()).map((one) => one.name)).toEqual(["hers"])
    for (const work of [
      () => push.remove(owners.id),
      () => push.setKinds(owners.id, {}),
      () => push.test(owners.id),
    ])
      await expect(work()).rejects.toThrow("no such device")
  })
  expect((await push.devices()).map((one) => one.name)).toEqual(["owner's"])
  await chat.removePerson(ann.id)
  expect(await db.all("SELECT 1 FROM chat_push_subscriptions")).toHaveLength(1)
})

test("quiet hours are each person's own, and hold what is told about their agents until they end", async () => {
  const dir = mkdtempSync(join(tmpdir(), "throne-apns-"))
  const db = await memoryStore()
  const chat = new Chat({ db, dataDir: dir, runnerTickMs: 0 })
  made.push({ chat, dir, db })
  const ann = { id: "a".repeat(20), name: "Ann", owner: false }
  const owner = { id: "owner", name: "", owner: true }
  const push = new AdminPush(chat, () => [owner, ann])
  const noon = Date.parse("2026-06-01T12:00:00Z")
  const hours = { from: "11:00", to: "13:00", zone: "UTC" }
  await fromDoor(ann, () => push.setQuiet(hours))
  expect(await push.quiet()).toBeNull()
  expect(await fromDoor(ann, () => push.quiet())).toEqual(hours)
  // The owner's agents are told of at once, whatever hours they set.
  await push.setQuiet(hours)
  expect(await push.tellAt(owner, noon)).toBe(noon)
  await push.setQuiet(null)
  expect(await push.tellAt(ann, noon)).toBe(Date.parse("2026-06-01T13:00:00Z"))

  // The gate waits it out, and then looks in the Inbox once more.
  const told: string[] = []
  let quietUntil = Date.now() + 120
  const gate = new PushGate({
    inbox: () => [{ kind: "ask", ask: { id: "a1" }, at: 0 } as never],
    send: async (_kind, notice) => told.push(notice.tag),
    close: async () => 0,
    sent: { change: async (change) => change({}) },
    settleMs: 10,
    tellAt: async () => quietUntil,
  })
  await gate.offer("agent_question", { title: "t", body: "b", tag: "ask:a1", url: "/" })
  await Bun.sleep(60)
  expect(told).toEqual([])
  await Bun.sleep(150)
  expect(told).toEqual(["ask:a1"])
  quietUntil = 0
})

test("one person's trouble stops nobody's push", async () => {
  const dir = mkdtempSync(join(tmpdir(), "throne-apns-"))
  const db = await memoryStore()
  const sent: string[] = []
  const fake: Transport = { send: async (one) => (sent.push(one.endpoint), "sent") }
  const chat = new Chat({ db, dataDir: dir, runnerTickMs: 0, transports: { apns: fake } })
  made.push({ chat, dir, db })
  const [owner, ann, bo] = [
    { id: "owner", name: "", owner: true },
    { id: "a".repeat(20), name: "Ann", owner: false },
    { id: "b".repeat(20), name: "Bo", owner: false },
  ]
  const personFor = async (who: { id: string; name: string; owner: boolean }) => {
    if (who.id === ann.id) throw new Error("her chat person is broken")
    return chat.personFor(who)
  }
  const push = new AdminPush(
    {
      store: chat.store,
      notifier: chat.notifier,
      adminPersonId: () => chat.adminPersonId(),
      personFor,
    },
    () => [owner, ann, bo],
  )
  const device = { environment: "production" as const, origin: "https://throne.example" }
  await push.addApns({ ...device, token, name: "owner's" })
  await fromDoor(bo, () => push.addApns({ ...device, token: "b2".repeat(32), name: "Bo's" }))
  expect(await push.close(["ask:a1"])).toBe(2)
  expect(sent).toHaveLength(2)
  expect(await eachPerson([owner, ann, bo], personFor)).toHaveLength(2)
})

test("a notice that quiet hours hold is told after a restart", async () => {
  const db = await memoryStore()
  made.push({
    chat: new Chat({ db, dataDir: tmpdir(), runnerTickMs: 0 }),
    dir: mkdtempSync(join(tmpdir(), "throne-held-")),
    db,
  })
  const told: string[] = []
  const until = Date.now() + 250
  const gate = () =>
    new PushGate({
      inbox: () => [{ kind: "ask", ask: { id: "a1" }, at: 0 } as never],
      send: async (_kind, notice) => told.push(notice.tag),
      close: async () => 0,
      sent: sentTags(db),
      held: sentTags<Held>(db, "push_held"),
      settleMs: 10,
      tellAt: async (_tag, now) => Math.max(until, now),
    })
  const first = gate()
  await first.offer("agent_question", { title: "t", body: "b", tag: "ask:a1", url: "/" })
  await Bun.sleep(80)
  expect(told).toEqual([])
  // Another process: the first is gone with its timers.
  first.stop()
  const second = gate()
  await second.resume()
  await second.resume()
  await Bun.sleep(350)
  expect(told).toEqual(["ask:a1"])
  expect(await sentTags<Held>(db, "push_held").change((all) => Object.keys(all))).toEqual([])
})

test("a held notice whose time has come is told once, though what is held is taken up again just then", async () => {
  const notice = { title: "t", body: "b", tag: "ask:a1", url: "/" }
  const all: Record<string, Held> = { "ask:a1": { kind: "agent_question", notice, at: 0 } }
  const told: string[] = []
  const come = Promise.withResolvers<void>()
  const go = Promise.withResolvers<void>()
  const gate = new PushGate({
    inbox: () => [{ kind: "ask", ask: { id: "a1" }, at: 0 } as never],
    send: async (_kind, one) => told.push(one.tag),
    close: async () => 0,
    sent: { change: async (work) => work({}) },
    held: { change: async (work) => work(all) },
    settleMs: 1,
    tellAt: async (_tag, now) => {
      come.resolve()
      await go.promise
      return now
    },
  })
  await gate.resume()
  await come.promise
  await gate.resume()
  go.resolve()
  await Bun.sleep(100)
  expect(told).toEqual(["ask:a1"])
  expect(all).toEqual({})
})
