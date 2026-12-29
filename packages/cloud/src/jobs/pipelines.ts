// Pipelines on a cloud machine: throne's own (server/src/jobs/pipeline.ts), over the same tables. On a
// machine they are looked at each second. Here nothing is looked at that is not due: `next` says when,
// and what moves an item on by itself (a run that ended, a webhook, a release) looks at once.
import type { Decision } from "../../../server/src/decisions/rules.ts"
import { decisionOf, type Graph } from "../../../server/src/jobs/graph.ts"
import { type PipelineDeps, Pipelines } from "../../../server/src/jobs/pipeline.ts"

/** Why a graph can't run here; undefined when it can. */
export function notHere(
  graph: Graph,
  badDecision: (decision: Decision) => string | undefined,
): string | undefined {
  for (const node of graph.nodes) {
    if (node.kind === "service")
      return `${node.name} is a service, a program that is kept going, and nothing is kept going in the cloud. Give the pipeline a schedule or a webhook in its place.`
    if (node.kind === "duet" || node.kind === "project")
      return `${node.name}: Duet and Claude projects are not reached from the cloud`
    if (node.kind === "decide") {
      const bad = badDecision(decisionOf(node))
      if (bad !== undefined) return `${node.name}: ${bad}`
    }
  }
  return undefined
}

/** How often the lines that expect something are looked at. */
const checkMs = 5 * 60_000

export class CloudPipelines extends Pipelines {
  private checked = 0
  constructor(
    private readonly of: PipelineDeps & {
      /** Does what changes when there is next something to do, and keeps the machine meanwhile. */
      readonly under: (work: () => Promise<void>) => void
    },
  ) {
    super(of)
  }

  override poke(): void {
    this.of.under(() => this.tick())
  }

  /** Whether one that is on starts at this event of throne's. */
  async hears(event: string): Promise<boolean> {
    const { db } = this.of
    return !!(await db.get(
      `SELECT 1 AS n FROM pipelines p JOIN jobs j ON j.id=p.job_id
         WHERE j.enabled AND EXISTS (SELECT 1 FROM json_each(p.graph,'$.nodes') node WHERE
           (node.value->>'kind'='event' AND node.value->>'name'=?) OR (?='run_ended' AND node.value->>'kind'='started')) LIMIT 1`,
      event,
      event,
    ))
  }

  /** When something of theirs is next to be done. */
  async next(): Promise<number | undefined> {
    const { db } = this.of
    const row = await db.get<{ at: number | null }>(dueAt)
    const watched = await db.get<{ n: number }>(
      `SELECT 1 AS n FROM pipelines p JOIN jobs j ON j.id=p.job_id
         WHERE j.enabled AND (p.held_at IS NOT NULL OR p.held_lines<>'[]'
           OR EXISTS (SELECT 1 FROM json_each(p.graph,'$.edges') edge WHERE edge.value->'expect' IS NOT NULL)) LIMIT 1`,
    )
    const times = [row?.at, watched ? this.checked + checkMs : undefined].filter(
      (one) => typeof one === "number",
    )
    return times.length > 0 ? Math.min(...times) : undefined
  }

  /** Whatever is due. */
  async due(): Promise<void> {
    await this.tick()
    if (Date.now() - this.checked < checkMs) return
    this.checked = Date.now()
    await this.check()
  }
}

// A line that has as many under way as it may waits for one of them to end, which is told by itself.
const dueAt = `SELECT min(at) AS at FROM (
  SELECT min(c.next_fire) AS at FROM pipeline_clocks c JOIN jobs j ON j.id=c.pipeline WHERE j.enabled
  UNION ALL
  SELECT min(max(d.due,d.lease_until)) FROM push_deliveries d JOIN push_routes r ON r.id=d.route
    WHERE r.pipeline IS NOT NULL AND r.enabled=1 AND r.paused_at IS NULL AND r.mode='live'
      AND d.state='waiting' AND d.payload IS NOT NULL
      AND r.target->>'kind' IN ('script','pipeline','pipe','webhook')
      AND (SELECT count(DISTINCT b.run) FROM push_deliveries b WHERE b.route=d.route AND b.state='running')
        < coalesce(r.target->>'at_once',1)
  UNION ALL
  SELECT min(d.lease_until) FROM push_deliveries d LEFT JOIN job_runs j ON j.id=d.run
    WHERE d.state='running' AND (j.id IS NULL OR (j.status='queued' AND NOT EXISTS (SELECT 1 FROM job_flows f WHERE f.run=j.id)))
  UNION ALL
  SELECT min(j.ended_at+CASE j.status WHEN 'failed' THEN 5000 ELSE 0 END) FROM push_deliveries d JOIN job_runs j ON j.id=d.run
    WHERE d.state='running' AND j.ended_at IS NOT NULL AND j.retry_at IS NULL
)`
