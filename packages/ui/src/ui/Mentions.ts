// "@" by a prompt, in a chat's composer and the new-agent form: the list to pick
// from, and the picked mentions drawn as chips under the field's own text.
import { Command, Component, Mount } from "effect/ui"
import type { Html } from "effect/ui/html"
import { Effect, Stream } from "effect"
import { Icon, type IconName } from "../icons.ts"
import {
  besideName,
  type Mention,
  type MentionKind,
  nameParts,
  type Segment,
} from "../domain/mentions.ts"
import { cx } from "./cx.ts"
import { Tip } from "./Tip.ts"

const mentionIcon: Readonly<Record<MentionKind, IconName>> = {
  repo: "folder",
  model: "ai",
  agent: "prompt",
  bot: "bots",
  machine: "machine",
}
const mentionGroup: Readonly<Record<MentionKind, string>> = {
  repo: "Repositories",
  model: "Models",
  agent: "Agents",
  bot: "Bots",
  machine: "Machines",
}

/** Words with their mentions as chips. The @ keeps its width under the icon, so a chip lies exactly over the field's own text. */
export const Words = <M>(h: Html.H<M>, segments: ReadonlyArray<Segment>) =>
  segments.map((one, index) =>
    typeof one === "string"
      ? one
      : h.span
          .key(`m${index}`)
          .class("mention")
          .attr("data-mention", one.token)
          .children(
            h.span
              .class("mention-at")
              .children(Icon(h, mentionIcon[one.kind], { small: true }), "@"),
            one.label,
          ),
  )

export const mentionListId = (id: string) => `mentions-${id.replaceAll(/[^A-Za-z0-9_-]/g, "-")}`

const tipOf = (one: Mention) => `mention:${one.token}`

/** All of what a row names: a model with its provider, a repository's path, an agent and its address. */
const fullName = (one: Mention) =>
  one.detail.includes(one.label) ? one.detail : `${one.label} · ${one.detail}`

/** The @ list by a prompt: each kind's rows under its name. `place` says where it stands. */
export const MentionList = <M>(
  h: Html.H<M>,
  options: {
    readonly id: string
    readonly rows: ReadonlyArray<Mention>
    readonly index: number
    readonly place: string
    /** The row whose tip shows, and what shows or hides one: a row cuts a long name short. */
    readonly tip: string | null
    readonly onTip: (id: string | null) => M
    readonly onHighlight: (index: number) => M
    readonly onPick: (mention: Mention) => M
  },
) => {
  const { id, rows, index, place, tip, onTip, onHighlight, onPick } = options
  return h.div
    .key("mentions")
    .class(
      cx(
        "mention-list overflow-y-auto rounded-surface border border-faint bg-surface-deep py-1 shadow-float",
        place,
      ),
    )
    .attr("id", mentionListId(id))
    .attr("role", "listbox")
    .attr("aria-label", "Mention")
    .children(
      rows.flatMap((one, at) => [
        one.kind !== rows[at - 1]?.kind &&
          h.div
            .key(`group-${one.kind}`)
            .class("px-3 pt-2 pb-1 text-11 text-muted")
            .attr("role", "presentation")
            .children(mentionGroup[one.kind]),
        Tip(h, {
          id: tipOf(one),
          shown: tip,
          onOpen: onTip(tipOf(one)),
          // One row may close after the next has opened: it closes only its own.
          onClose: onTip(tip === tipOf(one) ? null : tip),
          align: "end",
          content: fullName(one),
          trigger: (tooltip) =>
            tooltip
              .trigger(
                h.button.class(
                  cx(
                    "mention-item flex h-menu-item w-full cursor-pointer items-center gap-3 px-3 text-left text-13 text-strong",
                    at === index && "bg-accent-tint",
                  ),
                ),
              )
              .attr("id", `${mentionListId(id)}-${at}`)
              .attr("type", "button")
              .attr("tabindex", "-1")
              .attr("role", "option")
              .attr("aria-label", [one.label, besideName(one)].filter(Boolean).join(", "))
              .attr("aria-selected", at === index ? "true" : "false")
              .on("pointermove", () => (at === index ? undefined : onHighlight(at)))
              .on("click", onPick(one))
              .children(
                h.span
                  .class("flex flex-none text-muted")
                  .children(Icon(h, mentionIcon[one.kind], { small: true })),
                h.span
                  .class("mention-name flex min-w-0")
                  .children(
                    h.span.class("truncate-1 min-w-0").children(nameParts(one)[0]),
                    h.span.class("flex-none").children(nameParts(one)[1]),
                  ),
                h.span
                  .class("mention-detail truncate-1 ml-auto min-w-0 text-12 text-muted")
                  .children(besideName(one)),
              ),
        }),
      ]),
    )
}

/** The chips under the field scroll with it once it is taller than it may grow. */
export const ScrollsWithField = Mount.makeStream("ChatScrollsWithField", {}, (node: HTMLElement) =>
  Stream.callback<never>(
    Effect.fnUntraced(function* () {
      yield* Effect.acquireRelease(
        Effect.sync(() => {
          const field = node.parentElement?.querySelector("textarea")
          const follow = () => {
            node.scrollTop = field?.scrollTop ?? 0
          }
          follow()
          field?.addEventListener("scroll", follow, { passive: true })
          return () => field?.removeEventListener("scroll", follow)
        }),
        (stop) => Effect.sync(stop),
      )
    }),
  ),
)

/** Brings the @ list's highlighted row into view once it is drawn. */
export const RevealMention = Command.make("app/RevealMention", {}, () =>
  Effect.promise(
    () =>
      new Promise<typeof Component.noop>((done) =>
        requestAnimationFrame(() => {
          document
            .querySelector('.mention-list [aria-selected="true"]')
            ?.scrollIntoView({ block: "nearest" })
          done(Component.noop)
        }),
      ),
  ),
)
