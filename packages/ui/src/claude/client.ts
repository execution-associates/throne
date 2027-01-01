// Duet channels and Claude projects as the server answers them (claude-chats.ts).
import { Schema } from "effect"
import { send } from "../settings/client.ts"

export const Chat = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  kind: Schema.Literals(["duet", "project"]),
  unread: Schema.Boolean,
  at: Schema.String,
  icon: Schema.String,
  color: Schema.String,
  archived: Schema.Boolean,
  busy: Schema.Literals(["working", "waiting", ""]),
})
export type Chat = typeof Chat.Type

export const Said = Schema.Struct({
  id: Schema.String,
  at: Schema.String,
  mine: Schema.Boolean,
  text: Schema.String,
  note: Schema.String,
  about: Schema.String,
  routine: Schema.Boolean,
  relay: Schema.String,
  replies: Schema.Number,
  files: Schema.Array(Schema.Struct({ name: Schema.String, url: Schema.String })),
  working: Schema.Boolean,
  ask: Schema.String,
})
export type Said = typeof Said.Type

export const Item = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  line: Schema.String,
  group: Schema.Literals([
    "waiting",
    "working",
    "open",
    "done",
    "important",
    "later",
    "resolved",
    "archived",
  ]),
  state: Schema.Literals(["waiting", "review", "working", "open", "done"]),
  status: Schema.String,
  at: Schema.String,
  unread: Schema.Boolean,
  thread: Schema.String,
  about: Schema.String,
  steps: Schema.Array(Schema.Struct({ text: Schema.String, state: Schema.String })),
  outputs: Schema.Number,
})
export type Item = typeof Item.Type

const Beside = Schema.Struct({ items: Schema.Array(Item) })
/** The person's own day, which a channel's tasks are asked for by. */
export const readBeside = (chat: string) =>
  send(Schema.decodeUnknownSync(Beside))(
    "GET",
    `${at(chat, "beside")}?today=${new Date().toLocaleDateString("sv")}`,
  )

export const Group = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  channels: Schema.Array(Schema.String),
})
export type Group = typeof Group.Type

const Chats = Schema.Struct({ chats: Schema.Array(Chat), groups: Schema.Array(Group) })
export const Card = Schema.Struct({
  request: Schema.String,
  session: Schema.String,
  title: Schema.String,
  rows: Schema.Array(
    Schema.Struct({ label: Schema.String, value: Schema.String, detail: Schema.Boolean }),
  ),
})
export type Card = typeof Card.Type

const Page = Schema.Struct({
  asks: Schema.Array(Card),
  messages: Schema.Array(Said),
  before: Schema.String,
  busy: Schema.Literals(["working", "waiting", ""]),
})

const at = (...parts: ReadonlyArray<string>) =>
  ["/api/claude-chats", ...parts.filter(Boolean).map(encodeURIComponent)].join("/")

export const pinChat = (chat: string, pinned: boolean) =>
  send(() => undefined)("POST", at(chat, "pin"), { pinned })

/** A channel into the group of that name, or ("") out of any. */
export const moveToGroup = (chat: string, group: string) =>
  send(() => undefined)("POST", at(chat, "group"), { group })
/** A group renamed, or ("") undone. */
export const saveGroup = (id: string, name: string) =>
  send(() => undefined)("POST", at("groups"), { id, name })

export const readChats = () => send(Schema.decodeUnknownSync(Chats))("GET", at())
/** A chat's messages, or one thread's; `before` asks for the ones before those read. */
export const readMessages = (chat: string, thread: string, before = "") => {
  // Only what somebody is looking at is marked read.
  const query = before
    ? `?before=${encodeURIComponent(before)}`
    : globalThis.document?.visibilityState === "visible"
      ? "?seen=1"
      : ""
  return send(Schema.decodeUnknownSync(Page))("GET", `${at(chat, thread)}${query}`)
}
export const postMessage = (chat: string, thread: string, text: string, id: string) =>
  send(() => undefined)("POST", at(chat, thread), { text, id })
