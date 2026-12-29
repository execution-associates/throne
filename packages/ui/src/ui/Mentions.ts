// "@" by a prompt, in a chat's composer and the new-agent form: the list to pick
// from, and the picked mentions drawn as chips under the field's own text.
import { Command, Component, Mount } from "effect/ui"
import type { Html } from "effect/ui/html"
import { Effect, Stream } from "effect"
import { Icon, type IconName } from "../icons.ts"
import {
  besideName,
  groupOf,
  type Mention,
  type MentionGroup,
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
const groupName: Readonly<Record<MentionGroup, string>> = {
  repo: "Repositories",
  "model:claude": "Claude Code",
  "model:omp-role": "Oh My Pi roles",
  "model:omp": "Oh My Pi",
  agent: "Agents",
  bot: "Bots",
  machine: "Machines",
}

/**
 * Words with their mentions and files ("[Image 1]") as chips. `over` draws them on
 * a field's own text: a chip's text keeps its place, unseen, and its face is drawn
 * inside the room that text takes, a little smaller, which leaves the chip its padding.
 */
export const Words = <M>(
  h: Html.H<M>,
  segments: ReadonlyArray<Segment | { readonly file: string }>,
  over = false,
) =>
  segments.map((one, index) => {
    if (typeof one === "string") return one
    const file = "file" in one
    const icon = file ? (one.file.startsWith("[Image") ? "image" : "file") : mentionIcon[one.kind]
    const chip = h.span.key(`m${index}`).class("mention")
    return (file ? chip : chip.attr("data-mention", one.token)).children(
      h.span
        .class("mention-held")
        .children(
          !file && h.span.class("mention-at").children(Icon(h, icon, { small: true }), "@"),
          file ? one.file : one.label,
        ),
      over &&
        h.span
          .class("mention-face")
          .attr("aria-hidden", "true")
          .children(
            Icon(h, icon, { small: true }),
            h.span.attr("data-label", file ? one.file.slice(1, -1) : one.label),
          ),
    )
  })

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
    /** Each harness's models under its own name, where the prompt still chooses one. */
    readonly byHarness?: boolean
    /** Said under the rows. */
    readonly note?: string | undefined
    /** The row whose tip shows, and what shows or hides one: a row cuts a long name short. */
    readonly tip: string | null
    readonly onTip: (id: string | null) => M
    readonly onHighlight: (index: number) => M
    readonly onPick: (mention: Mention) => M
  },
) => {
  const { id, rows, index, byHarness, note, place, tip, onTip, onHighlight, onPick } = options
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
        (at === 0 || groupOf(one) !== groupOf(rows[at - 1]!)) &&
          h.div
            .key(`group-${groupOf(one)}`)
            .class("px-3 pt-2 pb-1 text-11 text-muted")
            .attr("role", "presentation")
            .children(one.kind === "model" && !byHarness ? "Models" : groupName[groupOf(one)]),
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
      note !== undefined &&
        h.p.key("note").class("mention-note px-3 pt-1 pb-2 text-12 text-muted").children(note),
    )
}

/**
 * The chips under the field scroll with it once it is taller than it may grow. One
 * that wraps onto a second line is marked `data-split`: it has no one box for its face.
 * The rest have their faces fitted, for the same padding whatever the name's length.
 */
export const ScrollsWithField = Mount.makeStream("ChatScrollsWithField", {}, (node: HTMLElement) =>
  Stream.callback<never>(
    Effect.fnUntraced(function* () {
      yield* Effect.acquireRelease(
        Effect.sync(() => {
          const field = node.parentElement?.querySelector("textarea")
          const follow = () => {
            node.scrollTop = field?.scrollTop ?? 0
          }
          const fit = () => {
            for (const chip of node.querySelectorAll<HTMLElement>(".mention")) {
              chip.toggleAttribute("data-split", chip.getClientRects().length > 1)
              chip.style.removeProperty("--chip-text")
              const face = chip.querySelector(".mention-face")
              const [first, last] = [face?.firstElementChild, face?.lastElementChild]
              if (!first || !last || chip.hasAttribute("data-split")) continue
              const drawn = last.getBoundingClientRect().right - first.getBoundingClientRect().left
              const room = chip.getBoundingClientRect().width
              // The longer the name, the more room a smaller one leaves: it grows into what is over.
              const spare = drawn > room - 6 ? room - 6 : drawn < room - 10 ? room - 10 : drawn
              if (drawn > 0 && spare !== drawn)
                chip.style.setProperty("--chip-text", `${(0.87 * spare) / drawn}em`)
            }
          }
          follow()
          fit()
          const edits = new MutationObserver(fit)
          edits.observe(node, { childList: true, characterData: true, subtree: true })
          const sizes = new ResizeObserver(fit)
          sizes.observe(node)
          document.fonts?.addEventListener("loadingdone", fit)
          field?.addEventListener("scroll", follow, { passive: true })
          return () => {
            edits.disconnect()
            sizes.disconnect()
            document.fonts?.removeEventListener("loadingdone", fit)
            field?.removeEventListener("scroll", follow)
          }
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
