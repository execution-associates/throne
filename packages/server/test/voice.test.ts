import { afterEach, expect, test } from "bun:test"
import type { Db } from "@throne/chat-server/pg"
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { Fleet, Terminal } from "@throne/protocol"
import { action, actionTools, type ThroneAction } from "../src/actions.ts"
import { fleetForCaller, findAgent, plainScreen } from "../src/agents-find.ts"
import { handleRpc } from "./mcp-client.ts"
import { callerOwner, replyFooter, ReplyInbox, replyOwner } from "../src/replies.ts"
import { gatewayContext, linkCaller } from "../src/gateway/http.ts"
import { owner as shellCaller } from "../src/gateway/registry.ts"
import { memoryStore } from "../src/store.ts"
import { voiceActions } from "../src/voice.ts"
import { Schema } from "effect"

const opened: Array<Db> = []
const fresh = async (): Promise<Db> => {
  const db = await memoryStore()
  opened.push(db)
  return db
}
afterEach(async () => {
  await Promise.all(opened.splice(0).map((db) => db.close()))
})

const terminal = (address: string, more: Partial<Terminal> = {}): Terminal => ({
  address,
  name: null,
  title: "",
  cwd: "/p/x",
  program: "claude",
  live: true,
  status: null,
  statusMs: null,
  turn: 1,
  labels: { "throne.kind": "agent" },
  cols: 80,
  rows: 24,
  createdMs: 0,
  ...more,
})

// ---- finding an agent ------------------------------------------------------------

test("an agent is found by address, name, title or a few of its words; ambiguity is refused", () => {
  const all = [
    terminal("t1", { title: "Fix the login page" }),
    terminal("t2", { title: "Hello world", name: "hello" }),
    terminal("t3", { title: "hello again", live: false }),
    terminal("macmini/t2", { title: "Say hello on the mini" }),
    terminal("t9", { title: "a shell", program: "bash", labels: {} }),
  ]
  expect(findAgent(all, "t1").address).toBe("t1")
  expect(findAgent(all, "t2", "macmini").address).toBe("macmini/t2")
  expect(findAgent(all, "the login agent").address).toBe("t1")
  expect(findAgent(all, "HELLO").address).toBe("t2")
  expect(findAgent(all, "say hello").address).toBe("macmini/t2")
  // A machine by this one's names is this machine.
  expect(findAgent(all, "t1", "local").address).toBe("t1")
  expect(() => findAgent(all, "nothing at all")).toThrow("no agent matches")
  expect(() => findAgent(all, "")).toThrow("say which agent")
  // Live ones win, then agents over shells; past that, which one is asked.
  const twins = [terminal("t5", { title: "deploy api" }), terminal("t6", { title: "deploy web" })]
  expect(() => findAgent(twins, "deploy")).toThrow(/t5 .*t6/)
})

test("an address that nobody has names nobody, whatever another's folder or title says", () => {
  const all = [
    terminal("t1", { title: "Fix the login page", cwd: "/w/count-the-gulls-5t3k" }),
    terminal("t2", { title: "Port it to the t7 board", name: "t8" }),
  ]
  for (const gone of ["t3", " t3 ", "T3", "t7", "t5t3k", "macmini/t3"])
    expect(() => findAgent(all, gone), gone).toThrow("no agent matches")
  expect(() => findAgent(all, "t3", "local")).toThrow("no agent matches")
  // A name is a name, and more words than an address are looked for as ever.
  expect(findAgent(all, "t8").address).toBe("t2")
  expect(findAgent(all, "the t7 board").address).toBe("t2")
})

test("a screen reads without its blank lines and the rules a TUI draws", () => {
  expect(plainScreen("\n\n● Hello.\n\n\n────────────\n❯ \n───────\n  ⏵⏵ bypass\n\n")).toBe(
    "● Hello.\n\n❯\n\n  ⏵⏵ bypass",
  )
})

// ---- the reply inbox ---------------------------------------------------------------

/** herdr-core's machine.exec, here: every machine is this one, its home a temp folder. */
const localExec =
  (home: string) => async (_machine: string | null, argv: ReadonlyArray<string>) => {
    const child = Bun.spawn([...argv], { env: { ...process.env, HOME: home }, stdout: "pipe" })
    const stdout = await new Response(child.stdout).text()
    return { code: await child.exited, stdout }
  }

test("a reply appended to its file is read once, a stretch at a time, and the tool answers too", async () => {
  const home = mkdtempSync(join(tmpdir(), "throne-replies-"))
  const inbox = new ReplyInbox(await fresh(), localExec(home))
  const { id, token } = await inbox.open({
    machine: "macmini",
    terminal: "macmini/t2",
    title: "hello",
  })
  expect(replyFooter(token)).toContain(`~/.throne-replies/${token}`)
  expect(await inbox.wait({ messageId: id }, { seconds: 0 })).toEqual([])
  mkdirSync(join(home, ".throne-replies"))
  writeFileSync(join(home, ".throne-replies", token), "four\n")
  const first = await inbox.wait({ messageId: id }, { seconds: 0 })
  expect(first.map((one) => one.text)).toEqual(["four"])
  expect(first[0]?.to).toBe("hello (macmini/t2)")
  // Read once; what is appended after is the next reply.
  expect(await inbox.wait({ messageId: id }, { seconds: 0 })).toEqual([])
  writeFileSync(join(home, ".throne-replies", token), "four\nfive, line one\nline two\n")
  expect((await inbox.wait({ messageId: id }, { seconds: 0 })).map((one) => one.text)).toEqual([
    "five, line one\nline two",
  ])
  expect(await inbox.answer(token, "six")).toEqual({ message_id: id })
  await expect(inbox.answer("not-a-token-at-all-really", "x")).rejects.toThrow("no message")
  expect((await inbox.wait({ messageId: id }, { seconds: 0 })).map((one) => one.via)).toEqual([
    "tool",
  ])
  expect((await inbox.wait({ messageId: id }, { includeRead: true, seconds: 0 })).length).toBe(3)
  expect(readFileSync(join(home, ".throne-replies", token), "utf8")).toContain("five")
})

test("get_replies waits for an answer that comes", async () => {
  const home = mkdtempSync(join(tmpdir(), "throne-replies-"))
  const inbox = new ReplyInbox(await fresh(), localExec(home))
  const { id, token } = await inbox.open({ machine: null, terminal: "t1", title: "" })
  setTimeout(() => void inbox.answer(token, "done"), 300)
  const started = Date.now()
  const got = await inbox.wait({ messageId: id }, { seconds: 10 })
  expect(got.map((one) => one.text)).toEqual(["done"])
  expect(Date.now() - started).toBeLessThan(5000)
})

// ---- the voice tools ----------------------------------------------------------------

async function voiceWorld(holdRead?: Promise<void>) {
  const terminals: Array<Terminal> = [
    terminal("t1", { title: "Hello agent" }),
    terminal("macmini/t2", { title: "On the mini" }),
  ]
  const fleet = (): Fleet => ({ core: "test", connected: true, terminals })
  const pushed: Array<{ kind: string; title: string; body: string }> = []
  const chatCalls: Array<string> = []
  const asks = [
    {
      id: "ask_1",
      bot: "jessica",
      question: "Pay it?",
      options: [
        { id: "pay", label: "Pay now" },
        { id: "hold", label: "Hold" },
      ],
      allow_other: true,
      state: "open",
    },
  ]
  const chat = async (request: Request, rest: string) => {
    const body = request.method === "GET" ? "" : await request.text()
    const url = new URL(request.url)
    chatCalls.push(`${request.method} ${rest}${url.search} ${body}`)
    const after = url.searchParams.get("after")
    if (rest === "/bots/jessica/messages" && after !== null) {
      if (holdRead) await holdRead
      const reply = { role: "bot", in_reply_to: "m1", done: true }
      return Response.json({
        messages:
          after === "1"
            ? [
                { ...reply, cursor: "2", text: "wrong", in_reply_to: "other" },
                { ...reply, cursor: "3", text: "working", done: false },
              ]
            : [{ ...reply, cursor: "4", text: "finished" }],
      })
    }
    if (rest.startsWith("/bots/jessica/messages") && request.method === "GET") {
      return Response.json({
        bot: "jessica",
        messages: [
          { role: "person", text: "hi", created_at: "x", done: true },
          { role: "bot", text: "hello", created_at: "y", done: true },
          { role: "bot", text: "booked", created_at: "z", done: true, moved_from: "Travel" },
        ],
        older_cursor: null,
      })
    }
    if (rest === "/asks") return Response.json({ asks })
    return Response.json({ ok: true, message: { id: "m1", cursor: "1" } })
  }
  const settingsCalls: Array<string> = []
  const other: Array<ThroneAction> = [
    action({
      name: "get_naming",
      description: "x",
      method: "GET",
      path: "naming",
      run: () => ({ agents: true }),
    }),
    action({
      name: "update_naming",
      description: "x",
      method: "PATCH",
      path: "naming",
      input: Schema.Struct({ agents: Schema.Boolean }),
      run: ({ agents }) => void settingsCalls.push(`agents=${agents}`),
    }),
    action({
      name: "list_projects",
      description: "x",
      method: "GET",
      path: "projects",
      run: () => ({ projects: [{ name: "exa/throne", path: "/p/throne" }] }),
    }),
  ]
  const home = mkdtempSync(join(tmpdir(), "throne-voice-"))
  const replies = new ReplyInbox(await fresh(), localExec(home))
  const voice = voiceActions({
    fleet,
    call: async <T>(method: string) =>
      (method === "machine.list"
        ? { machines: [{ name: "macmini", host: "mini", state: "connected" }] }
        : {}) as T,
    replies,
    push: async (kind, notice) => {
      pushed.push({ kind, title: notice.title, body: notice.body })
      return 1
    },
    chat,
    actions: () => [...other, ...voice],
    hostname: "devbox",
  })
  const tools = actionTools([...other, ...voice])
  const tool = async (name: string, args: Record<string, unknown> = {}) => {
    const answer = (await handleRpc(
      { id: 1, method: "tools/call", params: { name, arguments: args } },
      tools,
    )) as { result: { content: Array<{ text: string }>; isError?: boolean } }
    const text = answer.result.content[0]?.text ?? ""
    return { text, error: answer.result.isError === true, json: () => JSON.parse(text) }
  }
  return { tool, pushed, chatCalls, settingsCalls, replies, terminals }
}

test("whoami maps a terminal, on its machine by name or hostname, to its agent", async () => {
  const { tool } = await voiceWorld()
  expect((await tool("whoami", { terminal: "t1" })).json()).toMatchObject({
    found: true,
    agent: { address: "t1", title: "Hello agent" },
  })
  expect((await tool("whoami", { pane_id: "t2", host: "mini" })).json().agent.address).toBe(
    "macmini/t2",
  )
  expect((await tool("whoami", { terminal: "t2" })).json()).toMatchObject({ found: false })
  expect((await tool("whoami", { terminal: "rm -rf" })).error).toBe(true)
})

test("list_hosts names this machine and the others; list_repos is list_projects", async () => {
  const { tool } = await voiceWorld()
  expect((await tool("list_hosts")).json().hosts.map((one: { host: string }) => one.host)).toEqual([
    "devbox",
    "macmini",
  ])
  expect((await tool("list_repos")).json().repos).toEqual([
    { name: "exa/throne", path: "/p/throne" },
  ])
  expect((await tool("list_repos", { host: "macmini" })).json().repos).toEqual([])
})

test("notify pushes to the devices that take agents' notifications, titled by its agent", async () => {
  const { tool, pushed } = await voiceWorld()
  expect((await tool("notify", { message: "Merge it?", pane_id: "t1" })).json()).toEqual({
    sent: true,
    devices: 1,
  })
  expect(pushed).toEqual([{ kind: "agent_notify", title: "Hello agent", body: "Merge it?" }])
  expect((await tool("notify", { message: " " })).error).toBe(true)
})

test("a bot's chat: send_bot writes in its conversation, read_bot_chat shows it and what it asks, answer_bot answers by label", async () => {
  const { tool, chatCalls } = await voiceWorld()
  expect((await tool("send_bot", { name: "Jessica", text: "hi" })).json()).toMatchObject({
    sent: true,
    bot: "jessica",
  })
  expect(chatCalls.at(-1)).toBe('POST /bots/jessica/messages {"text":"hi"}')
  const read = (await tool("read_bot_chat", { name: "jessica" })).json()
  expect(read.messages.map((one: { from: string }) => one.from)).toEqual([
    "person",
    "jessica",
    "jessica",
  ])
  expect(read.messages[2].moved_from).toBe("Travel")
  expect(read.pending).toEqual([
    { id: "ask_1", question: "Pay it?", options: ["Pay now", "Hold"], answer_in_words: true },
  ])
  await tool("answer_bot", { name: "jessica", id: "ask_1", value: "hold" })
  expect(chatCalls.at(-1)).toBe('POST /asks/ask_1/answer {"choice":"hold"}')
  await tool("answer_bot", { name: "jessica", id: "ask_1", value: "only half of it" })
  expect(chatCalls.at(-1)).toBe('POST /asks/ask_1/answer {"other":"only half of it"}')
  await tool("answer_bot", { name: "jessica", id: "ask_1", cancelled: true })
  expect(chatCalls.at(-1)).toBe("POST /asks/ask_1/drop ")
  expect((await tool("answer_bot", { name: "jessica", id: "ask_9", value: "x" })).error).toBe(true)
})

test("settings are read and changed a section at a time, through the section's own action", async () => {
  const { tool, settingsCalls } = await voiceWorld()
  expect((await tool("get_settings", { section: "naming" })).json()).toEqual({
    naming: { agents: true },
  })
  expect((await tool("get_settings")).json().naming).toEqual({ agents: true })
  await tool("update_settings", { section: "naming", change: { agents: false } })
  expect(settingsCalls).toEqual(["agents=false"])
  expect((await tool("update_settings", { section: "providers", change: {} })).error).toBe(true)
  expect((await tool("update_settings", { section: "naming", change: { agents: 3 } })).error).toBe(
    true,
  )
})

test("send_bot waits for a matching final reply or returns a resumable cursor", async () => {
  const { tool, chatCalls } = await voiceWorld()
  const name = "jessica"
  const pending = (await tool("send_bot", { name, text: "hi", wait_seconds: 0.05 })).json()
  expect(pending).toMatchObject({
    reply_status: "pending",
    updates: [{ text: "working" }],
    wait_for: { id: "m1", cursor: "3" },
  })
  const result = await tool("read_bot_chat", { name, wait_for: pending.wait_for, wait_seconds: 1 })
  expect(result.json()).toMatchObject({
    reply_status: "answered",
    reply: { text: "finished" },
    updates: [],
  })
  expect(chatCalls.filter((c) => c.startsWith("POST"))).toHaveLength(1)
  const direct = await tool("send_bot", { name, text: "hi", wait_seconds: 2, client_id: "retry" })
  expect(direct.json()).toMatchObject({
    reply_status: "answered",
    reply: { text: "finished" },
    updates: [{ text: "working" }],
  })
  expect(chatCalls).toContain('POST /bots/jessica/messages {"text":"hi","client_id":"retry"}')
})

test("a stalled chat read returns a cursor that a nonblocking read can resume", async () => {
  const gate = Promise.withResolvers<void>()
  const { tool } = await voiceWorld(gate.promise)
  const name = "jessica"
  const sent = await tool("send_bot", { name, text: "hi", wait_seconds: 0.05 })
  gate.resolve()
  expect(sent.json()).toMatchObject({
    reply_status: "pending",
    wait_for: { id: "m1", cursor: "1" },
  })
  const resumed = await tool("read_bot_chat", { name, wait_for: sent.json().wait_for })
  expect(resumed.json()).toMatchObject({
    updates: [{ text: "working" }],
    wait_for: { cursor: "3" },
  })
})

test("who owns a reply: one agent or one bot, never a name callers share", () => {
  const terminals = [
    terminal("t1", { createdMs: 5 }),
    terminal("t2", { labels: { "throne.kind": "bot", "throne.bot": "ada" } }),
    terminal("t3", { createdMs: 6, labels: { "throne.parent": "bot:ada" } }),
    terminal("t4", { createdMs: 9, labels: { "throne.shareOwner": '["t1",5]' } }),
  ]
  const of = (principal?: string) => replyOwner(principal, terminals)
  expect(of("bot:ada")).toBe("bot:ada")
  expect(of("agent:t2")).toBe("bot:ada")
  // A bot's agent is itself.
  expect(of("agent:t3")).toBe('agent:["t3",6]')
  // Kept across a restart, and not a later terminal's at the same address.
  expect(of("agent:t4")).toBe(of("agent:t1"))
  expect(replyOwner("agent:t1", [terminal("t1", { createdMs: 7 })])).not.toBe(of("agent:t1"))
  for (const shared of [undefined, "sam@example.test", "agent:", "agent:t99"])
    expect(of(shared)).toBeUndefined()
})

test("get_replies never consumes another caller's replies", async () => {
  const world = await voiceWorld()
  const { replies, terminals } = world
  terminals.push(terminal("a"), terminal("b"))
  const owner = (name: string) => replyOwner(name, terminals)
  const caller: { name?: string | undefined } = {}
  const tool = (name: string, args: Record<string, unknown>) =>
    gatewayContext.run(
      caller.name === undefined ? undefined : { ...shellCaller, principal: caller.name },
      () => world.tool(name, args),
    )
  const send = (by?: string) =>
    replies.open({
      machine: null,
      terminal: "t1",
      title: "Hello",
      ...(by ? { owner: owner(by) } : {}),
    })
  const [a1, b1, a2, shared] = [
    await send("agent:a"),
    await send("agent:b"),
    await send("agent:a"),
    await send(),
  ]
  await replies.answer(a1.token, "a one")
  await replies.answer(b1.token, "b one")
  await replies.answer(a2.token, "a two")
  await replies.answer(shared.token, "shared one")
  const got = async (args: Record<string, unknown> = {}) =>
    (await tool("get_replies", args)).json() as {
      replies: Array<{ text: string }>
      uncollected?: Array<{ message_id: string }>
    }
  const texts = async (args?: Record<string, unknown>) =>
    (await got(args)).replies.map((one) => one.text)
  const waiting = async () => (await got()).uncollected!.map((one) => one.message_id).sort()
  const all = [a1.id, b1.id, a2.id, shared.id].sort()

  // A caller that cannot be told apart gets no text and marks nothing, even when waiting.
  const started = Date.now()
  expect(await texts({ timeout_seconds: 5, include_read: true })).toEqual([])
  expect(Date.now() - started).toBeLessThan(3000)
  expect(await waiting()).toEqual(all)

  // Each agent gets its own, interleaved as they are.
  caller.name = "agent:a"
  expect(await texts()).toEqual(["a one", "a two"])
  expect(await texts()).toEqual([])
  expect(await texts({ include_read: true })).toEqual(["a one", "a two"])
  // The same name on a new connection is the same caller.
  await replies.answer(a1.token, "a three")
  expect(await texts()).toEqual(["a three"])

  // Another caller's answer neither wakes a wait nor is taken by it.
  const since = Date.now()
  const waited = texts({ timeout_seconds: 2 })
  setTimeout(() => void replies.answer(b1.token, "b two"), 200)
  expect(await waited).toEqual([])
  expect(Date.now() - since).toBeGreaterThanOrEqual(1900)

  // An id collects, whoever asks, and only that message.
  caller.name = undefined
  expect(await texts({ message_id: b1.id })).toEqual(["b one", "b two"])
  expect(await waiting()).toEqual([shared.id])
  expect(await texts({ message_id: b1.id, include_read: true })).toEqual(["b one", "b two"])
  caller.name = "agent:b"
  expect(await texts()).toEqual([])
  expect((await got({ list_uncollected: true })).uncollected).toMatchObject([
    { message_id: shared.id, replies: 1, to: "Hello (t1)" },
  ])
})

test("get_replies and reply_message are the reply inbox's", async () => {
  const { tool, replies } = await voiceWorld()
  const { id, token } = await replies.open({ machine: null, terminal: "t1", title: "Hello agent" })
  expect((await tool("get_replies", { message_id: id })).json()).toMatchObject({ replies: [] })
  expect((await tool("reply_message", { token, text: "4" })).json()).toEqual({
    ok: true,
    message_id: id,
  })
  expect((await tool("get_replies", { message_id: id })).json().replies[0]).toMatchObject({
    text: "4",
    to: "Hello agent (t1)",
  })
  expect((await tool("get_replies", { message_id: "msg_nope" })).error).toBe(true)
})

// ---- an assistant over the link ---------------------------------------------------------------

test("to a Read or Act assistant there are agents and bots alone: no shell by any name, nor one an agent left", () => {
  const terminals = [
    terminal("t1", { title: "Fix the login page" }),
    terminal("t2", { title: "a bot", labels: { "throne.kind": "bot", "throne.bot": "jess" } }),
    terminal("t3", { title: "prod shell", program: "bash", labels: { "throne.kind": "terminal" } }),
    terminal("t4", { title: "typed by hand", program: "bash", labels: {} }),
    // Its agent exited and the shell under it stayed: what is sent there is run.
    terminal("t5", { title: "an old agent", program: "zsh" }),
    terminal("t6", { title: "nobody knows", program: null, labels: {} }),
    terminal("t7", { title: "started by hand", labels: {} }),
    terminal("t8", { title: "ended agent", program: "zsh", live: false }),
    terminal("t9", { title: "ended shell", program: null, live: false, labels: {} }),
  ]
  const fleet: Fleet = { core: "test", connected: true, terminals }
  const seen = gatewayContext.run({ ...linkCaller, assistant: "d_1" }, () => fleetForCaller(fleet))
  expect(seen.terminals.map((one) => one.address)).toEqual(["t1", "t2", "t7", "t8"])
  for (const name of ["t3", " t3 ", "prod shell", "the prod shell", "t4", "t5", "t6"])
    expect(() => findAgent(seen.terminals, name), name).toThrow("no agent matches")
  // Full has all terminals, including a shell an agent left behind.
  expect(
    gatewayContext.run({ ...linkCaller, assistant: "d_2", fullAssistant: true }, () =>
      fleetForCaller(fleet),
    ),
  ).toBe(fleet)
  // The person themself, here or over the link, has them all.
  expect(fleetForCaller(fleet)).toBe(fleet)
  expect(gatewayContext.run(linkCaller, () => fleetForCaller(fleet))).toBe(fleet)
})

test("an assistant collects the answers to its own messages, and hears of no others", async () => {
  const { tool, replies, terminals } = await voiceWorld()
  const as = (assistant: string) => ({ ...linkCaller, assistant })
  const open = async (assistant?: string) => {
    const caller = assistant === undefined ? undefined : as(assistant)
    const one = await replies.open({
      machine: null,
      terminal: "t1",
      title: "x",
      owner: callerOwner(caller, terminals),
    })
    await replies.answer(one.token, `for ${assistant ?? "the person"}`)
    return one
  }
  const [mine, theirs, persons] = [await open("d_1"), await open("d_2"), await open()]
  const ask = (args: Record<string, unknown> = {}) =>
    gatewayContext.run(as("d_1"), () => tool("get_replies", args))
  for (const message_id of [theirs!.id, persons!.id]) {
    const refused = await ask({ message_id })
    expect(refused).toMatchObject({ error: true, text: "no message has that id" })
  }
  const listed = (await ask({ list_uncollected: true })).json()
  expect(listed.uncollected.map((one: { message_id: string }) => one.message_id)).toEqual([
    mine!.id,
  ])
  expect(JSON.stringify(listed)).not.toContain(persons!.id)
  expect((await ask()).json().replies.map((one: { text: string }) => one.text)).toEqual(["for d_1"])
  // Theirs are still there to be read.
  expect((await tool("get_replies", { message_id: persons!.id })).json().replies).toHaveLength(1)
})

test("a terminal of the shell in the person's browser is found by its address, never by its title", () => {
  const shell = terminal("browser/t1", {
    title: "Fix the docs",
    name: null,
    labels: { "throne.kind": "terminal", "throne.shell": "browser" },
  })
  const agent = terminal("t2", { title: "Fix the docs", live: false })
  expect(findAgent([shell, agent], "Fix the docs").address).toBe("t2")
  expect(findAgent([shell, agent], "the docs agent").address).toBe("t2")
  expect(() => findAgent([shell], "Fix the docs")).toThrow("no agent matches")
  expect(findAgent([shell, agent], "browser/t1").address).toBe("browser/t1")
})
