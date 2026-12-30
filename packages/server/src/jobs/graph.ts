// What a pipeline's graph may be, and what is asked of one. All pure: the
// graph itself is what the pipeline's main.ts wires (sdk/core.ts, `pipeline`).
import { badDecision, type Decision } from "../decisions/rules.ts"
import { badCondition } from "../push/match.ts"
import type { Contract, Graph, GraphEdge, GraphNode } from "./sdk/core.ts"

export type { Contract, Graph, GraphEdge, GraphNode }

/** What only sends: nothing comes out of it. */
export const isEnd = (node: GraphNode): boolean =>
  node.kind === "duet" || node.kind === "bot" || node.kind === "project" || node.kind === "output"
/** What outside throne's own pipeline an item reaches: what watch only keeps it from. */
export const isOutside = (node: GraphNode): boolean =>
  node.kind === "webhook" || (isEnd(node) && node.kind !== "output")
/** What starts scripts, with nothing coming to it. */
export const isClock = (node: GraphNode): boolean =>
  node.kind === "schedule" || node.kind === "event" || node.kind === "started"
/** Whether it is another job: a script, a service or a pipeline. */
export const isJob = (
  node: GraphNode,
): node is Extract<GraphNode, { kind: "service" | "script" | "pipeline" }> =>
  node.kind === "service" || node.kind === "script" || node.kind === "pipeline"

/** A decision as a route keeps it; a script that gives its context is asked as it is needed. */
export const decisionOf = (node: Extract<GraphNode, { kind: "decide" }>): Decision => ({
  model: node.rules.model ?? null,
  questions: (node.rules.questions ?? {}) as Decision["questions"],
  context: typeof node.rules.context === "string" ? node.rules.context : "",
  rules: node.rules.rules as Decision["rules"],
  otherwise: node.rules.otherwise,
  ...(node.rules.unjudged === undefined ? {} : { unjudged: node.rules.unjudged }),
})

/** The parts something passes on its way to `id`, itself not among them. */
export function before(graph: Graph, id: string): ReadonlySet<string> {
  const found = new Set<string>()
  const look = [id]
  for (let at = look.pop(); at !== undefined; at = look.pop())
    for (const edge of graph.edges)
      if (edge.to === at && !found.has(edge.from)) {
        found.add(edge.from)
        look.push(edge.from)
      }
  return found
}

const clock = /^([01]\d|2[0-3]):[0-5]\d$/

/** Why a graph cannot be run, or undefined. */
export function badGraph(graph: Graph): string | undefined {
  const { nodes, edges } = graph
  if (edges.length === 0) return "nothing is wired: hand a part's items on with to()"
  if (nodes.length > 200 || edges.length > 500) return "a pipeline has at most 200 parts"
  const by = new Map(nodes.map((one) => [one.id, one]))
  const pairs = new Set<string>()
  for (const edge of edges) {
    const from = by.get(edge.from)!
    const to = by.get(edge.to)!
    const line = `${from.name} to ${to.name}`
    const pair = `${edge.from} ${edge.on ?? ""} ${edge.to}`
    if (pairs.has(pair)) return `${line} is wired twice`
    pairs.add(pair)
    if (isEnd(from)) return `${line}: nothing comes out of ${from.name}`
    if (to.kind === "service") return `${line}: a service takes nothing, it only emits`
    if (isClock(to) || to.kind === "input") return `${line}: nothing goes into ${to.name}`
    if (edge.gather && to.kind !== "script") return `${line}: gather goes before a script`
    if (edge.digest && !(isEnd(to) && to.kind !== "output"))
      return `${line}: a digest goes to Duet, a bot or a project`
    if (edge.digest?.times.some((one) => !clock.test(one)) || edge.digest?.times.length === 0)
      return `${line}: a digest's times are HH:MM`
    if (edge.digest)
      try {
        new Intl.DateTimeFormat("en", { timeZone: edge.digest.zone })
      } catch {
        return `${line}: ${edge.digest.zone} is no time zone`
      }
    if (edge.instructions !== undefined && !(isEnd(to) && to.kind !== "output"))
      return `${line}: instructions are for Duet, a bot or a project`
    if (edge.gather && edge.gather.most_seconds < edge.gather.quiet_seconds)
      return `${line}: gather's most is at least its quiet`
    for (const one of edge.where ?? []) {
      const bad = badCondition(one)
      if (bad) return `${line}: ${bad}`
    }
  }
  for (const node of nodes) {
    if (node.name.trim() === "" || node.name.length > 128) return `a ${node.kind} needs a name`
    if (node.kind === "script" && node.at_once !== undefined)
      if (!(Number.isInteger(node.at_once) && node.at_once >= 1 && node.at_once <= 32))
        return `${node.name}: at_once is 1 to 32`
    if ("title" in node && node.title !== undefined)
      if (typeof node.title !== "string" || node.title.trim() === "" || node.title.length > 64)
        return `${node.name}: a title is 1 to 64 characters`
    if (node.kind === "decide") {
      const bad = badDecision(decisionOf(node))
      if (bad) return `${node.name}: ${bad}`
    }
    if (before(graph, node.id).has(node.id)) return `${node.name} leads back to itself`
  }
  if (by.has("output") && !by.has("input")) return "an output answers an input: there is none"
  return undefined
}

/** JSON with its keys in one order, so that the same is the same text. */
const plainly = (value: unknown): string =>
  JSON.stringify(value, (_, one: unknown) =>
    typeof one === "object" && one !== null && !Array.isArray(one)
      ? Object.fromEntries(Object.entries(one).toSorted(([a], [b]) => (a < b ? -1 : 1)))
      : one,
  ) ?? "undefined"

/** Which side of a contract is not the same in both, or undefined. */
export const differing = (
  one: Contract,
  other: Contract,
): "input" | "output" | "emits" | undefined =>
  (["input", "output", "emits"] as const).find(
    (side) => plainly(one[side]) !== plainly(other[side]),
  )
