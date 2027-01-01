// Stephan's Duet channels and Claude projects as chats in throne's UI: their
// timelines, their threads, and posting in them as him. claude.ai's own app
// calls these; the API is not a published one.
//
// Routes of their own and no actions, so no agent has them as a tool: what is
// posted here arrives as the person's own word, which a coordinator takes as his
// go-ahead. send_to_duet is how an agent writes, and arrives as a peer's.
import { randomUUID } from "node:crypto"
import { ActionError } from "./actions.ts"
import type { ClaudeProjects } from "./claude-projects.ts"
import type { ClaudeSessions } from "./claude-sessions.ts"
import type { Duet } from "./duet.ts"

export type Busy = "working" | "waiting" | ""

export interface ClaudeChat {
  readonly id: string
  readonly name: string
  readonly kind: "duet" | "project"
  readonly unread: boolean
  readonly at: string
  readonly archived: boolean
  /** What its coordinator is at now: working, waiting on the person, or neither. */
  readonly busy: Busy
  /** The icon and colour Claude draws it with, by Claude's names; empty when it has none. */
  readonly icon: string
  readonly color: string
}

/** One of the person's groups of channels, as claude.ai keeps them. */
export interface ClaudeGroup {
  readonly id: string
  readonly name: string
  readonly channels: ReadonlyArray<string>
}

export interface ClaudeMessage {
  readonly id: string
  readonly at: string
  /** The person's own; else Claude's. */
  readonly mine: boolean
  /** Markdown; empty for a note. */
  readonly text: string
  /** A line about something Claude did, in place of text. */
  readonly note: string
  /** The thread this is about or was sent to, by the message it starts at; else empty. */
  readonly about: string
  /** A passing word about what Claude just did: of no use inside a thread. */
  readonly routine: boolean
  /** What the coordinator and a thread said to each other, in full. */
  readonly relay: string
  readonly replies: number
  readonly working: boolean
  /** What it carries or made (pictures, files, pages), each to open in claude.ai. */
  readonly files: ReadonlyArray<{ readonly name: string; readonly url: string }>
  /** Where to answer what only claude.ai can: a card or a question; empty when nothing waits. */
  readonly ask: string
}

/**
 * A permission a session is stopped on, as claude.ai puts it on a card. Shown only: claude.ai
 * takes the answer from its own page and refuses one sent from here.
 */
export interface ClaudeAsk {
  readonly request: string
  readonly session: string
  readonly title: string
  /** A `detail` one is an id or the tool's own name: folded away until asked for. */
  readonly rows: ReadonlyArray<{
    readonly label: string
    readonly value: string
    readonly detail: boolean
  }>
}

/** What a session's record says it is stopped on. */
export function pendingOf(session: Row): ReadonlyArray<Row> {
  if (session.worker_status !== "requires_action") return []
  const kept = record(session.external_metadata)
  const all = rows(kept.pending_actions)
  return all.length > 0 ? all : kept.pending_action ? [record(kept.pending_action)] : []
}

export function askOf(session: string, pending: Row): ClaudeAsk {
  const input = record(pending.input)
  const shown = record(pending.server_display)
  const said = (value: unknown) => (typeof value === "string" ? value : JSON.stringify(value))
  // Claude's own rows first, under its labels; then every other thing it would send, so nothing
  // is allowed that was not shown.
  const labelled = rows(shown.rows).filter((row) => text(row.id) in input)
  const listed = labelled.filter((row) => row.style !== "routes")
  const seen = new Set(listed.map((row) => text(row.id)))
  const routes = new Map(labelled.map((row) => [text(row.id), text(row.label)]))
  return {
    request: text(pending.request_id),
    session,
    title: text(shown.title) || text(pending.display_tool_name) || text(pending.tool_name),
    rows: [
      ...listed.map((row) => ({
        label: text(row.label),
        value: said(input[text(row.id)]),
        detail: false,
      })),
      ...Object.entries(input)
        .filter(([key]) => !seen.has(key))
        .map(([key, value]) => ({
          label: routes.get(key) || key,
          value: said(value),
          // What Claude's own card calls an id is one; anything it left out is shown.
          detail: routes.has(key),
        })),
      { label: "Tool", value: text(pending.tool_name), detail: true },
    ],
  }
}

export interface ClaudePage {
  /** What the session behind these is stopped on. */
  readonly asks: ReadonlyArray<ClaudeAsk>
  /** Oldest first. */
  readonly messages: ReadonlyArray<ClaudeMessage>
  /** Where the ones before these start; empty when these are the first. */
  readonly before: string
  readonly busy: Busy
}

/** A project's thread, or a Duet channel's task, as the panel beside a chat lists it. */
export interface ClaudeItem {
  readonly id: string
  readonly title: string
  /** One line on where it stands. */
  readonly line: string
  /** The list's heading it is under: a thread's by where it stands, a task's as Duet ranks it. */
  readonly group:
    | "waiting"
    | "working"
    | "open"
    | "done"
    | "important"
    | "later"
    | "resolved"
    | "archived"
  /** Where it stands, for its ring. */
  readonly state: "waiting" | "review" | "working" | "open" | "done"
  /** A task's word for that (Needs input, Ready for review); empty for a thread. */
  readonly status: string
  readonly at: string
  readonly unread: boolean
  /** The message its thread starts at; empty when it has none. */
  readonly thread: string
  /** A task's own words; empty for a thread. */
  readonly about: string
  readonly steps: ReadonlyArray<{ readonly text: string; readonly state: string }>
  /** How many files and pages it has made. */
  readonly outputs: number
}

type Row = Readonly<Record<string, unknown>>
const text = (value: unknown) => (typeof value === "string" ? value : "")
const rows = (value: unknown) => (Array.isArray(value) ? (value as ReadonlyArray<Row>) : [])

/** What a body says: words, or for the app's own JSON records a short line, or nothing to show. */
function said(body: string): {
  text: string
  note: string
  about: string
  relay: string
  routine: boolean
} {
  const words = { text: body, note: "", about: "", relay: "", routine: false }
  if (!body.startsWith("{")) return words
  try {
    const record = JSON.parse(body) as Row
    if (typeof record.kind !== "string") return words
    // The coordinator passing the person's words on to a thread.
    const routed = record.kind === "message_routed"
    const relayed = record.event === "from_coordinator" || record.event === "to_coordinator"
    const line = routed
      ? "Sent to"
      : text(record.text) || (record.kind === "session_card" ? "Sent to a thread" : "")
    return {
      text: "",
      note: line,
      about: routed ? text(record.thread_root_id) : "",
      relay: relayed ? text(record.content) : "",
      // A checklist is `status`, a card a `widget`; these only say that something happened.
      routine:
        !relayed && (routed || record.kind === "activity" || record.kind === "thread_started"),
    }
  } catch {
    return words
  }
}

const record = (value: unknown) => (typeof value === "object" && value ? (value as Row) : {})

/** A project's thread, by the list's section it is in. */
export function threadItem(status: string, row: Row): ClaudeItem {
  const session = record(rows(row.bound_sessions)[0])
  const id = text(row.id)
  const total = Number(session.steps_total) || 0
  const at = Math.min((Number(session.steps_completed) || 0) + 1, total)
  const progress =
    status === "working" && total > 0
      ? `Step ${at} of ${total} · ${text(session.current_step)}`
      : ""
  const group =
    status === "needs_input" || status === "failed"
      ? "waiting"
      : status === "working"
        ? "working"
        : status === "idle"
          ? "open"
          : "done"
  return {
    id,
    title: text(session.title) || text(row.body).split("\n")[0]!.slice(0, 120),
    line: progress || text(row.thread_preview),
    group,
    state: group,
    status: "",
    at: text(row.last_reply_at) || text(row.created_at),
    unread: row.has_unread === true,
    thread: id,
    about: "",
    steps: [],
    outputs: rows(row.attached_outputs).length,
  }
}

/**
 * A Duet channel's task, under the heading claude.ai puts it: Important is what is picked for
 * today, or ranked high and asking to be chosen between, and waits on nobody else; a done one
 * is Resolved until it is retired, then Archived. One retired undone is gone.
 */
export function taskItem(row: Row): ClaudeItem | undefined {
  const data = record(row.data)
  const card = record(row.card)
  const done = data.done === true
  const retired = Boolean(data.retired)
  if (retired && !done) return undefined
  const asks = record(row.decision).why === "asks" && text(card.question) !== ""
  const steps = rows(data.steps).map((step) => ({
    text: text(step.content) || text(step.step),
    state: text(step.state),
  }))
  const waiting = text(record(data.blocked).waitingOn)
  const working = record(data.threadState).status === "working"
  const [state, status] = done
    ? (["done", "Done"] as const)
    : asks
      ? card.offers_done === true
        ? (["review", "Ready for review"] as const)
        : (["waiting", "Needs input"] as const)
      : waiting
        ? (["open", `Waiting on ${waiting}`] as const)
        : working
          ? (["working", "Working"] as const)
          : (["open", steps.some((step) => step.state !== "pending") ? "" : "Not started"] as const)
  const latest = text(rows(record(data.noted).updates)[0]?.text)
  const picked =
    record(row.today_pick).high === true ||
    (data.priorityBand === "high" && card.state === "pick_one")
  return {
    id: text(row.id),
    title: text(data.title),
    line: done
      ? text(data.outcome)
      : asks
        ? text(card.question)
        : waiting
          ? text(record(data.blocked).reason)
          : latest || text(record(data.note).next),
    group: done
      ? retired
        ? "archived"
        : "resolved"
      : picked && row.waits_on_others !== true
        ? "important"
        : "later",
    state,
    status,
    at: text(row.updated_at) || text(data.updatedAt),
    unread: record(data.threadState).hasUnread === true,
    thread: /^cmsg_[A-Za-z0-9]+$/.test(text(data.threadRootId)) ? text(data.threadRootId) : "",
    about: text(data.description),
    steps,
    outputs: 0,
  }
}

/** Duet's own order: those not yet placed in today's list, then by their place; else the newest. */
export function taskOrder(tasks: ReadonlyArray<Row>): ReadonlyArray<ClaudeItem> {
  const place = (row: Row) => Number(record(row.today_pick).place ?? 0)
  return tasks
    .toSorted((a, b) => place(a) - place(b) || text(b.updated_at).localeCompare(text(a.updated_at)))
    .flatMap((row) => taskItem(row) ?? [])
}

/**
 * A message's files and pages: a page by its own address, a file by the thread that shows it,
 * since claude.ai hands a file only to its own page.
 */
function filesOf(row: Row): ClaudeMessage["files"] {
  const thread =
    text(row.thread_url) ||
    `https://claude.ai/code/project/${text(row.channel_id)}?thread=${text(row.thread_root_id) || text(row.id)}`
  return [...rows(row.attachments), ...rows(row.attached_outputs)].map((one) => ({
    name: text(one.title) || text(one.filename) || text(one.path) || "Attachment",
    url: text(one.href).startsWith("https://") ? text(one.href) : thread,
  }))
}

/** One message as the page draws it; undefined for a record that shows nothing. */
export function claudeMessage(row: Row): ClaudeMessage | undefined {
  // The person's own words are what they typed, whatever they look like.
  const mine = text(row.author_account_id) !== ""
  const words = mine
    ? { text: text(row.body), note: "", about: "", relay: "", routine: false }
    : said(text(row.body))
  const waits =
    rows(row.open_decisions).length > 0 ||
    rows(row.thread_waiting_connector_card_ids).length > 0 ||
    row.thread_status === "needs_input"
  const files = filesOf(row)
  if (!words.text && !words.note && !waits && files.length === 0) return undefined
  return {
    id: text(row.id),
    at: text(row.created_at),
    mine,
    ...words,
    about: words.about || text((row.referenced_thread_ids as ReadonlyArray<unknown>)?.[0]),
    files,
    replies: Number(row.reply_count ?? 0) || 0,
    working: row.thread_any_session_working === true,
    ask: waits ? text(row.thread_url) : "",
  }
}

const channelId = (id: string) => {
  if (!/^chan_[A-Za-z0-9]+$/.test(id)) throw new ActionError("not a chat", 404)
  return id
}
const messageId = (id: string) => {
  if (!/^cmsg_[A-Za-z0-9]+$/.test(id)) throw new ActionError("not a message", 404)
  return id
}

/** How long the list of chats is answered from what was last read. */
const listMs = 30_000

export function claudeChats(deps: {
  readonly sessions: ClaudeSessions
  readonly duet: Duet
  readonly projects: ClaudeProjects
}) {
  const { call, apiError } = deps.sessions
  const read = async (what: string, path: string): Promise<Row> => {
    const answer = await call(path)
    if (!answer.ok) throw await apiError(`${what} could not be read`, answer)
    return (await answer.json()) as Row
  }

  /** A Duet channel by its coordinator's session, which says the channel it is for. */
  const channelOf = new Map<string, string>()
  /** Each chat's coordinator, by the chat. */
  const coordinators = new Map<string, string>()
  /** What every coordinator is at, asked in one call and kept a moment. */
  let states: { readonly at: number; readonly of: Promise<ReadonlyMap<string, Busy>> } | undefined
  const busyNow = () => {
    if (!states || Date.now() - states.at > 3_000) {
      const of = read("Claude's sessions", "/v1/code/sessions?limit=100&tags=hearth-overview").then(
        (got) =>
          new Map(
            rows(got.data).map((one) => [
              text(one.id),
              one.worker_status === "running"
                ? ("working" as const)
                : one.worker_status === "requires_action"
                  ? ("waiting" as const)
                  : ("" as const),
            ]),
          ),
      )
      states = { at: Date.now(), of }
      of.catch(() => (states = undefined))
    }
    // Not knowing says nothing: it never fails a chat.
    return states.of.catch(() => new Map<string, Busy>())
  }
  const busyOf = async (chat: string): Promise<Busy> => {
    const session = coordinators.get(chat)
    if (!session) return ""
    const known = (await busyNow()).get(session)
    if (known !== undefined) return known
    // Beyond the first page of sessions, as a quiet chat's can be.
    const got = await sessionRecord(session).catch(() => ({}) as Row)
    return got.worker_status === "running"
      ? "working"
      : got.worker_status === "requires_action"
        ? "waiting"
        : ""
  }

  const lastRead = new Map<string, ClaudeChat>()
  const duetChat = async (name: string, session: string): Promise<ClaudeChat | undefined> => {
    try {
      const chat = await readDuet(name, session)
      if (chat) lastRead.set(name, chat)
      return chat
    } catch (error) {
      const was = lastRead.get(name)
      if (was) return was
      throw error
    }
  }
  const readDuet = async (name: string, session: string): Promise<ClaudeChat | undefined> => {
    let id = channelOf.get(session)
    if (id === undefined) {
      const code = session.replace(/^session_/, "cse_")
      const got = await read(`#${name}`, `/v1/code/sessions/${encodeURIComponent(code)}`)
      const one = (got.response_shape ?? got.session ?? got) as Row
      id = text(one.created_for_hearth_channel_id)
      if (id === "") return undefined
      channelOf.set(session, id)
    }
    const got = await read(`#${name}`, `/v1/code/channels/${channelId(id)}`)
    const channel = (got.channel ?? {}) as Row
    coordinators.set(id, session.replace(/^session_/, "cse_"))
    return {
      id,
      name,
      kind: "duet",
      busy: "",
      unread: channel.has_unread === true && channel.archived_at == null,
      archived: channel.archived_at != null,
      at: text(channel.last_activity_at),
      icon: text(channel.icon),
      color: text(channel.color),
    }
  }

  const projects = async (): Promise<ReadonlyArray<ClaudeChat>> => {
    const got = await read("Claude's projects", "/v1/code/channels?scope=all")
    return rows(got.data)
      .filter((one) => one.caller_own_project === true && one.disabled_at == null)
      .map((one) => {
        coordinators.set(text(one.id), text(one.channel_session_id))
        return one
      })
      .map((one) => ({
        id: text(one.id),
        name: text(one.name),
        kind: "project" as const,
        busy: "" as const,
        unread: one.has_unread === true && one.archived_at == null,
        archived: one.archived_at != null,
        at: text(one.last_activity_at),
        icon: text(one.icon),
        color: text(one.color),
      }))
  }

  let lastProjects: ReadonlyArray<ClaudeChat> = []
  let lastDuets: ReadonlyArray<ClaudeChat> = []
  /** What could be read; one channel that cannot be is left out, not all of them. */
  const fresh = async () => {
    const [channels, mine] = await Promise.allSettled([deps.duet.channels(), projects()])
    const duets = await Promise.allSettled(
      channels.status === "fulfilled"
        ? channels.value.map(({ channel, session }) => duetChat(channel, session.id))
        : [],
    )
    if (mine.status === "fulfilled") lastProjects = mine.value
    // A list that could not be read now is shown as it last was, not as gone.
    if (channels.status === "fulfilled")
      lastDuets = duets.flatMap((one) =>
        one.status === "fulfilled" && one.value ? [one.value] : [],
      )
    const chats = [...lastDuets, ...lastProjects.toSorted((a, b) => a.name.localeCompare(b.name))]
    const failed = [channels, mine, ...duets].find((one) => one.status === "rejected")
    if (chats.length === 0 && failed) throw failed.reason
    return chats
  }
  let kept: { readonly at: number; readonly chats: Promise<ReadonlyArray<ClaudeChat>> } | undefined

  const list = () => {
    if (!kept || Date.now() - kept.at > listMs) {
      const chats = fresh()
      kept = { at: Date.now(), chats }
      chats.catch(() => (kept = undefined))
    }
    return kept.chats
  }

  /** The thread sessions seen, by their chat: with its coordinator, whom a card can be of. */
  const threads = new Map<string, Set<string>>()
  const sessionRecord = async (session: string): Promise<Row> => {
    const got = await read("The session", `/v1/code/sessions/${encodeURIComponent(session)}`)
    return record(got.response_shape ?? got.session ?? got)
  }
  const asksOf = async (session: string | undefined): Promise<ReadonlyArray<ClaudeAsk>> => {
    if (!session) return []
    // A card that cannot be read never fails the chat.
    const got = await sessionRecord(session).catch(() => ({}) as Row)
    return pendingOf(got).map((one) => askOf(session, one))
  }

  const page = (
    got: Row,
    before: string,
    busy: Busy = "",
    asks: ReadonlyArray<ClaudeAsk> = [],
  ): ClaudePage => ({
    busy,
    asks,
    messages: rows(got.data)
      .flatMap((row) => claudeMessage(row) ?? [])
      .toSorted((a, b) => a.at.localeCompare(b.at)),
    before,
  })

  /** A chat that was unread and is now read here is marked so in Claude's app too. */
  const seen = async (chat: string) => {
    // Held before the wait: a post meanwhile empties `kept`.
    const was = kept
    const chats = await was?.chats.catch(() => undefined)
    if (!was || !chats?.some((one) => one.id === chat && one.unread)) return
    kept = {
      at: was.at,
      chats: Promise.resolve(
        chats.map((one) => (one.id === chat ? { ...one, unread: false } : one)),
      ),
    }
    await call(`/v1/code/channels/${chat}/mark_read`, { method: "POST", body: "{}" }).catch(
      () => undefined,
    )
  }

  /** The list, with what each is at now over what was last read of it. */
  const listed = async () => {
    const chats = await list()
    const busy = await busyNow()
    return chats.map((one) => ({ ...one, busy: busy.get(coordinators.get(one.id) ?? "") ?? "" }))
  }

  const groups = async (): Promise<ReadonlyArray<ClaudeGroup>> => {
    const got = await read("Claude's channel groups", "/v1/code/channel-groups")
    return rows(got.data).map((one) => ({
      id: text(one.id),
      name: text(one.name),
      channels: Array.isArray(one.channel_ids) ? (one.channel_ids as Array<string>) : [],
    }))
  }
  /** One save of them, as claude.ai makes it: a list of changes, taken together. */
  const change = async (changes: ReadonlyArray<Record<string, string>>) => {
    const answer = await call("/v1/code/channel-groups", {
      method: "PATCH",
      body: JSON.stringify({ changes }),
    })
    if (!answer.ok) throw await apiError("the groups were not saved", answer)
  }
  const groupName = (name: string) => {
    const trimmed = name.trim().slice(0, 60)
    if (trimmed === "") throw new ActionError("a group needs a name")
    return trimmed
  }

  return {
    list: listed,
    /** Signed out, what was read goes too: the next login may be another account's. */
    async signedIn() {
      const signed = await deps.sessions.signedIn()
      if (!signed) {
        lastRead.clear()
        lastDuets = lastProjects = []
        kept = undefined
      }
      return signed
    },
    groups,
    /** Puts a channel in the group of that name, made if there is none; "" takes it out. */
    async move(chat: string, name: string): Promise<void> {
      const channel_id = channelId(chat)
      const all = await groups()
      const out = all.some((one) => one.channels.includes(channel_id))
        ? [{ type: "remove_channel", channel_id }]
        : []
      if (name === "") return out.length > 0 ? change(out) : undefined
      const wanted = groupName(name)
      const had = all.find((one) => one.name === wanted)
      const id = had?.id ?? randomUUID()
      await change([
        ...(had ? [] : [{ type: "create", id, name: wanted }]),
        ...out,
        { type: "add_channel", group_id: id, channel_id },
      ])
    },
    /** Renames a group, or with no name undoes it, leaving its channels. */
    async regroup(id: string, name: string): Promise<void> {
      if (!/^[0-9a-f-]{36}$/.test(id)) throw new ActionError("not a group", 404)
      await change([
        name === "" ? { type: "delete", id } : { type: "rename", id, name: groupName(name) },
      ])
    },
    async timeline(chat: string, cursor: string, looked: boolean): Promise<ClaudePage> {
      const query = new URLSearchParams({ limit: "50", ...(cursor ? { cursor } : {}) })
      const got = await read("The chat", `/v1/code/channels/${channelId(chat)}/timeline?${query}`)
      if (!cursor && looked) seen(chat).catch(() => undefined)
      await list().catch(() => undefined)
      const busy = await busyOf(chat)
      const asks = busy === "waiting" ? await asksOf(coordinators.get(chat)) : []
      return page(got, text(got.next_cursor), busy, asks)
    },
    /** What stands beside a chat: a project's threads, or a Duet channel's tasks. */
    async beside(chat: string, day: string): Promise<ReadonlyArray<ClaudeItem>> {
      const id = channelId(chat)
      const one = (await list()).find((each) => each.id === id)
      if (!one) throw new ActionError("not a chat", 404)
      if (one.kind === "project") {
        const got = await read("The threads", `/v1/code/channels/${id}/threads`)
        return rows(got.sections)
          .flatMap((section) =>
            rows(section.data).map((row) => threadItem(text(section.status), row)),
          )
          .toSorted((a, b) => b.at.localeCompare(a.at))
      }
      // Today, where the person is: the machine's own day.
      const today = /^\d{4}-\d\d-\d\d$/.test(day) ? day : new Date().toLocaleDateString("sv")
      const query = `limit=200&include_today=true&today_on=${today}`
      const got = await read("The tasks", `/v1/code/aibo/channels/${id}/tasks?${query}`)
      return taskOrder(rows(got.tasks))
    },
    async thread(chat: string, root: string): Promise<ClaudePage> {
      const path = `/v1/code/channels/${channelId(chat)}/threads/${messageId(root)}?limit=200`
      const got = await read("The thread", path)
      const session = rows(got.data)
        .map((row) => text(rows(row.bound_sessions)[0]?.id))
        .find((one) => one !== "")
      if (session) threads.set(chat, (threads.get(chat) ?? new Set()).add(session))
      return page(got, "", "", await asksOf(session))
    },
    async send(chat: string, body: string, root: string, id: string): Promise<void> {
      if (body.trim() === "") throw new ActionError("there is nothing to send")
      if (body.length > 20_000) throw new ActionError("a message is at most 20000 characters")
      const answer = await call(`/v1/code/channels/${channelId(chat)}/messages`, {
        method: "POST",
        body: JSON.stringify({
          body,
          // The page's own id for what it sends, so the same words sent again arrive once.
          client_message_id: /^[0-9a-f-]{36}$/.test(id) ? id : randomUUID(),
          ...(root ? { reply_to_message_id: messageId(root) } : {}),
        }),
      })
      if (!answer.ok) throw await apiError("the message was not sent", answer)
      kept = undefined
    },
  }
}

export type ClaudeChats = ReturnType<typeof claudeChats>

/**
 * `/api/claude-chats`: the list; `/:chat` its timeline, posted to; `/:chat/:root`
 * a thread of it, posted to.
 */
export async function claudeChatRoute(
  chats: ClaudeChats,
  request: Request,
  url: URL,
  /** Pins a chat to the sidebar, or unpins it. */
  pin: (key: string, pinned: boolean) => Promise<void>,
): Promise<Response> {
  const [chat, root = "", more] = url.pathname.split("/").slice(3).filter(Boolean)
  const json = (body: unknown, status = 200) =>
    Response.json(body, { status, headers: { "cache-control": "no-store" } })
  try {
    if (more !== undefined) return json({ error: "no such route" }, 404)
    // Turned off in Settings: nothing of Claude's is read or written.
    if (process.env.THRONE_CLAUDE_CHATS === "0")
      return chat === undefined && request.method === "GET"
        ? json({ chats: [], groups: [] })
        : json({ error: "Claude chats are turned off in Settings." }, 403)
    if (request.method === "GET") {
      if (chat === undefined) {
        // Signed out of Claude Code there is nothing of Claude's to show.
        if (!(await chats.signedIn())) return json({ chats: [], groups: [] })
        // Groups that cannot be read leave the channels listed, in none.
        const [all, groups] = await Promise.all([chats.list(), chats.groups().catch(() => [])])
        return json({ chats: all, groups })
      }
      if (root === "beside")
        return json({ items: await chats.beside(chat, url.searchParams.get("today") ?? "") })
      return json(
        root
          ? await chats.thread(chat, root)
          : await chats.timeline(
              chat,
              url.searchParams.get("before") ?? "",
              url.searchParams.has("seen"),
            ),
      )
    }
    if (request.method !== "POST" || chat === undefined)
      return json({ error: "no such route" }, 404)
    // A form on another site cannot send this type without asking first.
    const type = request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase()
    if (type !== "application/json") return json({ error: "send the message as JSON" }, 415)
    const body = (await request.json().catch(() => null)) as {
      group?: unknown
      name?: unknown
      id?: unknown
      pinned?: unknown
      text?: unknown
    } | null
    if (chat === "groups") {
      await chats.regroup(text(body?.id), text(body?.name))
      return json({ saved: true })
    }
    if (root === "group") {
      await chats.move(chat, text(body?.group))
      return json({ saved: true })
    }
    if (root === "pin") {
      // A chat, or one of its groups.
      const of = /^group_[0-9a-f-]{36}$/.test(chat) ? chat : channelId(chat)
      await pin(`chat:${of}`, body?.pinned === true)
      return json({ pinned: body?.pinned === true })
    }
    await chats.send(chat, text(body?.text), root, text(body?.id))
    return json({ sent: true })
  } catch (error) {
    if (error instanceof ActionError) return json({ error: error.message }, error.status)
    throw error
  }
}
