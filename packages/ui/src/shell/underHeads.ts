// The sidebar's section heads stay at the top while their rows scroll under them, and have no
// colour of their own: the rows are cut off where they pass under one, so the rail shows there
// as it is everywhere else.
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

// Listened for on the document, and nothing runs until the rail is first scrolled: until then
// no row is under a head.
const watched = new WeakSet<HTMLElement>()
if (typeof document !== "undefined")
  document.addEventListener(
    "scroll",
    ({ target }) => {
      if (!(target instanceof HTMLElement) || !target.querySelector(".rail-section > .rail-head"))
        return
      if (!watched.has(target)) {
        watched.add(target)
        // Rows come and go and sections fold without a scroll.
        new MutationObserver(() => clip(target)).observe(target, { childList: true, subtree: true })
      }
      clip(target)
    },
    { capture: true, passive: true },
  )
