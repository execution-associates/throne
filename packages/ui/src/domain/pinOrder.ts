// The order of what is pinned to the sidebar, as the person sets it: dragging
// a row or Alt+↑/↓ on it. The server keeps the order (reorder_pins), so every
// device lists them so; these are the pure steps the view and the update share.

/** How far a press moves before it is a drag, in CSS pixels; less is a click. */
export const dragThreshold = 4

/** `names` with `name` moved `by` places, held at the ends. */
export const movedBy = (
  names: ReadonlyArray<string>,
  name: string,
  by: number,
): ReadonlyArray<string> => {
  const from = names.indexOf(name)
  if (from < 0) return names
  const to = Math.max(0, Math.min(names.length - 1, from + by))
  if (to === from) return names
  const rest = names.filter((one) => one !== name)
  return [...rest.slice(0, to), name, ...rest.slice(to)]
}

export interface RowBox {
  readonly name: string
  readonly top: number
  readonly height: number
}

/**
 * Where a drag would put its row: the new order, and the row the line shows
 * at (above it, or below the last). Its slot is how many of the other rows
 * have their middle above the pointer. Null when it would land where it is.
 */
export const dropOf = (
  names: ReadonlyArray<string>,
  drag: { readonly name: string; readonly y: number; readonly rows: ReadonlyArray<RowBox> },
): {
  readonly order: ReadonlyArray<string>
  readonly at: string
  readonly side: "before" | "after"
} | null => {
  if (!names.includes(drag.name)) return null
  const box = new Map(drag.rows.map((row) => [row.name, row]))
  const others = names.filter((one) => one !== drag.name)
  const slot = others.filter((one) => {
    const row = box.get(one)
    return row !== undefined && row.top + row.height / 2 < drag.y
  }).length
  const order = [...others.slice(0, slot), drag.name, ...others.slice(slot)]
  if (order.every((one, at) => one === names[at])) return null
  return slot < others.length
    ? { order, at: others[slot] as string, side: "before" }
    : { order, at: others[others.length - 1] as string, side: "after" }
}

/** The sidebar's sections that the person can put in their own order, by key. */
export const sectionKeys = ["duet", "projects", "agents", "bots", "terminals"] as const
export type SectionKey = (typeof sectionKeys)[number]

/** All of them in the person's order: what they kept first, then any it does not name. */
export const sectionOrderOf = (kept: ReadonlyArray<string>): ReadonlyArray<SectionKey> => [
  ...new Set([
    ...kept
      // An order kept when Duet and Projects were one section.
      .flatMap((one) => (one === "claude" ? ["duet", "projects"] : [one]))
      .filter((one): one is SectionKey => (sectionKeys as ReadonlyArray<string>).includes(one)),
    ...sectionKeys,
  ]),
]

/** A section's key among what is dragged, which pinned rows share. */
export const sectionDragKey = (key: SectionKey): string => `section:${key}`

/**
 * `all` with those of it that are on screen in the order `shown` gives them: what is not on
 * screen keeps its place, and what `all` does not name yet comes in at the end of it.
 */
export const mergeOrder = (
  all: ReadonlyArray<string>,
  shown: ReadonlyArray<string>,
): ReadonlyArray<string> => {
  const whole = [...all, ...shown.filter((one) => !all.includes(one))]
  const next = [...shown]
  return whole.map((one) => (shown.includes(one) ? next.shift()! : one))
}
