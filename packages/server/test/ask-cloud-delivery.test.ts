// Telling a claude.ai session its ask was settled: what is promised when it
// asks, what it is sent, and what a failure costs. The way there and back
// through throne itself is e2e/push.ts.
import { afterEach, expect, test } from "bun:test"
import type { Db } from "@throne/chat-server/pg"
import { AgentAsks } from "../src/agent-asks.ts"
import { agentAskTools } from "../src/agent-asks-http.ts"
import { AskCloudDelivery, reachable } from "../src/ask-cloud-delivery.ts"
import { claudeSessions } from "../src/claude-sessions.ts"
import { memoryStore } from "../src/store.ts"

const dbs: Db[] = []
afterEach(async () => {
  await Promise.all(dbs.splice(0).map((db) => db.close()))
})
const link = (id: string) => `https://claude.ai/code/${id}`

const setup = async () => {
  const db = await memoryStore()
  dbs.push(db)
  const now = { ms: 1_000_000 }
  const asks = new AgentAsks(db, { now: () => now.ms, undoMs: 0 })
  const world = { status: 200, posts: [] as Array<{ session: string; id: string; text: string }> }
  const sessions = claudeSessions({
    login: async () => ({ token: "t", org: "o" }),
    fetch: (async (input: string, init: RequestInit = {}) => {
      const session = new URL(input).pathname.split("/")[3]!
      if (init.method !== "POST")
        return session === "session_gone"
          ? new Response("", { status: 404 })
          : Response.json({ session_status: session === "session_old" ? "archived" : "idle" })
      const [event] = JSON.parse(String(init.body)).events
      world.posts.push({ session, id: event.uuid, text: event.message.content })
      return Response.json({}, { status: world.status })
    }) as unknown as typeof fetch,
  })
  const cloud = () =>
    new AskCloudDelivery({ asks, sessions, active: () => true, now: () => now.ms, graceMs: 0 })
  const tools = agentAskTools(
    {
      asks,
      terminals: () => [],
      pushes: () => true,
      reaches: (session) => reachable(sessions, session),
    },
    () => ({ address: "", title: "claude.ai" }),
  )
  const call = async (name: string, args: Record<string, unknown>) =>
    JSON.parse(await tools.find((one) => one.name === name)!.run(args))
  const ask = (session_url?: string) =>
    call("ask_user", { question: "Merge?", quiet: true, ...(session_url ? { session_url } : {}) })
  return { asks, now, world, cloud, call, ask }
}

test("a push is promised only to a Code session Claude says is there; the rest are told to look", async () => {
  const { ask } = await setup()
  const told = await ask(link("session_here"))
  expect(told.delivery).toBe("push")
  expect(told.answer).toContain("get_ask")
  for (const url of [
    undefined,
    link("session_gone"),
    link("session_old"),
    "https://claude.ai/chat/abc",
  ]) {
    const got = await ask(url)
    expect(got.delivery).toBe("pull")
    expect(got.answer).toContain("schedule a re-check")
  }
})

test("the session is told once, without the answer, which get_ask has", async () => {
  const { asks, world, cloud, call, ask } = await setup()
  const { ask_id } = await ask(link("session_here"))
  const delivery = cloud()
  await delivery.pass()
  expect(world.posts).toEqual([])
  await asks.answer(ask_id, { other: "SECRET-WORDS" })
  await delivery.pass()
  await delivery.pass()
  expect(world.posts).toHaveLength(1)
  expect(world.posts[0]).toMatchObject({ session: "session_here" })
  expect(world.posts[0]!.text).toContain(`${ask_id} is settled (answered)`)
  expect(world.posts[0]!.text).not.toContain("SECRET-WORDS")
  expect(await asks.deliveryOf(ask_id)).toMatchObject({ via: "push" })
  expect(await call("get_ask", { ask_id })).toMatchObject({ text: "SECRET-WORDS" })
})

test("an answer already read sends nothing", async () => {
  const { asks, world, cloud, call, ask } = await setup()
  const { ask_id } = await ask(link("session_here"))
  await asks.answer(ask_id, { other: "yes" })
  await call("get_ask", { ask_id })
  await cloud().pass()
  expect(world.posts).toEqual([])
})

test("a failed push is tried again later as the same event; a session that is gone is not", async () => {
  const { asks, now, world, cloud, ask } = await setup()
  const { ask_id } = await ask(link("session_here"))
  await asks.answer(ask_id, { other: "yes" })
  const delivery = cloud()
  world.status = 500
  await delivery.pass()
  await delivery.pass()
  expect(world.posts).toHaveLength(1)
  expect(await asks.deliveryOf(ask_id)).toBeNull()
  world.status = 200
  now.ms += 15_000
  await delivery.pass()
  expect(world.posts).toHaveLength(2)
  expect(world.posts[1]!.id).toBe(world.posts[0]!.id)
  expect(await asks.deliveryOf(ask_id)).toMatchObject({ via: "push" })

  const next = (await ask(link("session_here"))).ask_id
  await asks.answer(next, { other: "yes" })
  world.status = 409
  await delivery.pass()
  now.ms += 86_400_000
  await delivery.pass()
  expect(world.posts).toHaveLength(3)
})

test("a session that asks as itself, through throne's mod, is told too, unless it has read the answer", async () => {
  const { asks, world, cloud, call } = await setup()
  const file = () =>
    call("ask_user", {
      question: "Merge?",
      quiet: true,
      session_url: link("session_here"),
      session: { id: "aaaaaaaa-1111-2222-3333-444444444444" },
    })
  const first = await file()
  expect(first.delivery).toBe("push")
  await asks.answer(first.ask_id, { other: "yes" })
  await call("get_ask", { ask_id: first.ask_id })
  await cloud().pass()
  expect(world.posts).toEqual([])
  const second = await file()
  await asks.answer(second.ask_id, { other: "yes" })
  await cloud().pass()
  expect(world.posts).toHaveLength(1)
})

test("under one key the latest session to ask is told, and one with no link is promised nothing", async () => {
  const { asks, world, cloud, call } = await setup()
  const file = (session?: string) =>
    call("ask_user", {
      question: "Merge?",
      quiet: true,
      dedupe_key: "merge",
      ...(session ? { session_url: link(session) } : {}),
    })
  const first = await file("session_first")
  const second = await file("session_second")
  expect(second).toMatchObject({ ask_id: first.ask_id, delivery: "push" })
  expect((await file()).delivery).toBe("pull")
  await asks.answer(first.ask_id, { other: "yes" })
  await cloud().pass()
  expect(world.posts.map((one) => one.session)).toEqual(["session_second"])
})

test("another caller's list, or a wait that may have been cut off, does not stand in for telling it", async () => {
  const { asks, world, cloud, call, ask } = await setup()
  const listed = (await ask(link("session_here"))).ask_id
  await asks.answer(listed, { other: "yes" })
  await call("list_my_asks", {})
  const waited = (await ask(link("session_here"))).ask_id
  const waiting = call("get_ask", { ask_id: waited, wait_seconds: 5 })
  await asks.answer(waited, { other: "yes" })
  expect((await waiting).state).toBe("answered")
  await cloud().pass()
  expect(world.posts).toHaveLength(2)
})

test("a dismissal is told once it can no longer be undone", async () => {
  const { asks, world, cloud, ask } = await setup()
  const { ask_id } = await ask(link("session_here"))
  await asks.drop(ask_id)
  await cloud().pass()
  expect(world.posts[0]!.text).toContain("(dismissed)")
})
