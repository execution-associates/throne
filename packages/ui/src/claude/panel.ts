// What stands beside a chat: a project's threads or a Duet channel's tasks, by where each stands.
import type { Html } from "effect/ui/html"
import { ago } from "../domain/time.ts"
import { Problem } from "../jobs/parts.ts"
import { claudeRoute, href } from "../routes.ts"
import { Loading } from "../ui/Loading.ts"
import type { Item } from "./client.ts"
import { unreadDot } from "./mark.ts"

/** The headings, in order; a `shut` one starts closed. */
const groups = [
  { group: "important", title: "Important", shut: false },
  { group: "waiting", title: "Waiting on you", shut: false },
  { group: "working", title: "Working", shut: false },
  { group: "open", title: "Idle", shut: false },
  { group: "later", title: "Can wait", shut: true },
  { group: "done", title: "Done", shut: true },
  { group: "resolved", title: "Resolved", shut: true },
  { group: "archived", title: "Archived", shut: true },
] as const

const stateWords = {
  waiting: "Needs you",
  review: "Ready for review",
  working: "Working",
  open: "Idle",
  done: "Done",
}

/** Where a thread or task stands, as a small ring: it turns while it is being worked on. */
export const stateMark = <M>(h: Html.H<M>, state: Item["state"]) =>
  h.span
    .class("claude-state inline-block size-3 flex-none rounded-full")
    .attr("data-state", state)
    .attr("role", "img")
    .attr("aria-label", stateWords[state])

/** A step's mark: done, being done or waiting, not begun. */
const stepMark = (state: string) =>
  state === "completed" ? "✓" : state === "in_progress" || state === "paused" ? "◐" : "○"

/** A task: what it is, where it stands, and its steps, the finished ones folded away. */
export const TaskCard = <M>(h: Html.H<M>, task: Item) => {
  const step = (one: Item["steps"][number], at: number) =>
    h.li
      .key(String(at))
      .class("flex gap-2 text-13", one.state === "completed" && "text-muted")
      .children(
        h.span.class("flex-none").attr("aria-label", one.state).children(stepMark(one.state)),
        h.span.class("min-w-0").children(one.text),
      )
  const done = task.steps.filter((one) => one.state === "completed")
  const rest = task.steps.filter((one) => one.state !== "completed")
  return h.div
    .class("claude-task flex flex-col gap-3")
    .children(
      h.div
        .class("flex flex-col gap-2 rounded-control bg-plate p-3")
        .children(
          h.h3.class("text-16 font-medium text-strong").children(task.title),
          task.about !== "" && h.p.class("text-13 text-ink").children(task.about),
          task.line !== "" && h.p.class("text-12 text-muted").children(task.line),
        ),
      done.length > 0 &&
        h.details
          .class("px-1 text-13 text-muted")
          .children(
            h.summary
              .class("cursor-pointer")
              .children(`${done.length} earlier ${done.length === 1 ? "step" : "steps"}`),
            h.ol.class("flex flex-col gap-2 pt-2").children(...done.map(step)),
          ),
      rest.length > 0 && h.ol.class("flex flex-col gap-2 px-1").children(...rest.map(step)),
    )
}

export const Panel = <M>(
  h: Html.H<M>,
  o: {
    readonly name: "Tasks" | "Threads"
    readonly items: ReadonlyArray<Item> | null
    readonly error: string
    readonly picked: string
    /** The headings opened or closed by hand. */
    readonly toggled: ReadonlyArray<string>
    readonly chat: string
    readonly now: number
    readonly pick: (id: string) => M
    readonly toggle: (group: string) => M
  },
) => {
  const picked = o.items?.find((one) => one.id === o.picked)
  const head = (title: string) =>
    h.h2
      .key("head")
      .class("border-b border-line px-3 py-2 text-13 font-medium text-strong")
      .children(title)

  if (picked)
    return [
      h.button
        .key("back")
        .class(
          "claude-back cursor-pointer border-b border-line px-3 py-2 text-left text-13 text-muted hover:text-ink",
        )
        .attr("type", "button")
        .on("click", o.pick(""))
        .children(`← ${o.name}`),
      h.div
        .key("task")
        .class("flex min-h-0 flex-1 flex-col overflow-auto p-3")
        .children(TaskCard(h, picked)),
    ]

  const row = (one: Item) => {
    const inner = [
      h.span
        .class("flex min-w-0 items-center gap-2")
        .children(
          stateMark(h, one.state),
          h.span
            .class("truncate-1 min-w-0 flex-1 text-13", one.unread && "font-medium text-strong")
            .children(one.title),
          one.unread && unreadDot(h),
          one.at !== "" &&
            h.span.class("flex-none text-11 text-muted").children(ago(o.now, Date.parse(one.at))),
        ),
      (one.status !== "" || one.line !== "") &&
        h.span
          .class("truncate-1 pl-6 text-12 text-muted")
          .children(
            one.status !== "" &&
              h.span.class("claude-status").attr("data-state", one.state).children(one.status),
            one.status !== "" && one.line !== "" && " · ",
            one.line,
          ),
      one.outputs > 0 &&
        h.span
          .class("claude-outputs ml-6 self-start rounded-control bg-plate px-2 text-11 text-muted")
          .children(`${one.outputs} ${one.outputs === 1 ? "artifact" : "artifacts"}`),
    ]
    const look =
      "claude-item flex w-full min-w-0 cursor-pointer flex-col rounded-control px-2 py-2 text-left text-ink no-underline hover:bg-hover"
    // Its thread opens beside the chat, to be read and answered; a task with none opens here.
    return one.thread !== ""
      ? h.a
          .key(one.id)
          .class(look)
          .attr("href", href(claudeRoute(o.chat, one.thread)))
          .children(...inner)
      : h.button
          .key(one.id)
          .class(look)
          .attr("type", "button")
          .on("click", o.pick(one.id))
          .children(...inner)
  }

  return [
    head(o.name),
    h.div
      .key("list")
      .class("claude-items flex min-h-0 flex-1 flex-col gap-3 overflow-auto p-2")
      .children(
        o.error !== "" && Problem(h, o.error),
        o.items === null
          ? o.error === "" && Loading(h, "Loading…")
          : o.items.length === 0
            ? h.p.class("px-2 text-13 text-muted").children(`No ${o.name.toLowerCase()} here.`)
            : groups.map(({ group, title, shut }) => {
                const of = o.items!.filter((one) => one.group === group)
                if (of.length === 0) return false
                const open = shut === o.toggled.includes(group)
                return h.section
                  .key(group)
                  .class("flex flex-col")
                  .children(
                    h.button
                      .class(
                        "claude-group cursor-pointer px-2 text-left text-12 text-muted hover:text-ink",
                      )
                      .attr("type", "button")
                      .attr("aria-expanded", open ? "true" : "false")
                      .on("click", o.toggle(group))
                      .children(`${title} · ${of.length}`),
                    ...(open ? of.map(row) : []),
                  )
              }),
      ),
  ]
}
