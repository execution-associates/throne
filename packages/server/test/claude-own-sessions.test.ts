import { expect, test } from "bun:test"
import type { Fleet } from "@throne/protocol"
import { runAction, type ThroneAction } from "../src/actions.ts"
import {
  claudeOwnSessions,
  claudeSessionActions,
  ownerSessionTools,
  sessionId,
} from "../src/claude-own-sessions.ts"
import { claudeSessions } from "../src/claude-sessions.ts"
import { botAccess } from "../src/bot-tools.ts"
import { forAgent } from "../src/own-server.ts"
import { gatewayContext } from "../src/gateway/http.ts"

const row = (id: string, title: string, more: object = {}) => ({
  id,
  title,
  status: "active",
  worker_status: "idle",
  connection_status: "connected",
  environment_kind: "bridge",
  last_event_at: "2026-12-01T00:00:00Z",
  tags: [] as string[],
  ...more,
})
const event = (seq: number, type: string, content: unknown, more: object = {}) => ({
  event_type: type,
  event_id: `e${seq}`,
  sequence_num: String(seq),
  source: type === "user" ? "client" : "worker",
  payload: { message: { content } },
  ...more,
})

/** Claude's code sessions: the listings, one session, and its events two at a time. */
const world = (
  rows: Array<ReturnType<typeof row>>,
  events: Array<ReturnType<typeof event>> = [],
  onPost: (uuid: string) => void = () => {},
) => {
  const posts: string[] = []
  const fetchFn = (async (input: string, init: RequestInit = {}) => {
    const url = new URL(input)
    if (init.method === "POST") {
      const [sent] = JSON.parse(String(init.body)).events
      posts.push(sent.message.content)
      onPost(sent.uuid)
      return Response.json({})
    }
    if (url.pathname === "/v1/code/sessions") {
      const query = url.searchParams
      return Response.json({
        data: rows.filter((one) =>
          query.has("tags")
            ? one.tags.includes(query.get("tags")!)
            : one.status === query.get("statuses") && !one.tags.includes("hearth-overview"),
        ),
      })
    }
    if (url.pathname.endsWith("/events")) {
      const before = Number(url.searchParams.get("cursor") ?? Infinity)
      const older = events.filter((one) => Number(one.sequence_num) < before).toReversed()
      const data = older.slice(0, 2)
      return Response.json({
        data,
        ...(older.length > 2 ? { next_cursor: data[1]!.sequence_num } : {}),
      })
    }
    const one = rows.find((each) => each.id === url.pathname.split("/")[4])
    return one ? Response.json({ response_shape: one }) : Response.json({}, { status: 404 })
  }) as unknown as typeof fetch
  const sessions = claudeOwnSessions(
    claudeSessions({ fetch: fetchFn, login: async () => ({ token: "t", org: "o" }) }),
    async () => {},
  )
  const all = claudeSessionActions({
    fleet: () => ({ terminals: [] }) as unknown as Fleet,
    sessions,
  })
  return {
    posts,
    /** As the owner calls them, unless a context says otherwise. */
    call: (name: string, args: object) => {
      const run = () =>
        runAction(all.find((one) => one.name === name) as ThroneAction, args) as Promise<any>
      return gatewayContext.getStore() ? run() : gatewayContext.run({ user: "local-owner" }, run)
    },
  }
}

test("sessions are labelled by kind, newest first, paged, and archived ones only when asked", async () => {
  const w = world([
    row("cse_1", "Old cloud", { environment_kind: "anthropic_cloud" }),
    row("cse_2", "Laptop", { last_event_at: "2026-12-03T00:00:00Z" }),
    row("cse_3", 'Project coordinator ("Claude")', { tags: ["hearth-overview"] }),
    row("cse_4", "A thread", { tags: ["hearth-overview"] }),
    row("cse_5", "Gone", { status: "archived" }),
  ])
  const first = await w.call("list_claude_sessions", { limit: 3 })
  expect(first.sessions[0]).toMatchObject({ id: "session_2", kind: "remote_control" })
  const rest = await w.call("list_claude_sessions", { limit: 3, cursor: first.next_cursor })
  expect(rest.next_cursor).toBeUndefined()
  expect(
    [...first.sessions, ...rest.sessions].map((one) => `${one.title}: ${one.kind}`).toSorted(),
  ).toEqual([
    "A thread: thread",
    "Laptop: remote_control",
    "Old cloud: cloud",
    'Project coordinator ("Claude"): coordinator',
  ])
  expect((await w.call("list_claude_sessions", { archived: true })).total).toBe(5)
})

test("a title several sessions have is refused with them; an id or link names one", async () => {
  const w = world([row("cse_1", "Taxes 2026"), row("cse_2", "Taxes 2027")])
  await expect(
    w.call("send_to_claude_session", { session: "taxes", message: "hi" }),
  ).rejects.toThrow(/2 Claude sessions match.*session_1.*session_2/)
  expect(w.posts).toHaveLength(0)
  for (const session of ["Taxes 2027", "session_2", "https://claude.ai/code/session_2?from=cli"])
    expect(await w.call("send_to_claude_session", { session, message: "hi" })).toMatchObject({
      delivery: "accepted",
      session: { id: "session_2" },
    })
  expect(w.posts[0]).toContain('from-name="throne"')
  expect(sessionId("Taxes session_2")).toBeUndefined()
})

test("reading pages back through events, leaving out what nobody said", async () => {
  const w = world(
    [row("cse_1", "One")],
    [
      event(1, "user", '<cross-session-message from="a">\nfirst\n</cross-session-message>', {
        payload: {
          origin: { kind: "peer", name: "another" },
          message: { content: '<cross-session-message from="a">\nfirst\n</cross-session-message>' },
        },
      }),
      event(2, "assistant", [{ type: "thinking", thinking: "hm" }]),
      event(3, "assistant", [{ type: "tool_use", name: "Bash", input: {} }]),
      event(4, "user", [{ type: "tool_result", content: "secret output" }]),
      event(5, "assistant", [{ type: "text", text: "last" }]),
    ],
  )
  const newest = await w.call("read_claude_session", { session: "session_1", limit: 2 })
  expect(newest.messages.map((one: any) => one.text || one.tools)).toEqual([["Bash"], "last"])
  const older = await w.call("read_claude_session", {
    session: "session_1",
    cursor: newest.older_cursor,
  })
  expect(older.messages.map((one: any) => one.text)).toEqual(["first"])
  expect(older.older_cursor).toBeUndefined()
})

test("a stopped session says what it waits on, and a send does not claim an answer", async () => {
  const events: Array<ReturnType<typeof event>> = []
  const stopped = row("cse_1", "Stopped", {
    worker_status: "requires_action",
    requires_action_details_list: [
      { tool_name: "Bash", action_description: "Delete the build", input: { command: "rm -r x" } },
    ],
  })
  const w = world([stopped], events, (uuid) =>
    events.push({ ...event(1, "user", "go"), event_id: uuid }),
  )
  const sent = await w.call("send_to_claude_session", {
    session: "Stopped",
    message: "go",
    wait_seconds: 1,
  })
  expect(sent).toMatchObject({
    delivery: "waiting",
    waiting_on: [{ tool: "Bash", asks: "Delete the build: rm -r x" }],
  })
  expect(sent.answer).toBeUndefined()
  const listed = await w.call("list_claude_sessions", {})
  expect(listed.sessions[0]).toMatchObject({ status: "waiting", waiting_on: [{ tool: "Bash" }] })
})

test("the tools are the owner's: not a bot's and not an agent's", () => {
  const tools = ownerSessionTools.map((name) => ({
    name,
    description: "",
    inputSchema: {},
    run: async () => "",
  }))
  for (const surface of ["claude", "omp"] as const)
    expect(forAgent(tools, surface, "t1")).toEqual([])
  for (const name of ownerSessionTools) expect(botAccess[name]).toBe("admin")
})

test("an agent or a bot that calls them anyway is refused", async () => {
  const w = world([row("cse_1", "One")])
  for (const principal of ["agent:t7", "bot:exa"])
    await expect(
      gatewayContext.run({ user: "local-owner", principal }, () =>
        w.call("list_claude_sessions", {}),
      ),
    ).rejects.toThrow("no agent or bot")
})

test("an answer is only what follows the message, not old history or the turn it was in", async () => {
  const history = [
    event(1, "assistant", [{ type: "text", text: "old" }]),
    event(2, "result", undefined),
  ]
  const send = (w: ReturnType<typeof world>) =>
    w.call("send_to_claude_session", { session: "session_1", message: "go", wait_seconds: 1 })
  // The message never shows: nothing there is its answer.
  expect(await send(world([row("cse_1", "One")], history))).toMatchObject({ delivery: "accepted" })
  // It came mid-turn, and that turn's end is not an answer to it.
  const busy = [event(1, "assistant", [{ type: "tool_use", name: "Bash" }])]
  const w = world([row("cse_1", "One")], busy, (uuid) =>
    busy.push(
      { ...event(2, "user", "go"), event_id: uuid },
      event(3, "assistant", [{ type: "text", text: "the old work is done" }]),
      event(4, "result", undefined),
    ),
  )
  expect((await send(w)).answer).toBeUndefined()
  // A turn that has only just begun has said nothing yet.
  const begun = [...history, event(3, "user", "theirs")]
  const early = world([row("cse_1", "One")], begun, (uuid) =>
    begun.push(
      { ...event(4, "user", "go"), event_id: uuid },
      event(5, "assistant", [{ type: "text", text: "theirs, answered" }]),
      event(6, "result", undefined),
    ),
  )
  expect((await send(early)).answer).toBeUndefined()
})
