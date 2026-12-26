// A pipeline as its map lays it out. What throne answers is the graph items
// follow (packages/server/src/jobs/pipeline-view.ts); here it is only put in
// columns, folded and worded. Nothing is added to it, so nothing here can say
// something the pipeline does not do. All pure, and tested.
import { ago, elapsed } from "../domain/time.ts"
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
  /** The parts folded into it. */
  readonly members: ReadonlyArray<string>
  /** Against another revision. */
  readonly change: "added" | "removed" | null
  readonly column: number
}
export interface Wire {
  readonly from: string
  readonly to: string
  readonly label: string
  readonly dim: boolean
  readonly held: boolean
  readonly busy: boolean
  readonly change: "added" | "removed" | null
}
export interface Drawn {
  readonly boxes: ReadonlyArray<Box>
  readonly wires: ReadonlyArray<Wire>
}

/** So many that start alike and go to one place are drawn as one. */
const foldFrom = 4

const kindWords: Record<string, string> = {
  service: "Service",
  script: "Script",
  pipeline: "Pipeline",
  webhook: "Webhook",
  decide: "Decision",
  merge: "Together",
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
  part.kind === "schedule" || part.kind === "event"

const eventWords: Record<string, string> = {
  agent_idle: "when an agent finishes",
  run_ended: "when a run ends",
  ask_changed: "when a question changes",
}
/** What starts a script, in words. */
const clockWords = (part: PipelinePart): string =>
  part.kind === "event" ? (eventWords[part.name] ?? part.name) : part.name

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
  const into = lines.filter((one) => one.to === part.id)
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
    last > 0 && waiting + running === 0 ? ago(now, last) : null,
  ].filter((one) => one !== null)
  return { tone, detail: words.slice(0, 3).join(" · ") || "nothing yet" }
}
const spoken = (state: string | null | undefined) => (state ?? "starting").replace("_", " ")

const lineLabel = (line: PipelineLine): string =>
  [
    line.on,
    line.where && line.where.length > 0 ? "some" : null,
    line.gather ? `gathered ${elapsed(line.gather.quiet_seconds * 1000)}` : null,
    line.digest ? line.digest.times.join(" ") : null,
    line.held ? "held" : null,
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
    /** Folded boxes that are open. */
    readonly open: ReadonlyArray<string>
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
  const lines = [...shown.lines, ...(against?.lines.filter((one) => !hasLine.has(one.id)) ?? [])]
  const parts = [...shown.parts, ...(against?.parts.filter((one) => !hasPart.has(one.id)) ?? [])]
  const changeOf = (id: string, here: ReadonlySet<string>, there: ReadonlySet<string>) =>
    !against ? null : !there.has(id) ? "added" : !here.has(id) ? "removed" : null

  const took = path ? new Map(path.map((one) => [one.line, one])) : null
  const began = path?.[0]?.at ?? 0
  const led = only ? leadsTo(lines, only) : null
  const lineLit = (line: PipelineLine) =>
    took ? took.has(line.id) : led ? led.has(line.from) && led.has(line.to) : true

  // What starts a script is said on it: a schedule is no place an item passes.
  const clocks = new Map<string, PipelinePart>()
  const byId = new Map(parts.map((one) => [one.id, one]))
  for (const line of lines) {
    const from = byId.get(line.from)
    if (from && isClock(from)) clocks.set(line.to, from)
  }
  const flows = lines.filter((line) => !isClock(byId.get(line.from)!))
  const places = parts.filter((one) => !isClock(one))

  const boxOf = new Map(places.map((one) => [one.id, one.id]))
  const folds = new Map<string, PipelinePart[]>()
  for (const part of places) {
    const out = flows.filter((one) => one.from === part.id)
    if (out.length !== 1 || flows.some((one) => one.to === part.id)) continue
    if (!["service", "script"].includes(part.kind)) continue
    const key = `fold:${out[0]!.to}`
    folds.set(key, [...(folds.get(key) ?? []), part])
  }
  for (const [key, members] of folds)
    if (members.length < foldFrom || how.open.includes(key)) folds.delete(key)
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

  const boxes: Box[] = []
  for (const part of places) {
    const id = boxOf.get(part.id)!
    if (id !== part.id) continue
    const { tone, detail } = standing(part, lines, now)
    const clock = clocks.get(part.id)
    boxes.push({
      id,
      kind: part.kind,
      title: part.job ?? part.name,
      word: [kindOfPart(part.kind), clock && clockWords(clock)].filter(Boolean).join(", "),
      detail: shown.pipeline.live && !took ? detail : "",
      tone: shown.pipeline.live && !took ? tone : "quiet",
      dim: picks && !lit.has(id),
      members: [],
      change: changeOf(part.id, hasPart, hadPart),
      column: columnOf(id),
    })
  }
  for (const [id, members] of folds) {
    const all = members.map((one) => standing(one, lines, now))
    const worst =
      (["bad", "warn", "good"] as const).find((tone) => all.some((one) => one.tone === tone)) ??
      "quiet"
    const ill = all.filter((one) => one.tone === "bad" || one.tone === "warn").length
    const off = members.filter((one) => one.on === false).length
    const came = members.reduce((n, one) => n + (one.came ?? 0), 0)
    const live = shown.pipeline.live && !took
    boxes.push({
      id,
      kind: "fold",
      title: `${members.length} collectors`,
      word: "Tap to open",
      detail: live
        ? [
            ill > 0 ? `${ill} need a look` : "all well",
            off > 0 ? `${off} off` : null,
            came > 0 ? `${came} today` : null,
          ]
            .filter(Boolean)
            .join(" · ")
        : "",
      tone: live ? worst : "quiet",
      dim: picks && !lit.has(id),
      members: members.map((one) => one.id),
      change: null,
      column: columnOf(id),
    })
  }

  const wires = new Map<string, Wire>()
  for (const line of flows) {
    const from = boxOf.get(line.from)!
    const to = boxOf.get(line.to)!
    const key = `${from} ${line.on ?? ""} ${to}`
    const step = took?.get(line.id)
    const before = wires.get(key)
    wires.set(key, {
      from,
      to,
      label: step
        ? `+${elapsed(Math.max(0, step.at - began))}${step.state === "failed" ? " · failed" : step.settled === null ? ` · ${step.state}` : ""}`
        : (before?.label ?? (took ? "" : lineLabel(line))),
      dim: (before?.dim ?? true) && picks && !lineLit(line),
      held: (before?.held ?? false) || (line.held ?? false),
      busy: (before?.busy ?? false) || (line.running ?? 0) > 0,
      change: changeOf(line.id, hasLine, had),
    })
  }
  return { boxes, wires: [...wires.values()] }
}

export interface Placed {
  readonly across: boolean
  readonly width: number
  readonly height: number
  readonly at: ReadonlyMap<string, { readonly x: number; readonly y: number }>
}
export const boxSize = { width: 184, height: 68 }

/**
 * Where each box goes: across when its columns fit the width at a size to
 * read, else down. Within a column, near what leads to it.
 */
export function placed(
  boxes: ReadonlyArray<Box>,
  wires: ReadonlyArray<Wire>,
  room: number,
): Placed {
  const count = Math.max(0, ...boxes.map((one) => one.column)) + 1
  const gap = 64
  const wide = count * boxSize.width + (count - 1) * gap
  const across = room >= 700 && wide * 0.72 <= room
  const order = new Map<string, number>()
  const columns: Box[][] = Array.from({ length: count }, () => [])
  for (const box of boxes) columns[box.column]!.push(box)
  for (const column of columns) {
    const near = (box: Box) => {
      const from = wires.flatMap((one) => (one.to === box.id ? [order.get(one.from) ?? 0] : []))
      return from.length === 0 ? 0 : from.reduce((a, b) => a + b, 0) / from.length
    }
    column.sort((a, b) => near(a) - near(b))
    column.forEach((box, at) => order.set(box.id, at - (column.length - 1) / 2))
  }
  const at = new Map<string, { x: number; y: number }>()
  if (across) {
    const row = boxSize.height + 20
    const height = Math.max(...columns.map((one) => one.length)) * row - 20
    columns.forEach((column, c) =>
      column.forEach((box, r) =>
        at.set(box.id, {
          x: c * (boxSize.width + gap),
          y: height / 2 + (r - column.length / 2) * row + 10,
        }),
      ),
    )
    return { across, width: wide, height, at }
  }
  const per = Math.max(1, Math.floor((Math.max(room, boxSize.width) + 16) / (boxSize.width + 16)))
  const width = Math.max(
    ...columns.map((one) => Math.min(per, one.length) * (boxSize.width + 16) - 16),
  )
  let y = 0
  for (const column of columns) {
    for (let first = 0; first < column.length; first += per) {
      const row = column.slice(first, first + per)
      const start = (width - (row.length * (boxSize.width + 16) - 16)) / 2
      row.forEach((box, n) => at.set(box.id, { x: start + n * (boxSize.width + 16), y }))
      y += boxSize.height + 16
    }
    y += 32
  }
  return { across, width, height: y - 48, at }
}
