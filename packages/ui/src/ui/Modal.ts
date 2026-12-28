// Every modal: the ui-kit's headless Dialog with throne's look. The kit owns
// what a hand-rolled <dialog> got wrong: a press outside the popup, Escape and
// Android's back each ask to close, focus moves in on open and back to where
// it was on close, and Tab stays inside. The caller owns whether it is open,
// and gets one message for every way of asking to close.
import type { View } from "effect/ui"
import type { Html } from "effect/ui/html"
import { Dialog } from "effect/ui/kit"
import { cx } from "./cx.ts"

/** The parts a Dialog's view closure receives. */
export type DialogParts = Parameters<Parameters<typeof Dialog>[1]["view"]>[0]

/** The panel itself: a plate over the page, as wide as a dialog. */
export const modalPopupClass =
  "w-dialog max-w-full min-w-0 rounded-surface border border-faint bg-surface-deep text-ink shadow-float"

export interface ModalOptions<Msg> {
  /** Distinguishes two modals drawn by one parent. */
  readonly key: string
  readonly open: boolean
  /** Sent for a press outside, Escape, the close part and the browser's back. */
  readonly onClose: Msg
  /** Classes for the popup, after the plate's own. */
  readonly popupClass?: string
  /**
   * Where the popup sits: centred by default; near the top, so it grows
   * downwards (search); near the top and a full-screen sheet on a phone; or
   * a panel down the right edge, full height (a task beside its list).
   */
  readonly place?: "center" | "top" | "sheet" | "side"
  /** False leaves focus where it is on open (the field inside autofocuses itself). */
  readonly initialFocus?: boolean
  /** The control to return focus to, including when a pointer press did not focus it. */
  readonly triggerId?: string
  /**
   * Over the page without taking it: outside the popup the page keeps the
   * pointer, the keys and the focus, and there is no backdrop. Escape still closes it. Turned off while
   * open, it becomes a modal like any other with its content as it was.
   */
  readonly passive?: boolean
  /** Sent once it has gone from the screen, its way out over. */
  readonly onGone?: Msg
  readonly content: (dialog: DialogParts) => View.Content<Msg, never> | ReadonlyArray<unknown>
}

export const Modal = <Msg>(h: Html.H<Msg>, options: ModalOptions<Msg>) =>
  Dialog(h, {
    key: options.key,
    props: {
      open: options.open,
      ...(options.triggerId ? { triggerId: options.triggerId } : {}),
      ...(options.initialFocus === undefined ? {} : { initialFocus: options.initialFocus }),
      ...(options.passive === true
        ? { modal: false, disablePointerDismissal: true, initialFocus: false }
        : {}),
    },
    onEmit: {
      RequestedOpen: () => undefined,
      RequestedClose: () => options.onClose,
      Settled: ({ open }) => (open ? undefined : options.onGone),
    },
    // A box of no layout of its own, so a closed modal leaves nothing behind.
    view: (dialog) =>
      h.div.class("modal contents").children(
        dialog.portal(h.div)?.children(
          dialog.backdrop(
            h.div.class(
              "modal-backdrop fixed inset-0",
              options.passive === true ? "pointer-events-none" : "bg-surface-deep/70",
            ),
          ),
          dialog
            .viewport(
              h.div.class(
                "modal-viewport fixed inset-0 flex overflow-y-auto",
                options.place === "side" ? "items-stretch justify-end p-0" : "justify-center p-4",
                options.place === undefined || options.place === "center"
                  ? "items-center max-md:p-3"
                  : options.place !== "side" && "items-start pt-8",
                options.place === "top" && "max-md:p-3",
                options.place === "sheet" && "max-md:p-0",
                options.passive === true && "pointer-events-none",
              ),
            )
            // The safe areas (app.css) tell a full-screen sheet from a floating dialog by it.
            .attr("data-place", options.place ?? "center")
            .children(
              dialog
                .popup(
                  h.div.class(
                    cx("modal-popup pointer-events-auto", modalPopupClass, options.popupClass),
                  ),
                )
                .children(options.content(dialog) as View.Content<Msg, never>),
            ),
        ),
      ),
  })
