// A peek: an agent, a bot or a terminal over the page, from the button that a
// sidebar row shows under the pointer. A second on the button shows it, and it
// goes as the pointer leaves the button. A click on the button keeps it open,
// to scroll and type in, until it is closed. It holds the chat or the terminal
// alone, one or the other as on its page, and its title goes to the page itself.
import type { View } from "effect/ui"
import type { Html } from "effect/ui/html"
import { Effect, Queue, Stream } from "effect"
import type { Peek } from "../domain/peek.ts"
import { Icon } from "../icons.ts"
import { AppMessage } from "../messages.ts"
import { buttonClass } from "../ui/Button.ts"
import { Modal } from "../ui/Modal.ts"
import { Segmented } from "../ui/Segmented.ts"
import { Tide } from "../spindrift/Tide.ts"

/** How long the pointer rests on the button before the peek shows. */
export const peekAfter = "1 second"

/** What the peek's box is marked, for the keys to land in it (FocusLanding). */
export const peekLanding = (target: string): string => `peek:${target}`

/** Whether a peek is on screen. */
export const peekOpen = (peek: Peek | null): peek is Peek =>
  peek !== null && (peek.stage === "shown" || peek.stage === "kept")

/** A row's peek button, in the place and at the size of a list's ⋯. */
export const PeekButton = (h: Html.H<AppMessage>, title: string, target: string) =>
  h.button
    .class(
      "row-peek inline-grid h-6 w-8 flex-none cursor-pointer place-items-center rounded-input text-muted",
      "hover:bg-hover hover:text-strong focus-visible:text-strong",
    )
    .attr("type", "button")
    .attr("aria-label", `Peek at ${title}`)
    .attr("aria-haspopup", "dialog")
    .attr("data-peek", target)
    // A finger has no hover: its tap is the click.
    .on("pointerenter", ({ pointerType }) =>
      pointerType === "touch" ? undefined : AppMessage.EnteredPeek({ target }),
    )
    .on("click", AppMessage.KeptPeek({ target }))
    .children(Icon(h, "eye"))

/**
 * Says once the pointer is off a target's button. The page is watched, not the
 * button: a row that moves or goes as its list changes never says it was left.
 */
export const leftPeek = (target: string) =>
  Stream.callback<ReturnType<typeof AppMessage.LeftPeek>>(
    Effect.fnUntraced(function* (left) {
      yield* Effect.acquireRelease(
        Effect.sync(() => {
          const say = () => Queue.offerUnsafe(left, AppMessage.LeftPeek({ target }))
          const moved = (event: PointerEvent) => {
            const over =
              event.target instanceof Element ? event.target.closest("[data-peek]") : null
            if (over?.getAttribute("data-peek") !== target) say()
          }
          document.addEventListener("pointermove", moved, { capture: true, passive: true })
          document.documentElement.addEventListener("pointerleave", say)
          window.addEventListener("blur", say)
          return () => {
            document.removeEventListener("pointermove", moved, { capture: true })
            document.documentElement.removeEventListener("pointerleave", say)
            window.removeEventListener("blur", say)
          }
        }),
        (stop) => Effect.sync(stop),
      )
    }),
  )

export interface PeekViewOptions {
  readonly title: string
  /** Its page. */
  readonly href: string
  /** Sent as the title is clicked, beside the link's own navigation. */
  readonly press?: AppMessage
  /** Chat or Terminal, where it has both, and what picks each. */
  readonly views?: {
    readonly on: "chat" | "terminal"
    readonly pick: (view: "chat" | "terminal") => AppMessage
  }
  readonly body: View.Content<AppMessage, never>
}

/** The peek itself; `shown` is undefined while there is none, or what it was of has gone. */
export const PeekView = (
  h: Html.H<AppMessage>,
  peek: Peek | null,
  shown: PeekViewOptions | undefined,
  /** What its page has behind it: the window's backdrop, when it has one. */
  ground: View.Input<AppMessage, never>,
) => {
  const kept = peek?.stage === "kept"
  return Modal(h, {
    key: "peek",
    open: shown !== undefined,
    onClose: AppMessage.ClosedPeek(),
    passive: !kept,
    popupClass: "peek flex flex-col overflow-hidden",
    content: (dialog) => {
      if (peek === null || shown === undefined) return []
      const link = h.a
        .class("peek-title min-w-0 truncate-1 text-16 font-medium text-strong hover:underline")
        .attr("href", shown.href)
        .attr("title", `Open ${shown.title}`)
      const views = shown.views
      return [
        ground,
        h.header
          .class(
            "bar peek-head isolate relative flex h-bar flex-none items-center gap-2 border-b border-line bg-plate-deep pl-4 pr-3",
          )
          .children(
            Tide(h),
            dialog
              .title(h.h2.class("flex min-w-0 flex-1"))
              .children(
                (shown.press === undefined ? link : link.on("click", shown.press)).children(
                  shown.title,
                ),
              ),
            views !== undefined &&
              Segmented(h, {
                label: "Show",
                hook: "mode-toggle",
                items: (["chat", "terminal"] as const).map((view) => ({
                  label: view === "chat" ? "Chat" : "Terminal",
                  icon: view,
                  on: views.on === view,
                  message: views.pick(view),
                })),
              }),
            dialog
              .close(h.button.class("peek-close", buttonClass("icon")))
              .attr("aria-label", "Close")
              .children(Icon(h, "close")),
          ),
        h.div
          .key(peek.target)
          .class("peek-body ground flex min-h-0 min-w-0 flex-1 flex-col")
          .attr("data-landing", peekLanding(peek.target))
          // Only looked at until it is kept: nothing in it takes the keys.
          .attr("inert", kept ? undefined : "")
          .children(shown.body),
      ]
    },
  })
}
