import { Command, Subscription, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Effect, Schema, Stream } from "effect"
import { sends } from "../domain/sendKey.ts"
import { pageClass, Problem } from "../jobs/parts.ts"
import { claudeRoute, href } from "../routes.ts"
import { HeaderBar } from "../ui/HeaderBar.ts"
import { Button } from "../ui/Button.ts"
import { Loading } from "../ui/Loading.ts"
import { Prose } from "../ui/Prose.ts"
import { chatMark, unreadDot } from "./mark.ts"
import {
  Chat,
  Item,
  postMessage,
  readBeside,
  readChats,
  readMessages,
  Said,
  answerCard,
  Card,
} from "./client.ts"
import { Panel, stateMark, TaskCard } from "./panel.ts"

export const ClaudePageMessage = UiSchema.TaggedEnum({
  Ticked: {},
  ListTicked: {},
  BesideTicked: {},
  Beside: { items: Schema.Array(Item) },
  BesideFailed: { reason: Schema.String },
  ReadThread: { messages: Schema.Array(Said), asks: Schema.Array(Card) },
  ClickedAnswer: { card: Card, allow: Schema.Boolean },
  Answered: { request: Schema.String },
  AnswerFailed: { reason: Schema.String },
  ThreadFailed: { reason: Schema.String },
  ToggledBeside: {},
  Picked: { id: Schema.String },
  ToggledGroup: { group: Schema.String },
  Listed: { chats: Schema.Array(Chat) },
  ListFailed: { reason: Schema.String },
  Read: {
    messages: Schema.Array(Said),
    before: Schema.String,
    busy: Schema.Literals(["working", "waiting", ""]),
    asks: Schema.Array(Card),
  },
  Failed: { reason: Schema.String },
  ClickedOlder: {},
  Typed: { thread: Schema.String, text: Schema.String },
  ClickedSend: { thread: Schema.String },
  /** Another thread was opened beside the same chat, or closed. */
  Opened: {},
  Sent: { thread: Schema.String, text: Schema.String },
  SendFailed: {
    thread: Schema.String,
    reason: Schema.String,
    text: Schema.String,
    id: Schema.String,
  },
  ReadOlder: { messages: Schema.Array(Said), before: Schema.String },
})
const M = ClaudePageMessage

export const ListClaudeChats = Command.make("claude/ListChats", {}, () =>
  Effect.promise(async () => {
    const got = await readChats()
    return got.ok ? M.Listed({ chats: got.value.chats }) : M.ListFailed({ reason: got.reason })
  }),
)

/** The newest of a chat: a later read takes the place of one still on its way. */
export const ReadClaudeChat = Command.make(
  "claude/ReadChat",
  { args: { chat: Schema.String, thread: Schema.String }, mode: "switch" },
  ({ chat, thread }) =>
    Effect.promise(async () => {
      const got = await readMessages(chat, thread)
      return got.ok ? M.Read(got.value) : M.Failed({ reason: got.reason })
    }),
)

export const ReadOlderClaude = Command.make(
  "claude/ReadOlder",
  { args: { chat: Schema.String, thread: Schema.String, before: Schema.String } },
  ({ chat, thread, before }) =>
    Effect.promise(async () => {
      const got = await readMessages(chat, thread, before)
      return got.ok ? M.ReadOlder(got.value) : M.Failed({ reason: got.reason })
    }),
)

export const PostClaudeMessage = Command.make(
  "claude/Post",
  {
    args: { chat: Schema.String, thread: Schema.String, text: Schema.String, id: Schema.String },
  },
  ({ chat, thread, text, id }) =>
    Effect.promise(async () => {
      const key = id || crypto.randomUUID()
      const at = `${chat}/${thread}`
      // The same words sent again, from a page opened since, go under the same id.
      drafts.set(at, { text, id: key })
      const got = await postMessage(chat, thread, text, key)
      if (got.ok && drafts.get(at)?.id === key && drafts.get(at)?.text === text) drafts.delete(at)
      return got.ok
        ? M.Sent({ thread, text })
        : M.SendFailed({ thread, reason: got.reason, text, id: key })
    }),
)

/** A thread's progress is posted again as it changes: of a run of one task's notes, the last. */
export const latest = (messages: ReadonlyArray<Said>): ReadonlyArray<Said> => {
  const task = (one: Said) => (one.note.includes("\n") ? one.note.split("\n")[0] : undefined)
  return messages.filter(
    (one, at) =>
      task(one) === undefined ||
      task(messages[at + 1] ?? one) !== task(one) ||
      at === messages.length - 1,
  )
}

/**
 * What is typed and not yet known sent, by chat and thread, with the id it was last sent under:
 * kept outside the page, which leaving it takes down while a send is still on its way.
 */
const drafts = new Map<string, { readonly text: string; readonly id: string }>()
/** The chats whose panel was open in place of the chat, on a narrow window. */
const besideOpen = new Set<string>()

export const ReadClaudeBeside = Command.make(
  "claude/ReadBeside",
  { args: { chat: Schema.String }, mode: "switch" },
  ({ chat }) =>
    Effect.promise(async () => {
      const got = await readBeside(chat)
      return got.ok ? M.Beside({ items: got.value.items }) : M.BesideFailed({ reason: got.reason })
    }),
)

export const ReadClaudeThread = Command.make(
  "claude/ReadThread",
  { args: { chat: Schema.String, thread: Schema.String }, mode: "switch" },
  ({ chat, thread }) =>
    Effect.promise(async () => {
      const got = await readMessages(chat, thread)
      return got.ok
        ? M.ReadThread({ messages: got.value.messages, asks: got.value.asks })
        : M.ThreadFailed({ reason: got.reason })
    }),
)

/** One message box: what is in it, and how its last send went. */
const Box = Schema.Struct({
  draft: Schema.String,
  sending: Schema.Boolean,
  unsent: Schema.String,
  /** What last failed to send, and its id, for sending it again. */
  failed: Schema.NullOr(Schema.Struct({ text: Schema.String, id: Schema.String })),
})

const boxFor = (chat: string, thread: string): typeof Box.Type => ({
  draft: drafts.get(`${chat}/${thread}`)?.text ?? "",
  sending: false,
  unsent: "",
  failed: null,
})

export const AnswerClaudeCard = Command.make(
  "claude/Answer",
  { args: { chat: Schema.String, card: Card, allow: Schema.Boolean } },
  ({ chat, card, allow }) =>
    Effect.promise(async () => {
      const got = await answerCard(chat, card, allow)
      return got.ok ? M.Answered({ request: card.request }) : M.AnswerFailed({ reason: got.reason })
    }),
)

/** Duet's links to its own tasks lead nowhere outside its app: their words stay. */
const readable = (text: string) => text.replace(/\[([^\]]+)\]\(aibo:[^)]*\)/g, "$1")

/**
 * Stephan's Duet channels and Claude projects as chats: the list beside the one
 * open, which is read again every few seconds. On a narrow window one at a time.
 */
export const ClaudePage = Html.component({
  name: "ClaudePage",
  props: Schema.Struct({
    chat: Schema.String,
    thread: Schema.String,
    now: Schema.Number,
    narrow: Schema.Boolean,
    /** The sidebar is folded to icons, so it lists no chats. */
    folded: Schema.Boolean,
  }),
  model: Schema.Struct({
    chats: Schema.NullOr(Schema.Array(Chat)),
    messages: Schema.NullOr(Schema.Array(Said)),
    before: Schema.String,
    older: Schema.Boolean,
    busy: Schema.Boolean,
    main: Box,
    /** What the coordinator is at, and whether something sent has yet to be taken up. */
    state: Schema.Literals(["working", "waiting", ""]),
    awaiting: Schema.Boolean,
    asks: Schema.Array(Card),
    threadAsks: Schema.Array(Card),
    /** The card being answered, and why the last answer failed. */
    answering: Schema.String,
    unanswered: Schema.String,
    /** Cards answered here, which a read already on its way may still name. */
    answered: Schema.Array(Schema.String),
    reply: Box,
    listError: Schema.String,
    error: Schema.String,
    threadBusy: Schema.Boolean,
    threadError: Schema.String,
    /** The open thread, shown beside the chat. */
    replies: Schema.NullOr(Schema.Array(Said)),
    items: Schema.NullOr(Schema.Array(Item)),
    itemsError: Schema.String,
    /** On a narrow window: what is beside the chat shows in its place. */
    beside: Schema.Boolean,
    /** The task open in the panel. */
    picked: Schema.String,
    toggled: Schema.Array(Schema.String),
  }),
  message: ClaudePageMessage,
  restore: false,
}).make({
  init: ($) => {
    const { chat, thread } = $.props
    const set = $.set({
      chats: null,
      messages: null,
      before: "",
      older: false,
      busy: chat !== "",
      main: boxFor(chat, ""),
      state: "",
      awaiting: false,
      asks: [],
      threadAsks: [],
      answering: "",
      unanswered: "",
      answered: [],
      reply: boxFor(chat, thread),
      listError: "",
      error: "",
      threadBusy: thread !== "",
      threadError: "",
      replies: null,
      items: null,
      itemsError: "",
      beside: besideOpen.has(chat),
      picked: "",
      toggled: [],
    }).run(ListClaudeChats.make())
    if (chat === "") return set
    const read = set
      .run(ReadClaudeChat.make({ chat, thread: "" }))
      .run(ReadClaudeBeside.make({ chat }))
    return thread === "" ? read : read.run(ReadClaudeThread.make({ chat, thread }))
  },
  // Only what is beside the chat changes with the thread: the chat itself stays as it is.
  onPropsChange: (props, previous) => (props.thread === previous.thread ? undefined : M.Opened()),
  update: {
    Opened: ($) => {
      const { chat, thread } = $.props
      const next = $.evolve({
        reply: boxFor(chat, thread),
        replies: null,
        threadAsks: [],
        threadBusy: thread !== "",
        threadError: "",
      })
      return thread === "" ? next : next.run(ReadClaudeThread.make({ chat, thread }))
    },
    // Each read waits for its own last one, so a slow one is not cut off by the next tick.
    Ticked: ($) => {
      const { chat, thread } = $.props
      if (chat === "") return $.model
      const chatRead = !$.model.busy
      const threadRead = thread !== "" && !$.model.threadBusy
      if (!chatRead && !threadRead) return $.model
      const next = $.evolve({
        busy: true,
        threadBusy: thread !== "",
      })
      if (!threadRead) return next.run(ReadClaudeChat.make({ chat, thread: "" }))
      if (!chatRead) return next.run(ReadClaudeThread.make({ chat, thread }))
      return next
        .run(ReadClaudeChat.make({ chat, thread: "" }))
        .run(ReadClaudeThread.make({ chat, thread }))
    },
    BesideTicked: ($) =>
      $.props.chat === ""
        ? $.model
        : $.evolve({ itemsError: $.model.itemsError }).run(
            ReadClaudeBeside.make({ chat: $.props.chat }),
          ),
    Beside: ($, { items }) => $.evolve({ items, itemsError: "" }),
    BesideFailed: ($, { reason }) => $.evolve({ itemsError: reason }),
    ReadThread: ($, { messages, asks }) =>
      $.evolve({
        replies: messages,
        threadAsks: asks.filter((one) => !$.model.answered.includes(one.request)),
        threadBusy: false,
        threadError: "",
      }),
    ClickedAnswer: ($, { card, allow }) =>
      $.model.answering !== ""
        ? $.model
        : $.evolve({ answering: card.request, unanswered: "" }).run(
            AnswerClaudeCard.make({ chat: $.props.chat, card, allow }),
          ),
    Answered: ($, { request }) =>
      $.evolve({
        answering: "",
        asks: $.model.asks.filter((one) => one.request !== request),
        threadAsks: $.model.threadAsks.filter((one) => one.request !== request),
        answered: [...$.model.answered, request],
        state: "working",
      }),
    // Said on the card it was of, and on no other.
    AnswerFailed: ($, { reason }) =>
      $.evolve({ answering: "", unanswered: `${$.model.answering}\n${reason}` }),
    ThreadFailed: ($, { reason }) => $.evolve({ threadError: reason, threadBusy: false }),
    ToggledBeside: ($) => {
      if ($.model.beside) besideOpen.delete($.props.chat)
      else besideOpen.add($.props.chat)
      return $.evolve({ beside: !$.model.beside })
    },
    Picked: ($, { id }) => $.evolve({ picked: id }),
    ToggledGroup: ($, { group }) =>
      $.evolve({
        toggled: $.model.toggled.includes(group)
          ? $.model.toggled.filter((one) => one !== group)
          : [...$.model.toggled, group],
      }),
    ListTicked: ($) => $.evolve({ listError: $.model.listError }).run(ListClaudeChats.make()),
    Listed: ($, { chats }) => $.evolve({ chats, listError: "" }),
    ListFailed: ($, { reason }) => $.evolve({ listError: reason }),
    Read: ($, { messages, before, busy, asks }) => {
      // The newest page is read again and again, over the older ones already read. One that
      // no longer reaches them (much arrived meanwhile) takes their place, leaving no hole.
      const held = $.model.messages ?? []
      const read = new Set(messages.map((one) => one.id))
      const joins = before === "" || held.some((one) => read.has(one.id))
      const first = messages[0]?.at ?? ""
      const kept = joins ? held.filter((one) => !read.has(one.id) && one.at < first) : []
      return $.evolve({
        messages: [...kept, ...messages],
        before: kept.length === 0 ? before : $.model.before,
        busy: false,
        error: "",
        state: busy,
        asks: asks.filter((one) => !$.model.answered.includes(one.request)),
        // Taken up once it is at work, or has answered.
        awaiting: $.model.awaiting && busy === "" && messages.at(-1)?.mine === true,
      })
    },
    ReadOlder: ($, { messages, before }) => {
      const held = $.model.messages ?? []
      const have = new Set(held.map((one) => one.id))
      return $.evolve({
        messages: [...messages.filter((one) => !have.has(one.id)), ...held],
        before,
        older: false,
        error: "",
      })
    },
    Failed: ($, { reason }) => $.evolve({ error: reason, busy: false, older: false }),
    ClickedOlder: ($) =>
      $.model.older
        ? $.model
        : $.evolve({ older: true }).run(
            ReadOlderClaude.make({
              chat: $.props.chat,
              thread: "",
              before: $.model.before,
            }),
          ),
    Typed: ($, { thread, text }) => {
      const at = `${$.props.chat}/${thread}`
      const was = drafts.get(at)
      drafts.set(at, { text, id: was?.text === text ? was.id : "" })
      return thread === ""
        ? $.evolve({ main: { ...$.model.main, draft: text } })
        : $.evolve({ reply: { ...$.model.reply, draft: text } })
    },
    ClickedSend: ($, { thread }) => {
      const box = thread === "" ? $.model.main : $.model.reply
      if (box.sending || box.draft.trim() === "") return $.model
      const sending = { ...box, sending: true, unsent: "" }
      return (thread === "" ? $.evolve({ main: sending }) : $.evolve({ reply: sending })).run(
        PostClaudeMessage.make({
          chat: $.props.chat,
          thread,
          text: box.draft,
          id:
            box.failed?.text === box.draft
              ? box.failed.id
              : (drafts.get(`${$.props.chat}/${thread}`)?.id ?? ""),
        }),
      )
    },
    Sent: ($, { thread, text }) => {
      const { chat } = $.props
      // One for a thread since left has nothing here to clear.
      if (thread !== "" && thread !== $.props.thread) return $.model
      const box = thread === "" ? $.model.main : $.model.reply
      // What was typed while it went stays.
      const sent = {
        draft: box.draft === text ? "" : box.draft,
        sending: false,
        unsent: "",
        failed: null,
      }
      return thread === ""
        ? $.evolve({ main: sent, busy: true, awaiting: true }).run(
            ReadClaudeChat.make({ chat, thread: "" }),
          )
        : $.evolve({ reply: sent, threadBusy: true }).run(ReadClaudeThread.make({ chat, thread }))
    },
    SendFailed: ($, { thread, reason, text, id }) => {
      if (thread !== "" && thread !== $.props.thread) return $.model
      const box = thread === "" ? $.model.main : $.model.reply
      const failed = { ...box, sending: false, unsent: reason, failed: { text, id } }
      return thread === "" ? $.evolve({ main: failed }) : $.evolve({ reply: failed })
    },
  },
  subscriptions: () => [
    Subscription.make("claude-chat", "4 seconds", (every) =>
      Stream.tick(every).pipe(
        Stream.drop(1),
        Stream.map(() => M.Ticked()),
      ),
    ),
    Subscription.make("claude-beside", "15 seconds", (every) =>
      Stream.tick(every).pipe(
        Stream.drop(1),
        Stream.map(() => M.BesideTicked()),
      ),
    ),
    Subscription.make("claude-chats", "45 seconds", (every) =>
      Stream.tick(every).pipe(
        Stream.drop(1),
        Stream.map(() => M.ListTicked()),
      ),
    ),
  ],
  view: (h, model) => {
    const { chat, thread, now, narrow, folded } = h.props
    const listed = chat === "" && (folded || model.listError !== "")
    const open = model.chats?.find((one) => one.id === chat)

    const entry = (one: Chat) =>
      h.a
        .key(one.id)
        .class(
          "claude-chat flex min-h-row items-center gap-2 rounded-control px-2 text-13 text-ink no-underline hover:bg-hover",
          one.id === chat && "bg-hover",
        )
        .attr("href", href(claudeRoute(one.id)))
        .attr("aria-current", one.id === chat ? "page" : undefined)
        .children(
          chatMark(h, one),
          h.span
            .class(
              "truncate-1 min-w-0 flex-1",
              one.unread && "font-medium text-strong",
              one.archived && "text-muted",
            )
            .children(one.name),
          one.unread && unreadDot(h),
          one.archived && h.span.class("flex-none text-12 text-muted").children("archived"),
        )
    const group = (title: string, kind: Chat["kind"]) =>
      h.section
        .key(kind)
        .class("flex flex-col gap-1")
        .children(
          h.h2.class("px-2 pt-2 text-12 font-medium text-muted").children(title),
          ...(model.chats ?? [])
            .filter((one) => one.kind === kind)
            .toSorted((a, b) => Number(a.archived) - Number(b.archived))
            .map(entry),
        )

    const message = (one: Said, inThread = false) => {
      const under = [
        one.working && "Working…",
        one.ask !== "" &&
          h.a
            .key("ask")
            .class("claude-ask text-accent")
            .attr("href", one.ask)
            .attr("target", "_blank")
            .attr("rel", "noreferrer")
            .children("Needs you: answer in claude.ai"),
        !inThread &&
          h.a
            .key("thread")
            .class(
              "claude-thread text-muted hover:text-ink",
              one.replies === 0 &&
                "md:pointer-fine:invisible md:pointer-fine:group-hover/said:visible focus-visible:visible!",
            )
            .attr("href", href(claudeRoute(chat, one.id)))
            .children(
              one.replies === 0
                ? "Reply"
                : `${one.replies} ${one.replies === 1 ? "reply" : "replies"}`,
            ),
      ]
      // The thread it speaks of, over it, as claude.ai draws it.
      const about = inThread || one.about === "" ? "" : one.about
      const thread_ = model.items?.find((item) => item.thread === about)
      const tag =
        about !== "" &&
        h.a
          .key("about")
          .class(
            "claude-about flex max-w-full items-center gap-2 self-start text-12 text-muted no-underline hover:text-ink",
          )
          .attr("href", href(claudeRoute(chat, about)))
          .children(
            "↳",
            // Passing the words on is all this one says: one line.
            one.note === "Sent to" && "Sent to",
            thread_ !== undefined && stateMark(h, thread_.state),
            h.span
              .class("truncate-1 min-w-0")
              .children(thread_?.title ?? (one.note === "Sent to" ? "a thread" : "A thread")),
          )
      if (one.note === "Sent to" && tag)
        return h.div.key(one.id).class("flex min-w-0").children(tag)
      return h.div
        .key(one.id)
        .class("claude-message group/said flex min-w-0 flex-col gap-1", one.mine && "items-end")
        .children(
          tag,
          one.text === ""
            ? h.p
                .class("text-12 whitespace-pre-line text-muted")
                .children(
                  (inThread && one.note.includes("\n")
                    ? one.note.slice(one.note.indexOf("\n")).trim()
                    : one.note) || "Claude is waiting for you",
                )
            : h.div
                .class(
                  "max-w-full min-w-0 text-14 text-ink wrap-anywhere",
                  one.mine && "rounded-control bg-plate px-3 py-2",
                )
                .attr("title", new Date(one.at).toLocaleString())
                .children(Prose(h, readable(one.text), { noOutside: true })),
          one.files.length > 0 &&
            h.div
              .key("files")
              .class("claude-files flex min-w-0 flex-wrap gap-2")
              .children(
                ...one.files.map((file, at) =>
                  h.a
                    .key(String(at))
                    .class(
                      "claude-file max-w-full truncate-1 rounded-control border border-line px-2 py-1 text-12 text-ink no-underline hover:bg-hover",
                    )
                    .attr("href", file.url)
                    .attr("target", "_blank")
                    .attr("rel", "noreferrer")
                    .attr("title", `Open ${file.name} in claude.ai`)
                    .children(`↗ ${file.name}`),
                ),
              ),
          h.div.class("flex min-h-4 gap-3 text-12 text-muted").children(...under),
        )
    }

    const composer = (to: string) => {
      const box = to === "" ? model.main : model.reply
      return open?.archived === true
        ? h.p
            .class("claude-closed px-3 pb-4 text-center text-13 text-muted")
            .children("This one is archived.")
        : h.form
            .class("claude-composer mx-auto flex w-full max-w-chat flex-col gap-1 px-3 pb-3")
            .on("submit", M.ClickedSend({ thread: to }), { preventDefault: true })
            .children(
              box.unsent !== "" && Problem(h, box.unsent),
              h.div.class("compose-box flex items-end gap-2 rounded-box p-2").children(
                h.textarea
                  .class(
                    "claude-input compose-field min-h-control min-w-0 flex-1 resize-none border-0 bg-transparent px-2 text-14 text-strong placeholder:text-muted focus:outline-none",
                  )
                  .attr("rows", "1")
                  .attr(
                    "aria-label",
                    to === "" ? "Message" : task ? "Reply to task" : "Reply in thread",
                  )
                  .attr(
                    "placeholder",
                    to === ""
                      ? `Message ${open?.name ?? ""}`
                      : task
                        ? "Reply to task…"
                        : "Reply in thread…",
                  )
                  .value(box.draft)
                  .on("input", ({ value }) => M.Typed({ thread: to, text: value }))
                  .on(
                    "keydown",
                    ({ key, shift, meta, ctrl, composing }) =>
                      sends({ key, shift, meta, ctrl, composing })
                        ? M.ClickedSend({ thread: to })
                        : undefined,
                    { preventDefault: true },
                  ),
                Button(h, {
                  label: "Send",
                  type: "submit",
                  pending: box.sending,
                  hook: "claude-send",
                }),
              ),
            )
    }

    /** A short value on one line by its label; a long one, as a message is, in a well. */
    const field = (row: Card["rows"][number], at: number) =>
      row.value.length > 80 || row.value.includes("\n")
        ? h.div
            .key(String(at))
            .class(
              "claude-card-well max-h-96 overflow-auto rounded-control bg-fill px-3 py-2 text-13 whitespace-pre-wrap text-ink wrap-anywhere",
            )
            .attr("aria-label", row.label)
            .attr("tabindex", "0")
            .children(row.value)
        : h.div
            .key(String(at))
            .class("flex min-w-0 items-baseline gap-3 rounded-control bg-fill px-3 py-2")
            .children(
              h.span.class("flex-none text-12 text-muted").children(row.label),
              h.span
                .class("min-w-0 text-13 font-medium text-strong wrap-anywhere")
                .children(row.value),
            )

    /** A permission waiting on the person: what it would do, with its ids a fold away. */
    const card = (one: Card) => {
      const rest = one.rows.filter((row) => row.detail)
      return h.div
        .key(`ask:${one.request}`)
        .class(
          "claude-card flex w-full max-w-prose min-w-0 flex-col gap-3 rounded-box border border-line p-4",
        )
        .children(
          h.p.class("text-14 font-medium text-strong").children(one.title),
          h.div
            .class("flex flex-col gap-2")
            .children(...one.rows.filter((row) => !row.detail).map(field)),
          rest.length > 0 &&
            h.details
              .class("text-12 text-muted")
              .children(
                h.summary.class("cursor-pointer hover:text-ink").children("Show full request"),
                h.dl
                  .class("flex flex-col gap-1 pt-2")
                  .children(
                    ...rest.map((row, at) =>
                      h.div
                        .key(String(at))
                        .class("flex min-w-0 gap-3")
                        .children(
                          h.dt.class("flex-none").children(row.label),
                          h.dd.class("min-w-0 font-mono wrap-anywhere").children(row.value),
                        ),
                    ),
                  ),
              ),
          model.unanswered.startsWith(`${one.request}\n`) &&
            Problem(h, model.unanswered.slice(one.request.length + 1)),
          one.answerable
            ? h.div.class("flex justify-end gap-2").children(
                Button(h, { label: "Decline", hook: "claude-decline" }).on(
                  "click",
                  M.ClickedAnswer({ card: one, allow: false }),
                ),
                Button(h, {
                  kind: "primary",
                  label: "Allow once",
                  pending: model.answering === one.request,
                  hook: "claude-allow",
                }).on("click", M.ClickedAnswer({ card: one, allow: true })),
              )
            : h.a
                .class("text-13 text-accent")
                .attr("href", `https://claude.ai/code/${one.session.replace(/^cse_/, "session_")}`)
                .attr("target", "_blank")
                .attr("rel", "noreferrer")
                .children("Answer in claude.ai"),
        )
    }

    /** What passed between sessions, a run of it in one fold, closed until opened. */
    const relayed = (run: ReadonlyArray<Said>) =>
      h.details
        .key(`relay:${run[0]!.id}`)
        .class("claude-relay min-w-0 text-12 text-muted")
        .children(
          h.summary
            .class("cursor-pointer hover:text-ink")
            .children(
              run.length === 1
                ? run[0]!.note || "A message between sessions"
                : `${run.length} messages between sessions`,
            ),
          h.div.class("flex flex-col gap-2 pt-2").children(
            ...run.map((one) =>
              h.div
                .key(one.id)
                .class("flex min-w-0 flex-col gap-1 rounded-control border border-line px-3 py-2")
                .children(
                  h.p.class("text-12 text-muted").children(one.note),
                  h.div
                    .class("min-w-0 text-13 text-ink wrap-anywhere")
                    .children(Prose(h, readable(one.relay), { noOutside: true })),
                ),
            ),
          ),
        )

    const listedMessages = (said: ReadonlyArray<Said>, inThread: boolean) => {
      const out = []
      let run: Array<Said> = []
      for (const one of said) {
        if (inThread && one.routine && one.files.length === 0 && one.ask === "") continue
        if (one.relay !== "") {
          run.push(one)
          continue
        }
        if (run.length > 0) out.push(relayed(run))
        run = []
        out.push(message(one, inThread))
      }
      if (run.length > 0) out.push(relayed(run))
      return out
    }

    /** The task the open thread is, when it is one. */
    const task =
      open?.kind === "duet" ? model.items?.find((one) => one.thread === thread) : undefined
    const threadMessages = () =>
      h.div.class("flex flex-col gap-4").children(
        model.threadError !== "" && Problem(h, model.threadError),
        model.replies === null
          ? model.threadError === "" && Loading(h, "Loading the thread…")
          : h.div
              .class("flex flex-col gap-4")
              .children(...listedMessages(latest(model.replies), true)),
        ...model.threadAsks.map(card),
        (model.reply.sending ||
          model.items?.find((one) => one.thread === thread)?.state === "working") &&
          h.p
            .key("busy")
            .class("claude-busy flex items-center gap-2 text-13 text-muted")
            .attr("role", "status")
            .children(
              stateMark(h, "working"),
              model.reply.sending ? "Sending…" : "Claude is working…",
            ),
      )

    const conversation = () =>
      h.div
        .class(
          "claude-open flex min-h-0 min-w-0 flex-1 flex-col",
          (model.beside || thread !== "") && "max-md:hidden",
        )
        .children(
          // Drawn from the bottom up, so it stays at the newest as more arrives.
          h.div
            .class("flex min-h-0 flex-1 flex-col-reverse overflow-auto px-page py-3 max-md:px-3")
            .children(
              h.div.class("mx-auto flex w-full max-w-chat flex-col gap-4").children(
                model.before !== "" &&
                  h.div.class("self-center").children(
                    Button(h, {
                      label: model.older ? "Loading…" : "Older",
                      pending: model.older,
                      hook: "claude-older",
                    }).on("click", M.ClickedOlder()),
                  ),
                model.messages === null
                  ? model.error === "" && Loading(h, "Loading the chat…")
                  : model.messages.length === 0
                    ? h.p.class("text-13 text-muted").children("Nothing here yet.")
                    : h.div
                        .class("flex flex-col gap-4")
                        .children(...listedMessages(latest(model.messages), false)),
                model.error !== "" && Problem(h, model.error),
                ...model.asks.map(card),
                ((model.state !== "" && model.asks.length === 0) ||
                  model.awaiting ||
                  model.main.sending) &&
                  h.p
                    .key("busy")
                    .class(
                      "claude-busy flex items-center gap-2 self-start rounded-control border border-line px-3 py-2 text-13 text-muted",
                    )
                    .attr("role", "status")
                    .children(
                      stateMark(h, model.state === "waiting" ? "waiting" : "working"),
                      model.main.sending
                        ? "Sending…"
                        : model.state === "working"
                          ? "Claude is working…"
                          : model.state === "waiting"
                            ? "Waiting on you in claude.ai"
                            : "Sent. Waiting for Claude…",
                    ),
              ),
            ),
          composer(""),
        )

    const beside = open?.kind === "duet" ? "Tasks" : "Threads"
    const waiting = (model.items ?? []).filter((one) => one.state === "waiting").length
    return h.div.class(pageClass, "claude-page h-full").children(
      HeaderBar(h, {
        // The chat's own mark before its name.
        title:
          open === undefined
            ? "Claude"
            : h.span
                .class("claude-title flex min-w-0 items-center gap-2")
                .children(
                  chatMark(h, open),
                  h.span.class("truncate-1 min-w-0").children(open.name),
                ),
        titleText: open?.name ?? "Claude",
        back:
          narrow && thread !== ""
            ? { href: href(claudeRoute(chat)), label: open?.name ?? "the chat" }
            : narrow && chat !== ""
              ? { href: href(claudeRoute()), label: "Claude" }
              : null,
        controls:
          chat !== "" && narrow && thread === ""
            ? [
                Button(h, {
                  label: model.beside ? "Chat" : waiting > 0 ? `${beside} · ${waiting}` : beside,
                  hook: "claude-toggle-beside",
                }).on("click", M.ToggledBeside()),
              ]
            : [],
      }),
      h.div.class("flex min-h-0 flex-1").children(
        h.nav
          .class(
            "claude-chats hidden min-w-0 flex-1 flex-col gap-2 overflow-auto p-2 max-md:flex",
            listed && "flex!",
            chat !== "" && "max-md:hidden!",
          )
          .attr("aria-label", "Claude chats")
          .children(
            model.listError !== "" && Problem(h, model.listError),
            model.chats === null
              ? model.listError === "" && Loading(h, "Loading…")
              : [group("Duet", "duet"), group("Projects", "project")],
          ),
        chat === ""
          ? !listed &&
              h.p
                .class("m-auto text-13 text-muted max-md:hidden")
                .children("Pick a channel or a project in the sidebar.")
          : conversation(),
        chat !== "" &&
          h.aside
            .class(
              "claude-beside flex w-beside min-w-0 flex-none max-lg:w-beside-slim flex-col border-l border-line wrap-anywhere max-md:w-full max-md:border-l-0",
              !model.beside && thread === "" && "max-md:hidden",
            )
            .attr("aria-label", thread === "" ? beside : "Thread")
            .children(
              thread === ""
                ? Panel(h, {
                    name: beside,
                    items: model.items,
                    error: model.itemsError,
                    picked: model.picked,
                    toggled: model.toggled,
                    chat,
                    now,
                    pick: (id) => M.Picked({ id }),
                    toggle: (group) => M.ToggledGroup({ group }),
                  })
                : [
                    h.div
                      .key("head")
                      .class("flex items-center gap-2 border-b border-line px-3 py-2 text-13")
                      .children(
                        h.a
                          .class("claude-close text-muted no-underline hover:text-ink")
                          .attr("href", href(claudeRoute(chat)))
                          .children(`← ${beside}`),
                        h.span
                          .class("truncate-1 min-w-0 font-medium text-strong")
                          .children(
                            task
                              ? "Task"
                              : (model.items?.find((one) => one.thread === thread)?.title ??
                                  "Thread"),
                          ),
                      ),
                    task === undefined
                      ? h.div
                          .key("replies")
                          .class("flex min-h-0 flex-1 flex-col-reverse overflow-auto px-3 py-3")
                          .children(threadMessages())
                      : h.div
                          .key("task")
                          .class("flex min-h-0 flex-1 flex-col gap-4 overflow-auto px-3 py-3")
                          .children(TaskCard(h, task), threadMessages()),
                    composer(thread),
                  ],
            ),
      ),
    )
  },
})
