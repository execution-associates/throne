// The sidebar's section heads stay at the top while their rows scroll under them, and have no
// colour of their own: the rows are cut off where they pass under one, so the rail shows there
// as it is everywhere else.
import { Mount } from "effect/ui"
import { Effect, Stream } from "effect"

/** Cuts from each section's body what its head covers. */
const clip = (scroller: HTMLElement) => {
  for (const head of scroller.querySelectorAll<HTMLElement>(".rail-section > .rail-head")) {
    const bottom = head.getBoundingClientRect().bottom
    for (let body = head.nextElementSibling; body; body = body.nextElementSibling) {
      const element = body as HTMLElement
      const under = bottom - element.getBoundingClientRect().top
      element.style.clipPath = under > 0.5 ? `inset(${under}px 0 0 0)` : ""
    }
  }
}

export const ClipUnderHeads = Mount.makeStream("RailClipUnderHeads", {}, (node: HTMLElement) =>
  Stream.callback<never>(
    Effect.fnUntraced(function* () {
      yield* Effect.acquireRelease(
        Effect.sync(() => {
          const scrolled = () => clip(node)
          node.addEventListener("scroll", scrolled, { passive: true })
          // Rows come and go and sections fold without a scroll.
          const changed = new MutationObserver(scrolled)
          changed.observe(node, { childList: true, subtree: true })
          scrolled()
          return () => {
            node.removeEventListener("scroll", scrolled)
            changed.disconnect()
          }
        }),
        (stop) => Effect.sync(stop),
      )
    }),
  ),
)
