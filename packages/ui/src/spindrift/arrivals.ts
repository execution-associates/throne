// What has just arrived comes in as grain: this marks it (data-arrived) and
// spindrift.css draws it. A view does nothing for it but wait with Loading or
// Skeleton (ui/Loading.ts); what takes their place is what arrived. So are a
// new row or card in a list already on screen, and a picture or frame as it loads.
// Menus, pickers and tooltips are not marked: they are small, and move cleanly.

const WAITING = ".loading, .skeleton"
const ROWS = [
  ".row, .card, .cards, .cards-slide, .list-panel, .chat-card, .job-card, .log-entry, .now-me",
  "tbody > tr, .docs-grid > li, .docs-list > li, li:has(.plan-pickable), li:has(> .plan-slip-row)",
].join(", ")
/**
 * What draws itself: a terminal, and a doc's text. Its editor answers any change to its elements
 * by drawing them again, which would be marked again, for ever.
 */
const OWN = ".xterm, [contenteditable]"

/** Inside something that began to arrive this recently, a thing arrives with it. */
const TOGETHER_MS = 80
/** Rows that come this soon after typing in a field are its results, not news. */
const TYPED_MS = 1000
/** A mark goes when its animation ends; one that never ran (not drawn) goes by now. */
const GONE_MS = 1500
/** A picture that took this long to download was drawn a part at a time. */
const SLOW_MS = 100
/** Smaller pictures are icons. */
const PICTURE_PX = 48

const began = new WeakMap<Element, number>()

/** Whether things dissolve here: not with less motion asked for, nor in the flat theme worn inside Claude. */
export const dissolves = (): boolean =>
  document.documentElement.dataset.dissolve !== undefined &&
  document.querySelector('.app[data-theme^="anthropocentric"]') === null &&
  window.matchMedia?.("(prefers-reduced-motion: no-preference)").matches === true

const withAnother = (el: Element, now: number): boolean => {
  for (
    let up = el.parentElement?.closest("[data-arrived]");
    up;
    up = up.parentElement?.closest("[data-arrived]")
  ) {
    if (now - (began.get(up) ?? 0) < TOGETHER_MS) return true
  }
  return false
}

/** Lets an element in as grain. */
export const arrive = (el: HTMLElement): void => {
  const now = performance.now()
  if (!dissolves() || withAnother(el, now)) return
  // Out of view there is nothing to see, and a long list would be hundreds at once.
  const box = el.getBoundingClientRect()
  if (box.bottom < 0 || box.top > window.innerHeight) return
  // What came a moment before inside it now comes with it.
  for (const inner of el.querySelectorAll("[data-arrived]")) inner.removeAttribute("data-arrived")
  began.set(el, now)
  // A mask over something very tall is slow to draw: that fades.
  const tall = box.height > window.innerHeight * 3
  el.dataset.arrived = tall ? "fade" : "grain"
  // Still coming in from the last time (one page, then at once another): from the start again.
  for (const one of el.getAnimations?.() ?? [])
    if (one instanceof CSSAnimation && /^(fx|fade)-fill$/.test(one.animationName))
      one.currentTime = 0
  const done = (event?: AnimationEvent) => {
    // An animation inside it bubbles here too.
    if (event !== undefined && event.target !== el) return
    // Marked again since: that one's own end takes it away.
    if (began.get(el) === now) el.removeAttribute("data-arrived")
    clearTimeout(late)
    el.removeEventListener("animationend", done)
    el.removeEventListener("animationcancel", done)
  }
  const late = setTimeout(done, GONE_MS)
  el.addEventListener("animationend", done)
  el.addEventListener("animationcancel", done)
}

/**
 * Whether it was on screen, filling in, as it loaded: it is there already, and would only blink.
 * A frame is, unless its view hides it until then; a picture is when it was slow to download.
 */
const seenLoading = (el: HTMLImageElement | HTMLIFrameElement): boolean => {
  if (el instanceof HTMLIFrameElement) return el.getBoundingClientRect().height > 0
  const read = performance.getEntriesByName(el.currentSrc).at(-1)
  return (
    read instanceof PerformanceResourceTiming && read.responseEnd - read.responseStart > SLOW_MS
  )
}

/** What of a batch of changes to the page has arrived, outermost only. */
export const arrivedIn = (
  changes: ReadonlyArray<Pick<MutationRecord, "target" | "addedNodes" | "removedNodes">>,
  /** Whether new rows count: not while a field filters them. */
  rows: boolean,
): ReadonlyArray<HTMLElement> => {
  const removed = new Set<Node>()
  const waited = new Set<Node>()
  const added = new Map<HTMLElement, Node>()
  for (const { target, addedNodes, removedNodes } of changes) {
    for (const node of removedNodes) {
      removed.add(node)
      if (
        node instanceof Element &&
        (node.matches(WAITING) || node.querySelector(WAITING) !== null)
      )
        waited.add(target)
    }
    for (const node of addedNodes) if (node instanceof HTMLElement) added.set(node, target)
  }
  const inAdded = (el: Element) => {
    for (let up = el.parentElement; up; up = up.parentElement)
      if (added.has(up as HTMLElement)) return true
    return false
  }
  return [...added].flatMap(([el, parent]) =>
    el.isConnected &&
    // One that only moved was here already.
    !removed.has(el) &&
    !el.matches(WAITING) &&
    (waited.has(parent) || (rows && el.matches(ROWS))) &&
    !inAdded(el) &&
    el.closest(OWN) === null
      ? [el]
      : [],
  )
}

export const followArrivals = () => {
  let typed = -Infinity
  document.addEventListener(
    "input",
    (event) => {
      if (event.target instanceof HTMLInputElement) typed = performance.now()
    },
    { passive: true, capture: true },
  )
  // Told before the page is painted, so nothing shows whole first.
  new MutationObserver((changes) => {
    if (!dissolves()) return
    for (const el of arrivedIn(changes, performance.now() - typed > TYPED_MS)) arrive(el)
  }).observe(document.body, { childList: true, subtree: true })

  // Once each: a mod animates by changing one picture's src.
  const loaded = new WeakSet<Element>()
  document.addEventListener(
    "load",
    ({ target }) => {
      if (!(target instanceof HTMLImageElement || target instanceof HTMLIFrameElement)) return
      if (!target.getAttribute("src") || loaded.has(target)) return
      loaded.add(target)
      if (target.closest(OWN) !== null || seenLoading(target)) return
      // Its own listener may be what shows it.
      requestAnimationFrame(() => {
        const box = target.getBoundingClientRect()
        if (Math.min(box.width, box.height) >= PICTURE_PX) arrive(target)
      })
    },
    true,
  )
}
