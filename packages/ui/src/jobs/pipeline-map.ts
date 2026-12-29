// A pipeline as its map lays it out. What throne answers is the graph items
// follow (packages/server/src/jobs/pipeline-view.ts); here it is only put in
// columns, folded and worded. Nothing is added to it, so nothing here can say
// something the pipeline does not do. All pure, and tested.
import { ago, agoLong, describeCron, describeEvery, elapsed } from "../domain/time.ts"
import { triggerLine } from "./spec.ts"
import type { PathStep, PipelineLine, PipelinePart, PipelineShown } from "./client.ts"

export type Tone = "good" | "warn" | "bad" | "quiet"
export interface Box {
  readonly id: string
  readonly kind: string
  readonly title: string
  /** What it is, in a word or two. */
  readonly word: string
  readonly detail: string
  readonly tone: Tone
  /** Off the path that is picked out. */
  readonly dim: boolean
  /** The places items come from that are listed in it, each a part. */
  readonly rows: ReadonlyArray<Row>
  /** Against another revision. */
  readonly change: "added" | "removed" | null
  readonly column: number
}
export interface Row {
  readonly id: string
  readonly title: string
  /** A script runs now and then: what starts it, and whether that is the clock. A service has none. */
  readonly starts: { readonly by: "clock" | "trigger"; readonly words: string } | null
  readonly detail: string
  readonly tone: Tone
  readonly dim: boolean
  readonly change: "added" | "removed" | null
}
export interface Wire {
  readonly from: string
  readonly to: string
  readonly label: string
  readonly dim: boolean
  readonly held: boolean
  readonly busy: boolean
  /** Not items: what a script knows, which a decision reads. */
  readonly tells: boolean
  readonly change: "added" | "removed" | null
}
export interface Drawn {
  readonly boxes: ReadonlyArray<Box>
  readonly wires: ReadonlyArray<Wire>
}

/** So many that start alike and go to one place are listed in one box, each by name. */
const listFrom = 4
/** What a part is called: what its pipeline calls it, else its job's name. */
export const titleOf = (part: PipelinePart): string => part.title ?? part.job ?? part.name

const kindWords: Record<string, string> = {
  service: "Service",
  script: "Script",
  pipeline: "Pipeline",
  webhook: "Webhook",
  decide: "Decision",
  merge: "All of these",
  duet: "Duet",
  bot: "Bot",
  project: "Claude project",
  input: "Called with",
  output: "Answers",
}
export const kindOfPart = (kind: string): string => kindWords[kind] ?? kind

/** Where items end up. */
export const isEnd = (part: Pick<PipelinePart, "kind">): boolean =>
  ["duet", "bot", "project", "output"].includes(part.kind)
const isClock = (part: Pick<PipelinePart, "kind">) =>
  part.kind === "schedule" || part.kind === "event" || part.kind === "started"

const eventWords: Record<string, string> = {
  agent_idle: "when an agent finishes",
  run_ended: "when a run ends",
  ask_changed: "when a question changes",
}
interface Clock {
  readonly every_seconds?: unknown
  readonly time_zone?: unknown
}
const cronWords = (cron: string, zone: unknown): string =>
  typeof zone === "string" ? `${describeCron(cron)}, ${zone}` : describeCron(cron)
/** What starts a script, in words. */
export const clockWords = (part: PipelinePart): string => {
  // Another revision is only its wiring: what starts the script itself is not told there.
  if (part.kind === "started")
    return part.starts
      ? part.starts.map(triggerLine).join("; ") || "By hand"
      : "By its own schedule or trigger"
  if (part.kind === "event") return eventWords[part.name] ?? part.name
  const config = (part.config ?? {}) as Clock
  if (typeof config.every_seconds === "number") return describeEvery(config.every_seconds)
  return part.name.startsWith("every ") ? part.name : cronWords(part.name, config.time_zone)
}
const byClock = (part: PipelinePart): boolean =>
  part.kind === "schedule" ||
  (part.kind === "started" && (part.starts ?? []).some((one) => one.kind === "schedule"))
/** All that starts it, in words; null for what nothing of its own does. */
export const startWords = (by: ReadonlyArray<PipelinePart>): string | null =>
  by.length === 0 ? null : by.map((one) => capital(clockWords(one))).join("; ")
const capital = (text: string) => text.slice(0, 1).toUpperCase() + text.slice(1)

const stateTone: Record<string, Tone> = {
  healthy: "good",
  starting: "warn",
  unhealthy: "warn",
  backing_off: "warn",
  failing: "bad",
  failed: "bad",
}

/** How a part is: its own state, and what is on the lines that lead to it. */
export function standing(
  part: PipelinePart,
  lines: ReadonlyArray<PipelineLine>,
  now: number,
): { readonly tone: Tone; readonly detail: string } {
  // One that something of its own starts has no items on the line to it.
  const into = lines.filter((one) => one.to === part.id && !one.from.startsWith("started:"))
  const sum = (of: (line: PipelineLine) => number | undefined) =>
    into.reduce((n, line) => n + (of(line) ?? 0), 0)
  const waiting = sum((one) => one.waiting)
  const running = sum((one) => one.running)
  const failed = sum((one) => one.failed)
  const digest = sum((one) => one.digest_waiting)
  const day = into.length > 0 ? sum((one) => one.day) : (part.came ?? 0)
  const last = Math.max(0, ...into.map((one) => one.last ?? 0), part.last_came ?? 0)
  const off = part.on === false
  const tone: Tone = off
    ? "quiet"
    : failed > 0
      ? "bad"
      : (stateTone[part.state ?? ""] ??
        (waiting > 0 && into.some((one) => one.held) ? "warn" : "quiet"))
  const words = [
    off ? "off" : part.kind === "service" && part.state !== "healthy" ? spoken(part.state) : null,
    failed > 0 ? `${failed} failed` : null,
    running > 0 ? `${running} at work` : null,
    waiting > 0 ? `${waiting} waiting` : null,
    digest > 0 ? `${digest} for the digest` : null,
    day > 0 ? `${day} today` : null,
    last > 0 && waiting + running === 0
      ? ago(now, last)
      : day === 0 && part.last_run
        ? `ran ${agoLong(now, part.last_run)}`
        : null,
  ].filter((one) => one !== null)
  return { tone, detail: words.slice(0, 3).join(" · ") || "nothing yet" }
}
const spoken = (state: string | null | undefined) => (state ?? "starting").replace("_", " ")

const lineLabel = (line: PipelineLine): string =>
  [
    line.on,
    line.where && line.where.length > 0 ? "some" : null,
    line.gather ? "in bursts" : null,
    line.digest && line.on !== "digest" ? "digest" : null,
  ]
    .filter(Boolean)
    .join(" · ")

/** Everything items pass on their way to `end`, itself among it. */
export function leadsTo(lines: ReadonlyArray<PipelineLine>, end: string): ReadonlySet<string> {
  const found = new Set([end])
  const look = [end]
  for (let at = look.pop(); at !== undefined; at = look.pop())
    for (const line of lines)
      if (line.to === at && !found.has(line.from)) {
        found.add(line.from)
        look.push(line.from)
      }
  return found
}

export function drawn(
  shown: PipelineShown,
  how: {
    readonly now: number
    /** Only what leads to this end stands out. */
    readonly only?: string | null
    /** One item's way: only the lines it took. */
    readonly path?: ReadonlyArray<PathStep> | null
    /** The revision it is laid beside. */
    readonly against?: PipelineShown | null
  },
): Drawn {
  const { now, only, path, against } = how
  // Beside another revision both are drawn, each line and part once.
  const had = new Set(against?.lines.map((one) => one.id))
  const hadPart = new Set(against?.parts.map((one) => one.id))
  const hasLine = new Set(shown.lines.map((one) => one.id))
  const hasPart = new Set(shown.parts.map((one) => one.id))
  // Off, every line is held: that it is off says so already.
  const own =
    shown.pipeline.on === false ? shown.lines.map((one) => ({ ...one, held: false })) : shown.lines
  const lines = [...own, ...(against?.lines.filter((one) => !hasLine.has(one.id)) ?? [])]
  const parts = [...shown.parts, ...(against?.parts.filter((one) => !hasPart.has(one.id)) ?? [])]
  const changeOf = (id: string, here: ReadonlySet<string>, there: ReadonlySet<string>) =>
    !against ? null : !there.has(id) ? "added" : !here.has(id) ? "removed" : null

  const took = path ? new Map(path.map((one) => [one.line, one])) : null
  const began = path?.[0]?.at ?? 0
  const led = only ? leadsTo(lines, only) : null
  const lineLit = (line: PipelineLine) =>
    took ? took.has(line.id) : led ? led.has(line.from) && led.has(line.to) : true

  // What starts a script is said on it: a schedule is no place an item passes.
  // More than one thing can. Beside another revision, what does now; only for one that is gone, what did.
  const clocks = new Map<string, PipelinePart[]>()
  const byId = new Map(parts.map((one) => [one.id, one]))
  for (const line of lines) {
    const from = byId.get(line.from)
    if (from && isClock(from) && (hasLine.has(line.id) || !hasPart.has(line.to)))
      clocks.set(line.to, [...(clocks.get(line.to) ?? []), from])
  }
  const flows = lines.filter((line) => !isClock(byId.get(line.from)!))
  const places = parts.filter((one) => !isClock(one))

  const boxOf = new Map(places.map((one) => [one.id, one.id]))
  const lists = new Map<string, PipelinePart[]>()
  for (const part of places) {
    const out = flows.filter((one) => one.from === part.id)
    if (out.length !== 1 || flows.some((one) => one.to === part.id)) continue
    if (!["service", "script"].includes(part.kind)) continue
    const key = `from:${out[0]!.to}`
    lists.set(key, [...(lists.get(key) ?? []), part])
  }
  for (const [key, members] of lists)
    if (members.length < listFrom) lists.delete(key)
    else for (const one of members) boxOf.set(one.id, key)

  const lit = new Set(
    flows.filter(lineLit).flatMap((one) => [boxOf.get(one.from)!, boxOf.get(one.to)!]),
  )
  const picks = took !== null || led !== null

  // Each a column past the furthest of what leads to it.
  const columns = new Map<string, number>()
  const columnOf = (id: string): number => {
    const known = columns.get(id)
    if (known !== undefined) return known
    columns.set(id, 0)
    const before = flows
      .filter((one) => boxOf.get(one.to) === id)
      .map((one) => boxOf.get(one.from)!)
    const at = before.length === 0 ? 0 : Math.max(...before.map(columnOf)) + 1
    columns.set(id, at)
    return at
  }

  // Where items end up is in the last column, all of it.
  const last = Math.max(0, ...places.map((one) => columnOf(boxOf.get(one.id)!)))
  const boxes: Box[] = []
  for (const part of places) {
    const id = boxOf.get(part.id)!
    if (id !== part.id) continue
    const { tone, detail } = standing(part, lines, now)
    boxes.push({
      id,
      kind: part.kind,
      title: titleOf(part),
      word: startWords(clocks.get(part.id) ?? []) ?? kindOfPart(part.kind),
      detail: shown.pipeline.live && !took ? detail : "",
      tone: shown.pipeline.live && !took ? tone : "quiet",
      dim: picks && !lit.has(id),
      rows: [],
      change: changeOf(part.id, hasPart, hadPart),
      column: isEnd(part) ? last : columnOf(id),
    })
  }
  for (const [id, members] of lists) {
    const live = shown.pipeline.live && !took
    boxes.push({
      id,
      kind: "sources",
      title: `${members.length} sources`,
      word: "",
      detail: "",
      tone: "quiet",
      dim: picks && !lit.has(id),
      rows: members.map((one) => {
        const { tone, detail } = standing(one, lines, now)
        const held = flows.some((line) => line.from === one.id && line.held)
        const words = detail.split(" · ")
        const by = clocks.get(one.id) ?? []
        // There is room for one word: what is wrong, else when it last had something.
        // That it only ran is left to its own panel: the name matters more.
        const word =
          one.on === false || tone === "bad" || tone === "warn"
            ? words[0]!
            : held
              ? "held"
              : detail === "nothing yet" || words.at(-1)!.startsWith("ran ")
                ? ""
                : words.at(-1)!
        return {
          id: one.id,
          title: titleOf(one),
          starts:
            one.kind === "script"
              ? {
                  by: by.some(byClock) ? "clock" : "trigger",
                  words: startWords(by) ?? "By hand",
                }
              : null,
          detail: live ? word : "",
          tone: !live ? "quiet" : held && tone !== "bad" ? "warn" : tone,
          dim: picks && !flows.some((line) => line.from === one.id && lineLit(line)),
          change: changeOf(one.id, hasPart, hadPart),
        }
      }),
      change: null,
      column: columnOf(id),
    })
  }

  const wires = new Map<string, Wire>()
  for (const line of flows) {
    const from = boxOf.get(line.from)!
    const to = boxOf.get(line.to)!
    // Two outcomes to one place are one wire, which names both.
    const key = `${from} ${to}`
    const step = took?.get(line.id)
    const before = wires.get(key)
    const change = changeOf(line.id, hasLine, had)
    // Beside another revision, each outcome says whether it is new or gone.
    const mark = change === "added" ? "+ " : change === "removed" ? "− " : ""
    const word = lineLabel(line)
    wires.set(key, {
      from,
      to,
      label: step
        ? `+${elapsed(Math.max(0, step.at - began))}${step.state === "failed" ? " failed" : ""}`
        : took
          ? (before?.label ?? "")
          : [...new Set([before?.label ?? "", word && line.on ? mark + word : word])]
              .filter(Boolean)
              .join(", "),
      dim: (before?.dim ?? true) && picks && !lineLit(line),
      // Held only when nothing passes it: one of a list says so on its own row.
      held: (before?.held ?? true) && (line.held ?? false),
      tells: false,
      busy: (before?.busy ?? false) || (line.running ?? 0) > 0,
      change: before ? (before.change ?? change) : change,
    })
  }
  // A held wire says so, and no more: there is no room for both.
  for (const [key, wire] of wires)
    if (wire.held && !took) wires.set(key, { ...wire, label: "held" })
  // What a decision's model is told comes from a script's last answer: no item passes there.
  for (const part of places)
    if (part.context && boxOf.has(`script:${part.context}`))
      wires.set(`tells ${part.id}`, {
        from: boxOf.get(`script:${part.context}`)!,
        to: part.id,
        label: "",
        tells: true,
        dim: picks,
        held: false,
        busy: false,
        change: null,
      })
  return { boxes, wires: [...wires.values()] }
}

export interface Spot {
  readonly x: number
  readonly y: number
}
/** A wire as it is drawn, and where its words go; null where there is no room for them. */
export interface Track {
  readonly path: string
  readonly label: Spot | null
}
export interface Placed {
  readonly across: boolean
  readonly width: number
  readonly height: number
  /** How wide every box is; how tall, heightOf says. */
  readonly wide: number
  readonly at: ReadonlyMap<string, Spot>
  /** Each wire's, in their order. */
  readonly tracks: ReadonlyArray<Track>
}
const boxHeight = 68
const rowHeight = 28
/** A box is as tall as what it lists. */
export const heightOf = (box: Box): number =>
  box.rows.length === 0 ? boxHeight : 34 + box.rows.length * rowHeight
/** Across, between columns: room for a wire's words. */
const gap = 76
const boxWidth = 176

/**
 * Where each box goes and each wire runs, never through a box: across when the
 * columns fit the width at a size to read, else down in one column.
 */
export function placed(
  boxes: ReadonlyArray<Box>,
  wires: ReadonlyArray<Wire>,
  room: number,
): Placed {
  // What is wired to nothing is no path: laid in rows, under the paths there are.
  const wired = new Set(wires.flatMap((one) => [one.from, one.to]))
  const alone = boxes.filter((one) => !wired.has(one.id))
  if (alone.length > 0 && room >= 700)
    return rows(
      boxes.filter((one) => wired.has(one.id)),
      alone,
      wires,
      room,
    )
  const count = Math.max(0, ...boxes.map((one) => one.column)) + 1
  const wide = count * boxWidth + (count - 1) * gap
  return room >= 700 && wide * 0.75 <= room
    ? across(boxes, wires, count, wide)
    : down(boxes, wires, room)
}

function rows(
  paths: ReadonlyArray<Box>,
  alone: ReadonlyArray<Box>,
  wires: ReadonlyArray<Wire>,
  room: number,
): Placed {
  const over = paths.length > 0 ? placed(paths, wires, room) : null
  const wide = over?.wide ?? boxWidth
  const space = 20
  const per = Math.max(1, Math.floor((room + space) / (wide + space)))
  const top = over ? over.height + 32 : 0
  const at = new Map(over?.at)
  alone.forEach((one, n) =>
    at.set(one.id, {
      x: (n % per) * (wide + space),
      y: top + Math.floor(n / per) * (boxHeight + space),
    }),
  )
  return {
    across: over?.across ?? true,
    width: Math.max(over?.width ?? 0, Math.min(alone.length, per) * (wide + space) - space),
    height: top + Math.ceil(alone.length / per) * (boxHeight + space) - space,
    wide,
    at,
    tracks: over?.tracks ?? [],
  }
}

function across(
  boxes: ReadonlyArray<Box>,
  wires: ReadonlyArray<Wire>,
  count: number,
  width: number,
): Placed {
  // A wire that passes a column has a place of its own in it, as a box has.
  interface Slot {
    readonly id: string
    readonly tall: number
    readonly from: string[]
  }
  const columns: Slot[][] = Array.from({ length: count }, () => [])
  const column = new Map(boxes.map((one) => [one.id, one.column]))
  const slots = new Map<string, Slot>()
  for (const box of boxes) {
    const slot = { id: box.id, tall: heightOf(box), from: [] }
    slots.set(box.id, slot)
    columns[box.column]!.push(slot)
  }
  const through = wires.map((wire, n) => {
    const ids: string[] = []
    let before = wire.from
    for (let c = column.get(wire.from)! + 1; c < column.get(wire.to)!; c++) {
      const slot = { id: `wire ${n} ${c}`, tall: 12, from: [before] }
      slots.set(slot.id, slot)
      columns[c]!.push(slot)
      ids.push(slot.id)
      before = slot.id
    }
    slots.get(wire.to)!.from.push(before)
    return ids
  })
  const middle = new Map<string, number>()
  const space = 20
  const heights = columns.map((one) => one.reduce((sum, slot) => sum + slot.tall + space, -space))
  const height = Math.max(boxHeight, ...heights)
  for (const [c, slotsHere] of columns.entries()) {
    const near = ({ from }: Slot) =>
      from.length === 0
        ? height / 2
        : from.reduce((sum, id) => sum + middle.get(id)!, 0) / from.length
    slotsHere.sort((a, b) => near(a) - near(b))
    let y = (height - heights[c]!) / 2
    for (const slot of slotsHere) {
      middle.set(slot.id, y + slot.tall / 2)
      y += slot.tall + space
    }
  }
  const x = (c: number) => c * (boxWidth + gap)
  const at = new Map(
    boxes.map((one) => [one.id, { x: x(one.column), y: middle.get(one.id)! - heightOf(one) / 2 }]),
  )
  const tracks = wires.map((wire, n): Track => {
    const first = column.get(wire.from)!
    const stops = [wire.from, ...through[n]!, wire.to].map((id) => middle.get(id)!)
    let path = `M ${x(first) + boxWidth} ${stops[0]}`
    for (let c = 1; c < stops.length; c++) {
      const from = x(first + c - 1) + boxWidth
      const to = x(first + c) - (c === stops.length - 1 ? 2 : 0)
      const half = (from + to) / 2
      path += ` C ${half} ${stops[c - 1]} ${half} ${stops[c]} ${to} ${stops[c]}`
      if (c < stops.length - 1) path += ` H ${to + boxWidth}`
    }
    return {
      path,
      label: { x: x(first) + boxWidth + gap / 2, y: (stops[0]! + stops[1]!) / 2 },
    }
  })
  return { across: true, width, height, wide: boxWidth, at, tracks }
}

function down(boxes: ReadonlyArray<Box>, wires: ReadonlyArray<Wire>, room: number): Placed {
  // Each after all that leads to it, and right under it where it can be.
  const order: Box[] = []
  const left = new Set(boxes)
  while (left.size > 0) {
    const ready = [...left].filter((one) =>
      wires.every((wire) => wire.to !== one.id || order.some((had) => had.id === wire.from)),
    )
    const last = order.at(-1)?.id
    const next =
      ready.find((one) => wires.some((wire) => wire.from === last && wire.to === one.id)) ??
      ready.find((one) => wires.some((wire) => wire.to === one.id)) ??
      ready[0] ??
      [...left][0]!
    order.push(next)
    left.delete(next)
  }
  const row = new Map(order.map((one, at) => [one.id, at]))
  // What does not go to the next box goes round, in a lane at the left: with
  // others to the same box, never beside one that goes elsewhere.
  const lanes: Array<Array<{ readonly from: number; readonly to: number }>> = []
  const laneOf = wires.map((wire) => {
    const from = row.get(wire.from)!
    const to = row.get(wire.to)!
    if (to === from + 1) return null
    const free = lanes.findIndex((had) =>
      had.every((one) => one.to === to || one.to <= from || one.from >= to),
    )
    const lane = free === -1 ? lanes.length : free
    ;(lanes[lane] ??= []).push({ from, to })
    return lane
  })
  const margin = lanes.length * 14 + (lanes.length > 0 ? 14 : 0)
  const width = Math.min(room, margin + 340)
  const wide = width - margin
  const tall = new Map(order.map((one) => [one.id, heightOf(one)]))
  const at = new Map<string, Spot>()
  let height = -34
  for (const one of order) {
    at.set(one.id, { x: margin, y: height + 34 })
    height += 34 + heightOf(one)
  }
  const tracks = wires.map((wire, n): Track => {
    const from = at.get(wire.from)!
    const to = at.get(wire.to)!
    const lane = laneOf[n]
    if (lane === null || lane === undefined) {
      const x = margin + wide / 2
      const y = from.y + tall.get(wire.from)!
      return { path: `M ${x} ${y} V ${to.y - 2}`, label: { x: x + 8, y: (y + to.y) / 2 } }
    }
    const x = margin - 14 - lane * 14
    const start = from.y + tall.get(wire.from)! / 2 + 12
    const end = to.y + tall.get(wire.to)! / 2 - 12
    const turn = Math.sign(end - start) * 6
    return {
      path: `M ${margin} ${start} H ${x + 6} Q ${x} ${start} ${x} ${start + turn} V ${end - turn} Q ${x} ${end} ${x + 6} ${end} H ${margin - 2}`,
      label: null,
    }
  })
  return { across: false, width, height, wide, at, tracks }
}
