// A peek: an agent, a bot or a terminal over the page, from the button that a
// sidebar row shows under the pointer. A moment on the button shows it, and it
// stays while the pointer is on the button or on the peek itself. A click in the
// peek keeps it open, to type in, until it is closed. A mouse's click on the button
// goes to the page, as one anywhere on the row does; a tap or the keyboard, which
// can't rest on it, opens the peek kept. It holds the chat or the terminal alone, one
// or the other as on its page, and its title goes to the page itself.
import { Command, type View } from "effect/ui"
import type { Html } from "effect/ui/html"
import { Effect, Queue, Schema, Stream } from "effect"
import { type Peek, peekOpen } from "../domain/peek.ts"
import { Icon } from "../icons.ts"
import { AppMessage } from "../messages.ts"
import { buttonClass, HeaderMenuButton } from "../ui/Button.ts"
import { Modal } from "../ui/Modal.ts"
import { Segmented } from "../ui/Segmented.ts"
import { cx } from "../ui/cx.ts"
import { Tide } from "../spindrift/Tide.ts"

/** How long the pointer rests on the button before the peek shows. */
export const peekAfter = "400 millis"

/** How long a peek is on screen before the finished turn it shows counts as seen. */
export const peekSeenAfter = "3 seconds"

/** What the peek's box is marked, for the keys to land in it (FocusLanding). */
export const peekLanding = (target: string): string => `peek:${target}`

/**
 * A row's peek button, in the place and at the size of a list's ⋯. It is a link to
 * the row's page, so that a click for a new tab or window works on it too.
 */
export const PeekButton = (
  h: Html.H<AppMessage>,
  title: string,
  target: string,
  href: string,
  /** The folded rail's menu it is in. */
  from?: string,
) => {
  const at = from === undefined ? { target } : { target, from }
  return (
    h.a
      .class(
        "row-peek inline-grid h-6 w-8 flex-none cursor-pointer place-items-center rounded-input text-muted",
        "hover:bg-hover hover:text-strong focus-visible:text-strong",
      )
      .attr("href", href)
      .attr("role", "button")
      // The link's own drag would take the press from a pinned row's.
      .attr("draggable", "false")
      .attr("aria-label", `Peek at ${title}`)
      .attr("aria-haspopup", "dialog")
      .attr("data-peek", target)
      // A finger has no hover: its tap is the click.
      .on("pointerenter", ({ pointerType }) =>
        pointerType === "touch" ? undefined : AppMessage.EnteredPeek(at),
      )
      .on(
        "click",
        ({ pointerType, alt, ctrl, meta, shift }) =>
          alt || ctrl || meta || shift
            ? undefined
            : pointerType === "touch" || pointerType === ""
              ? AppMessage.KeptPeek(at)
              : AppMessage.LeftForPeeked({ target }),
        { preventDefault: true },
      )
      // Enter clicks a link; Space, which a button takes too, does not.
      .on("keydown", ({ key }) => (key === " " ? AppMessage.KeptPeek(at) : undefined), {
        preventDefault: true,
      })
      .children(Icon(h, "eye"))
  )
}

/** How long the pointer has to get from the button to the peek, or back, before the peek goes. */
const crossingMs = 300

/**
 * Says when the pointer has left: a peek still waiting, as soon as it is off the
 * button; one on screen, once it has been off both the button and the peek for a
 * moment, with the other row's button it is on by then, if any. The page is
 * watched, not the button: a row that moves or goes as its list changes never
 * says it was left.
 */
export const leftPeek = (target: string, shown: boolean, from?: string) =>
  Stream.callback<ReturnType<typeof AppMessage.LeftPeek>>(
    Effect.fnUntraced(function* (left) {
      yield* Effect.acquireRelease(
        Effect.sync(() => {
          let going: ReturnType<typeof setTimeout> | undefined
          let onto: string | null = null
          /** The folded rail's menu that button is in. */
          let menu: string | undefined
          // A peek from a folded rail's menu stays while the pointer is anywhere in that menu.
          const holding =
            from === undefined ? ".peek" : `.peek, .strip-menu-popup[data-section="${from}"]`
          const say = () =>
            Queue.offerUnsafe(
              left,
              AppMessage.LeftPeek({ target, onto, ...(menu === undefined ? {} : { from: menu }) }),
            )
          const off = () => {
            if (!shown) say()
            else going ??= setTimeout(say, crossingMs)
          }
          const moved = (event: PointerEvent) => {
            const at = event.target instanceof Element ? event.target : null
            const button = at?.closest("[data-peek]")?.getAttribute("data-peek") ?? null
            // The row of the page on screen has no button: its click took it from under the pointer.
            const row = at?.closest("[data-peeked]")?.getAttribute("data-peeked")
            const held = shown && (button === null || button === target) && at?.closest(holding)
            if (button === target || row === target || held) {
              clearTimeout(going)
              going = undefined
              return
            }
            onto = button
            menu =
              button === null
                ? undefined
                : (at?.closest(".strip-menu-popup")?.getAttribute("data-section") ?? undefined)
            off()
          }
          const out = () => {
            onto = null
            menu = undefined
            off()
          }
          document.addEventListener("pointermove", moved, { capture: true, passive: true })
          document.documentElement.addEventListener("pointerleave", out)
          window.addEventListener("blur", out)
          return () => {
            clearTimeout(going)
            document.removeEventListener("pointermove", moved, { capture: true })
            document.documentElement.removeEventListener("pointerleave", out)
            window.removeEventListener("blur", out)
          }
        }),
        (stop) => Effect.sync(stop),
      )
    }),
  )

/** What Escape closes before the peek it is over or in: a menu, a picker, a dialog, or the @ list of the box being typed in. */
const above = (): boolean =>
  document.querySelector(".menu:not(.strip-menu-popup), .picker-popup, .modal-popup:not(.peek)") !==
    null || document.activeElement?.matches('[aria-activedescendant^="mentions-"]') === true

/**
 * Escape, wherever the keys are: taken before the chat or terminal that has them, in the
 * peek or on the page under it, so it closes the peek and never interrupts an agent.
 */
export const escapedPeek = Stream.callback<ReturnType<typeof AppMessage.ClosedPeek>>(
  Effect.fnUntraced(function* (closed) {
    yield* Effect.acquireRelease(
      Effect.sync(() => {
        const take = (event: KeyboardEvent) => {
          if (event.key !== "Escape" || event.isComposing) return
          if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
          if (above()) return
          event.preventDefault()
          event.stopPropagation()
          Queue.offerUnsafe(closed, AppMessage.ClosedPeek())
        }
        window.addEventListener("keydown", take, { capture: true })
        return () => window.removeEventListener("keydown", take, { capture: true })
      }),
      (stop) => Effect.sync(stop),
    )
  }),
)

/**
 * Opens the ☰'s menu once the peek, just kept, has the focus: it takes that as it becomes a
 * modal, and a menu open by then would lose it and close. With no pointer (0, 0: the
 * keyboard), it opens under the button.
 */
export const PeekMenuAt = Command.make(
  "PeekMenuAt",
  { args: { target: Schema.String, x: Schema.Number, y: Schema.Number } },
  ({ target, x, y }) =>
    Effect.callback<ReturnType<typeof AppMessage.OpenedPeekMenu>>((resume) => {
      const until = performance.now() + 500
      let frame = 0
      const look = () => {
        const peek = document.querySelector('.peek[aria-modal="true"]')
        if (peek?.contains(document.activeElement) !== true && performance.now() < until) {
          frame = requestAnimationFrame(look)
          return
        }
        const box = document.querySelector(".peek .header-menu")?.getBoundingClientRect()
        const at =
          x === 0 && y === 0 ? { x: box?.left ?? 16, y: box?.bottom ?? 52, keys: true } : { x, y }
        resume(Effect.succeed(AppMessage.OpenedPeekMenu({ target, ...at })))
      }
      look()
      return Effect.sync(() => cancelAnimationFrame(frame))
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
    open: shown !== undefined && peekOpen(peek),
    onClose: AppMessage.ClosedPeek(),
    onGone: AppMessage.GonePeek(),
    passive: !kept && peek?.held !== true,
    // The keys go where the click that kept it went (FocusLanding for its button's).
    initialFocus: false,
    popupClass: cx(
      "peek flex flex-col overflow-hidden",
      peek?.from !== undefined && "peek-beside-menu",
    ),
    content: (dialog) => {
      if (peek === null || shown === undefined) return []
      const link = h.a
        .class("peek-title min-w-0 truncate-1 text-16 font-medium text-strong hover:underline")
        .attr("href", shown.href)
        .attr("title", `Open ${shown.title}`)
      const views = shown.views
      // Used, by a click or the keys: it stays.
      const used = () => (kept ? undefined : AppMessage.UsedPeek({ target: peek.target }))
      return [
        ground,
        h.header
          .class(
            "bar peek-head isolate relative flex h-bar flex-none items-center gap-2 border-b border-line bg-plate-deep pl-4 pr-3",
          )
          .on("focusin", used)
          .on("click", used)
          .children(
            Tide(h),
            dialog.title(h.h2.class("flex min-w-0 flex-1")).children(
              // Its page may be the one under it: going there closes it either way.
              link.on("click", shown.press ?? AppMessage.ClosedPeek()).children(shown.title),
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
            // Its row's menu: what a right click on the row has.
            HeaderMenuButton(h, `More for ${shown.title}`, (x, y) =>
              AppMessage.OpenedPeekMenu({ target: peek.target, x, y }),
            ),
            dialog
              .close(h.button.class("peek-close", buttonClass("icon")))
              .attr("aria-label", "Close")
              .children(Icon(h, "close")),
          ),
        h.div
          .key(peek.target)
          .class("peek-body ground flex min-h-0 min-w-0 flex-1 flex-col")
          .attr("data-landing", peekLanding(peek.target))
          .on("focusin", used)
          .on("click", used)
          .children(shown.body),
      ]
    },
  })
}
