// The page as Claude reads it: its headings, links, tabs and controls, each with
// its role, its name and a short ref, as a screen reader would list them. What is
// typed into a field is never read, and neither is plain text: a secret shown on
// the page is one or the other.
const marks = [
  "h1,h2,h3,[role=heading]",
  "a[href],button,summary",
  "input:not([type=hidden]),textarea,select,[contenteditable=true]",
  "[role=tab],[role=radio],[role=switch],[role=checkbox],[role=menuitem],[role=option],[role=slider]",
].join(",")

export interface Item {
  readonly ref: string
  readonly role: string
  readonly name: string
  readonly element: Element
  /** The page of throne's it leads to. */
  readonly path?: string
  readonly on: boolean
}

const refs = new WeakMap<Element, string>()
const held = new Map<string, WeakRef<Element>>()
let next = 1
const refOf = (element: Element) => {
  const known = refs.get(element)
  if (known !== undefined) return known
  const ref = `e${next++}`
  refs.set(element, ref)
  held.set(ref, new WeakRef(element))
  if (held.size > 5000)
    for (const [old, one] of held) if (!one.deref()?.isConnected) held.delete(old)
  return ref
}
/** What a ref names, while it is still on the page. */
export const elementOf = (ref: string): Element | undefined => {
  const element = held.get(ref)?.deref()
  return element?.isConnected ? element : undefined
}

const shown = (element: Element) =>
  element.checkVisibility?.({ visibilityProperty: true }) !== false &&
  element.closest("[aria-hidden=true],[inert]") === null

/** What the person is looking at: the dialog in front, else the page beside the rail. */
export const stage = (): Element => {
  const dialogs = [
    ...document.querySelectorAll("dialog[open],[role=dialog],[role=alertdialog]"),
  ].filter(shown)
  return dialogs.at(-1) ?? document.querySelector("main") ?? document.body
}

const tidy = (text: string) => text.replace(/\s+/g, " ").trim().slice(0, 100)
const field = "input,textarea,select,[contenteditable=true]"
const nameOf = (element: Element): string => {
  const label = element.getAttribute("aria-label")
  if (label) return tidy(label)
  const by = element.getAttribute("aria-labelledby")
  if (by) {
    const text = by
      .split(/\s+/)
      .map((id) => document.getElementById(id)?.textContent ?? "")
      .join(" ")
    if (tidy(text) !== "") return tidy(text)
  }
  if (element.matches(field)) {
    const labels = (element as HTMLInputElement).labels
    return tidy(labels?.[0]?.textContent || element.getAttribute("placeholder") || "")
  }
  const text = element instanceof HTMLElement ? element.innerText : element.textContent
  return tidy(text || element.getAttribute("title") || "")
}

const roleOf = (element: Element): string => {
  const role = element.getAttribute("role")
  if (role) return role
  const tag = element.tagName.toLowerCase()
  if (/^h\d$/.test(tag)) return "heading"
  if (tag === "a") return "link"
  if (tag === "input") {
    const type = element.getAttribute("type") ?? "text"
    return ["checkbox", "radio", "range"].includes(type) ? type : "field"
  }
  return tag === "button" || tag === "summary" ? "button" : "field"
}

/** The page of throne's a link leads to, as its address in the panel says. */
const pathOf = (element: Element) => {
  const href = element.getAttribute("href")
  return href?.startsWith("#/") && element.getAttribute("target") !== "_blank"
    ? href.slice(1)
    : undefined
}

export const outline = (root: Element = stage()): ReadonlyArray<Item> =>
  [...root.querySelectorAll(marks)].filter(shown).flatMap((element) => {
    const name = nameOf(element)
    if (name === "") return []
    const path = pathOf(element)
    return [
      {
        ref: refOf(element),
        role: roleOf(element),
        name,
        element,
        ...(path === undefined ? {} : { path }),
        on: ["aria-current", "aria-selected", "aria-checked", "aria-pressed"].some((one) =>
          ["true", "page"].includes(element.getAttribute(one) ?? ""),
        ),
      },
    ]
  })

const scrolls = (element: Element) =>
  element.scrollHeight > element.clientHeight + 4 &&
  element.clientHeight > 40 &&
  /auto|scroll/.test(getComputedStyle(element).overflowY)

/** What scrolls when the person says "down": the largest thing there that can. */
export const scroller = (root: Element = stage()): Element | undefined => {
  const around: Element[] = []
  for (let up: Element | null = root; up; up = up.parentElement) around.push(up)
  const area = (one: Element) => one.clientWidth * one.clientHeight
  const inside = [...root.querySelectorAll("*")].filter((one) => scrolls(one) && shown(one))
  return (inside.length > 0 ? inside : around.filter(scrolls)).sort((a, b) => area(b) - area(a))[0]
}

/** Whether an element shows in the window and in whatever scrolls it. */
export const inView = (element: Element): boolean => {
  let { top, bottom, left, right } = element.getBoundingClientRect()
  if (bottom - top <= 0 || right - left <= 0) return false
  const middle = { x: (left + right) / 2, y: (top + bottom) / 2 }
  const within = (box: { top: number; bottom: number; left: number; right: number }) =>
    middle.y >= box.top && middle.y <= box.bottom && middle.x >= box.left && middle.x <= box.right
  if (!within({ top: 0, left: 0, bottom: window.innerHeight, right: window.innerWidth }))
    return false
  for (let up = element.parentElement; up; up = up.parentElement)
    if (scrolls(up) && !within(up.getBoundingClientRect())) return false
  return true
}

/** The smallest shown element whose own text holds these words. */
export const withText = (asked: string, root: Element = stage()): Element | undefined => {
  const wanted = tidy(asked).toLowerCase()
  if (wanted.length < 3) return undefined
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  while (walker.nextNode()) {
    const parent = walker.currentNode.parentElement
    if (!parent || parent.closest(`script,style,.xterm,${field}`)) continue
    if (
      tidy(walker.currentNode.nodeValue ?? "")
        .toLowerCase()
        .includes(wanted) &&
      shown(parent)
    )
      return parent
  }
  return undefined
}

/** Draws the eye to an element for a moment. */
export const glow = (element: Element): void => {
  const accent = getComputedStyle(element).color
  element.animate?.(
    [
      { outline: `2px solid ${accent}`, outlineOffset: "3px" },
      { outline: `2px solid ${accent}`, outlineOffset: "3px", offset: 0.7 },
      { outline: "2px solid transparent", outlineOffset: "3px" },
    ],
    { duration: 1800 },
  )
}
