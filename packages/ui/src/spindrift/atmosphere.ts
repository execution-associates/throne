// What answers a person, after Spindrift's src/spindrift/fx/gestures.ts at
// 8e430d7: a button takes the light from where the pointer is, keyboard focus
// travels from one control to the next, a pick's pill slides to it, and big surfaces come and go as grain.
// Started once with the page (main.ts); the looks are in spindrift.css.

import { followArrivals } from "./arrivals.ts"

// --- Bloom: where the pointer is over a button ----------------------------

const bloom = (event: PointerEvent) => {
  const el = (event.target as Element | null)?.closest?.<HTMLElement>(".control")
  if (!el) return
  const box = el.getBoundingClientRect()
  el.style.setProperty("--bx", `${(event.clientX - box.left).toFixed(1)}px`)
  el.style.setProperty("--by", `${(event.clientY - box.top).toFixed(1)}px`)
}

// --- Focus: one ring that travels -----------------------------------------

// A field draws its own focus, a menu's row is highlighted instead, and a terminal is where
// the keys go, not a control.
const ownRing =
  "[role^=menuitem], [role=menu], [role=option], [role=dialog], input:not([type=checkbox], [type=radio], [type=range], [type=button]), textarea, select, [contenteditable], .xterm *"

/** What people see of a focused element: a switch is a hidden checkbox and its track. */
const shownOf = (el: Element): Element => {
  if (el.matches(".switch-input")) return el.nextElementSibling ?? el
  return el.closest(".pane-tab, .pane-switch-item") ?? el
}

const followFocus = () => {
  const still = matchMedia("(prefers-reduced-motion: reduce)")
  const ring = document.createElement("div")
  ring.className = "focus-trace"
  ring.setAttribute("aria-hidden", "true")
  // The top layer, so a dialog's own controls are never above it.
  ring.setAttribute("popover", "manual")

  let target: Element | null = null
  /** The element with focus: `target`, or what it draws for (a switch's hidden checkbox). */
  let focused: Element | null = null
  /** What scrolls or clips around the target: the ring is cut where it is. */
  let clips: Array<Element> = []
  let at: { x: number; y: number; w: number; h: number } | null = null
  let raf = 0
  let rest = 0
  // :focus-visible also matches when script moves focus after a click. Only a key earns the ring.
  let byPointer = false

  const hide = () => {
    target?.removeAttribute("data-traced")
    target = focused = at = null
    cancelAnimationFrame(raf)
    clearTimeout(rest)
    raf = 0
    if (ring.matches(":popover-open")) ring.hidePopover()
  }
  const wake = () => {
    if (target && raf === 0) raf = requestAnimationFrame(frame)
  }
  const frame = () => {
    raf = 0
    clearTimeout(rest)
    // Focus that goes into a frame says nothing here: only what has it now does.
    if (!target?.isConnected || document.activeElement !== focused) return hide()
    const b = target.getBoundingClientRect()
    if (b.width === 0 || b.height === 0) return hide()
    const to = { x: b.left - 3, y: b.top - 3, w: b.width + 6, h: b.height + 6 }
    const near = at
      ? Math.max(
          Math.abs(to.x - at.x),
          Math.abs(to.y - at.y),
          Math.abs(to.w - at.w),
          Math.abs(to.h - at.h),
        )
      : 0
    const k = still.matches || !at || near < 0.5 ? 1 : 0.3
    at = at
      ? {
          x: at.x + (to.x - at.x) * k,
          y: at.y + (to.y - at.y) * k,
          w: at.w + (to.w - at.w) * k,
          h: at.h + (to.h - at.h) * k,
        }
      : to
    ring.style.translate = `${at.x}px ${at.y}px`
    ring.style.width = `${at.w}px`
    ring.style.height = `${at.h}px`
    // The top layer knows nothing of the scrollers it is over: cut it where they cut the control.
    const cut = { t: 0, r: 0, b: 0, l: 0 }
    for (const one of clips) {
      const c = one.getBoundingClientRect()
      cut.t = Math.max(cut.t, c.top - at.y)
      cut.l = Math.max(cut.l, c.left - at.x)
      cut.r = Math.max(cut.r, at.x + at.w - c.right)
      cut.b = Math.max(cut.b, at.y + at.h - c.bottom)
    }
    ring.style.clipPath =
      cut.t > 3 || cut.r > 3 || cut.b > 3 || cut.l > 3
        ? `inset(${cut.t}px ${cut.r}px ${cut.b}px ${cut.l}px)`
        : "none"
    // There: look again on a scroll or a resize, and now and then for a list that moved under it.
    if (k === 1) rest = window.setTimeout(wake, 200)
    else raf = requestAnimationFrame(frame)
  }
  const focusin = (event: FocusEvent) => {
    const el = event.target
    if (!(el instanceof Element)) return
    if (byPointer || !el.matches(":focus-visible") || el.matches(ownRing)) return hide()
    const seen = shownOf(el)
    const app = seen.closest(".app")
    if (!app || !("showPopover" in ring)) return hide()
    target?.removeAttribute("data-traced")
    target = seen
    focused = el
    seen.setAttribute("data-traced", "")
    clips = []
    for (let up = seen.parentElement; up && up !== app; up = up.parentElement) {
      if (getComputedStyle(up).overflow !== "visible") clips.push(up)
      // The top layer starts afresh: what is around a dialog does not clip it.
      if (up.matches("[popover]")) break
    }
    if (ring.parentElement !== app) app.append(ring)
    const corner = parseFloat(getComputedStyle(seen).borderTopLeftRadius) || 0
    ring.style.borderRadius = `${corner === 0 ? 0 : corner + 3}px`
    // Shown again, it is on top of whatever opened since.
    if (ring.matches(":popover-open")) ring.hidePopover()
    ring.showPopover()
    wake()
  }
  document.addEventListener("focusin", focusin)
  document.addEventListener("focusout", () => requestAnimationFrame(wake))
  window.addEventListener("scroll", wake, { passive: true, capture: true })
  window.addEventListener("resize", wake, { passive: true })
  document.addEventListener(
    "pointerdown",
    () => {
      byPointer = true
      hide()
    },
    true,
  )
  document.addEventListener(
    "keydown",
    (event) => {
      // A shortcut is not navigation.
      if (event.metaKey || event.ctrlKey || event.altKey || event.key === "Shift") return
      byPointer = false
    },
    true,
  )
}

// --- Picks: the pill under the picked one of a few -------------------------

const followPicks = () => {
  const segs = document.getElementsByClassName("seg")
  const sized = new WeakSet<Element>()
  let asked = false
  const place = () => {
    asked = false
    for (const seg of segs) {
      if (!(seg instanceof HTMLElement)) continue
      if (!sized.has(seg)) {
        sized.add(seg)
        resized.observe(seg)
      }
      const on = seg.querySelector<HTMLElement>(":scope > .seg-on")
      if (!on || on.offsetWidth === 0) {
        delete seg.dataset.pill
        continue
      }
      const x = `${on.offsetLeft}px`
      const w = `${on.offsetWidth}px`
      if (
        seg.style.getPropertyValue("--pill-x") === x &&
        seg.style.getPropertyValue("--pill-w") === w
      )
        continue
      // The first placement is not a move.
      seg.dataset.pill = seg.dataset.pill === undefined ? "placed" : "moves"
      seg.style.setProperty("--pill-x", x)
      seg.style.setProperty("--pill-w", w)
    }
  }
  const ask = () => {
    if (asked) return
    asked = true
    requestAnimationFrame(place)
  }
  const resized = new ResizeObserver(ask)
  new MutationObserver(ask).observe(document.body, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["aria-checked", "aria-current", "aria-pressed"],
  })
  ask()
}

// --- Dissolve: nine thresholds of one even noise tile, as CSS masks -------

const STEPS = 9
const tile = (size: number) => {
  const canvas = Object.assign(document.createElement("canvas"), { width: size, height: size })
  return { canvas, ctx: canvas.getContext("2d") }
}

const installDissolve = () => {
  const N = 72
  const { canvas, ctx } = tile(N)
  if (!ctx) return
  // Pushed away from its neighbours' mean twice: even, blue-ish noise instead of clumps.
  const threshold = Float32Array.from({ length: N * N }, Math.random)
  for (let pass = 0; pass < 2; pass++) {
    const src = threshold.slice()
    for (let y = 0; y < N; y++)
      for (let x = 0; x < N; x++) {
        let sum = 0
        for (let dy = -1; dy <= 1; dy++)
          for (let dx = -1; dx <= 1; dx++) sum += src[((y + dy + N) % N) * N + ((x + dx + N) % N)]!
        const own = src[y * N + x]!
        threshold[y * N + x] = own + (own - sum / 9) * 0.9
      }
  }
  const rank = new Float32Array(N * N)
  Array.from(threshold.keys())
    .sort((a, b) => threshold[a]! - threshold[b]!)
    .forEach((i, r) => {
      rank[i] = r / (N * N)
    })
  for (let step = 0; step < STEPS; step++) {
    const image = ctx.createImageData(N, N)
    const cut = ((step + 0.6) / STEPS) ** 1.25
    for (let i = 0; i < N * N; i++) image.data[i * 4 + 3] = rank[i]! < cut ? 255 : 0
    ctx.putImageData(image, 0, 0)
    const url = canvas.toDataURL()
    document.documentElement.style.setProperty(`--fx-m${step}`, `url(${url})`)
    // Decoded ahead of time, so the first dialog doesn't flash.
    new Image().src = url
  }
  document.documentElement.dataset.dissolve = ""
}

/** Film: very fine neutral noise over colour, to give it tooth. */
const installFilm = () => {
  const N = 96
  const { canvas, ctx } = tile(N)
  if (!ctx) return
  const image = ctx.createImageData(N, N)
  for (let i = 0; i < N * N; i++) {
    const v = Math.random()
    const tone = v < 0.5 ? 0 : 255
    image.data.set([tone, tone, tone, Math.round(Math.abs(v - 0.5) * 2 * 56)], i * 4)
  }
  ctx.putImageData(image, 0, 0)
  document.documentElement.style.setProperty("--fx-film", `url(${canvas.toDataURL()})`)
}

export const atmosphere = () => {
  installDissolve()
  installFilm()
  document.addEventListener("pointermove", bloom, { passive: true })
  document.addEventListener("pointerdown", bloom, { passive: true, capture: true })
  followFocus()
  followPicks()
  followArrivals()
}
