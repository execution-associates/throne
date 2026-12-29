// A pipeline as it is shown: its graph, just as items follow it, with how each
// part and line stands. Names, counts and times: never what an item says, nor
// what a decision's model is told of the person.
import type { Db } from "@throne/chat-server/pg"
import { Schema } from "effect"
import { action, type ThroneAction } from "../actions.ts"
import type { Graph } from "./graph.ts"
import { isJob } from "./graph.ts"
import { lineId, type Pipelines, type Placed, type Wiring } from "./pipeline.ts"
import type { JobStore, Trigger } from "./store.ts"
import { JobError } from "./store.ts"

const S = Schema
const optional = Schema.optionalKey

interface LineRow {
  id: string
  paused_at: number | null
  waiting: number
  running: number
  digest: number
  failed: number
  day: number
  last: number | null
  oldest: number | null
}

const nodeView = (node: Placed) => {
  const { id, kind, name } = node
  if (node.kind === "decide")
    return {
      id,
      kind,
      name,
      rules: node.rules.rules.map(({ name, outcome }, at) => ({
        name: name ?? `rule ${at + 1}`,
        outcome,
      })),
      otherwise: node.rules.otherwise,
      questions: Object.keys(node.rules.questions ?? {}),
      model: node.rules.model ?? null,
      context: typeof node.rules.context === "object" ? node.rules.context.script : null,
    }
  if (node.kind === "schedule") return { id, kind, name, config: node.config }
  if (node.kind === "event") return { id, kind, name, match: node.match }
  if (isJob(node) && node.title !== undefined) return { id, kind, name, title: node.title }
  return { id, kind, name }
}

async function view(store: JobStore, pipelines: Pipelines, ref: string, revision?: number) {
  const { db } = store
  const job = await store.must(ref)
  if (!job.spec.pipeline) throw new JobError(`${job.name} is no pipeline`, 409)
  if (revision !== undefined && revision !== job.revision) {
    // Another revision is only its drawing: nothing moves on it.
    const graph = (await store.buildOf(job.id, revision))?.graph as Graph | undefined
    if (!graph) throw new JobError(`no revision ${revision} of ${job.name} that was wired`, 404)
    return {
      pipeline: { name: job.name, revision, live: false },
      parts: graph.nodes.map((node) => nodeView(node)),
      lines: graph.edges.map((edge) => ({ id: lineId(job.id, edge), ...edge })),
    }
  }
  const row = await pipelines.row(job.id)
  const graph: Wiring = row.graph
  const day = Date.now() - 86_400_000
  const [lines, runs, touches, clocks] = await Promise.all([
    db.all<LineRow>(
      `SELECT r.id,r.paused_at,
         count(*) FILTER (WHERE d.state IN ('waiting','deciding'))::int AS waiting,
         count(*) FILTER (WHERE d.state='running')::int AS running,
         count(*) FILTER (WHERE d.state='digest')::int AS digest,
         count(*) FILTER (WHERE d.state='failed' AND d.created>=?)::int AS failed,
         count(*) FILTER (WHERE d.created>=?)::int AS day,
         max(d.created) AS last,
         min(d.created) FILTER (WHERE d.state IN ('waiting','deciding','running')) AS oldest
       FROM push_routes r LEFT JOIN push_deliveries d ON d.route=r.id WHERE r.pipeline=? AND r.enabled=1 GROUP BY r.id`,
      day,
      day,
      job.id,
    ),
    db.all<{ step: string; n: number; last: number }>(
      `SELECT step,count(*) FILTER (WHERE started_at>=?)::int AS n,max(started_at) AS last FROM job_runs WHERE job_id=? GROUP BY step`,
      day,
      job.id,
    ),
    db.all<{ job_id: string; kind: string; name: string; last: number }>(
      "SELECT job_id,kind,name,last FROM job_touches WHERE job_id IN (SELECT jsonb_array_elements_text(?::jsonb)) ORDER BY last DESC,name",
      JSON.stringify(graph.nodes.flatMap((one) => (isJob(one) && one.ref ? [one.ref] : []))),
    ),
    db.all<{ node: string; next_fire: number | null; last_fired: number | null }>(
      "SELECT node,next_fire,last_fired FROM pipeline_clocks WHERE pipeline=?",
      job.id,
    ),
  ])
  const number = (value: number | string | null | undefined) =>
    value === null || value === undefined ? null : Number(value)
  const services = new Map(
    (await db.all<{ job_id: string; state: string }>("SELECT job_id,state FROM job_services")).map(
      (one) => [one.job_id, one.state],
    ),
  )
  const parts = await Promise.all(
    graph.nodes.map(async (node) => {
      const base = nodeView(node)
      const came = runs.find((one) => one.step === node.id)
      const clock = clocks.find((one) => one.node === node.id)
      const entered = {
        came: came?.n ?? 0,
        last_came: number(came?.last),
        ...(clock
          ? { next_fire: number(clock.next_fire), last_fired: number(clock.last_fired) }
          : {}),
      }
      if (node.kind === "started") {
        const its = graph.nodes.find((one) => one.kind === "script" && one.name === node.name)
        const triggers = await db.all<Pick<Trigger, "kind" | "config" | "auth">>(
          "SELECT kind,config,auth FROM job_triggers WHERE job_id=? AND enabled ORDER BY created_at",
          its?.ref ?? "",
        )
        return { ...base, starts: triggers }
      }
      if (!isJob(node)) return { ...base, ...entered }
      const own = await store.get(node.ref!)
      const failed = await db.get<{ status: string; ended_at: number | null }>(
        "SELECT status,ended_at FROM job_runs WHERE job_id=? AND ended_at IS NOT NULL ORDER BY started_at DESC LIMIT 1",
        node.ref!,
      )
      return {
        ...base,
        ...entered,
        // Renamed since: by the name it has now.
        job: own?.name ?? node.name,
        on: own?.enabled ?? false,
        last_run: number(failed?.ended_at),
        state:
          node.kind === "service"
            ? own?.enabled
              ? (services.get(node.ref!) ?? "starting")
              : "stopped"
            : (failed?.status ?? null),
        reaches: touches
          .filter((one) => one.job_id === node.ref)
          .map(({ kind, name, last }) => ({ kind, name, last: Number(last) })),
      }
    }),
  )
  return {
    pipeline: {
      name: job.name,
      description: job.description,
      revision: job.revision,
      live: true,
      on: job.enabled,
      watch: row.watch,
      held_at: number(row.held_at),
      calls: graph.nodes.some((one) => one.kind === "input"),
    },
    parts,
    lines: graph.edges.map((edge) => {
      const id = lineId(job.id, edge)
      const now = lines.find((one) => one.id === id)
      return {
        id,
        ...edge,
        held: now?.paused_at != null,
        waiting: now?.waiting ?? 0,
        running: now?.running ?? 0,
        digest_waiting: now?.digest ?? 0,
        failed: now?.failed ?? 0,
        day: now?.day ?? 0,
        last: number(now?.last),
        oldest: number(now?.oldest),
      }
    }),
  }
}

/** Where a pipeline's run has been: each line it took, in order, and how that stands. */
export async function pathOf(db: Db, journey: string) {
  // Gathered with others, it went on with the first of them: their one script run says so.
  const rows = await db.all<{
    id: number
    route: string
    from_node: string | null
    target: { node?: string }
    state: string
    outcome: string
    run: string | null
    error: string | null
    rule: string | null
    created: number
    settled: number | null
    journey: string
  }>(
    `SELECT d.id,d.route,r.from_node,r.target,d.state,d.outcome,d.run,d.error,d.verdict->>'rule' AS rule,d.created,d.settled,d.journey
       FROM push_deliveries d JOIN push_routes r ON r.id=d.route
       WHERE d.journey=? OR (d.journey IN (SELECT b.journey FROM push_deliveries a JOIN push_deliveries b ON a.run=b.run WHERE a.journey=? AND a.run IS NOT NULL)
             AND d.created>=(SELECT min(settled) FROM push_deliveries WHERE journey=? AND run IS NOT NULL))
       ORDER BY d.id`,
    journey,
    journey,
    journey,
  )
  return rows.map((row) => ({
    line: row.route,
    state: row.state,
    ...(row.rule === null ? {} : { rule: row.rule }),
    ...(row.target.node?.startsWith("decide:") ? { outcome: row.outcome } : {}),
    run: row.run,
    error: row.error,
    at: Number(row.created),
    settled: row.settled === null ? null : Number(row.settled),
    ...(row.journey === journey ? {} : { with: row.journey }),
  }))
}

type Guard = <A, R>(run: (args: A) => Promise<R>) => (args: A) => Promise<R>

export function pipelineActions(
  store: JobStore,
  pipelines: Pipelines,
  guarded: Guard,
): ReadonlyArray<ThroneAction> {
  const Ref = S.String.annotate({ description: "The pipeline's name or id." })
  const Line = optional(
    S.String.annotate({ description: "One line's id (get_pipeline); all of it when left out." }),
  )
  return [
    action({
      name: "get_pipeline",
      description:
        "A pipeline as it runs: its parts (services, scripts, decisions, where it sends) with how each is and what it was seen to reach outside, and its lines with what waits, runs, failed and passed in the last day. It is the graph items follow, never a drawing beside it. revision: another revision's graph. get_run on one of its runs has the path that item took.",
      method: "GET",
      path: "pipelines/:pipeline",
      input: S.Struct({ pipeline: Ref, revision: optional(S.Union([S.Number, S.String])) }),
      run: guarded(({ pipeline, revision }) =>
        view(store, pipelines, pipeline, revision === undefined ? undefined : Number(revision)),
      ),
    }),
    action({
      name: "hold_pipeline",
      description:
        "Hold a pipeline, or one of its lines: what collects goes on, and every item waits where it is until release_pipeline, or until the pipeline is turned off and on again. Nothing is lost, and held items do not run out of time.",
      method: "POST",
      path: "pipelines/:pipeline/hold",
      input: S.Struct({ pipeline: Ref, line: Line }),
      run: guarded(async ({ pipeline, line }) => {
        await pipelines.hold(pipeline, true, line)
        return view(store, pipelines, pipeline)
      }),
    }),
    action({
      name: "release_pipeline",
      description:
        "Let a held pipeline, or one held line, go on: each waiting item once, in order.",
      method: "POST",
      path: "pipelines/:pipeline/release",
      input: S.Struct({ pipeline: Ref, line: Line }),
      run: guarded(async ({ pipeline, line }) => {
        await pipelines.hold(pipeline, false, line)
        return view(store, pipelines, pipeline)
      }),
    }),
    action({
      name: "watch_pipeline",
      description:
        "Watch only (on: true): everything runs and is decided, and nothing is sent to Duet, a bot, a project or a webhook; what was waiting to be sent is not sent later. Its scripts still do what they do. on: false sends from then on.",
      method: "POST",
      path: "pipelines/:pipeline/watch",
      input: S.Struct({ pipeline: Ref, on: S.Boolean }),
      run: guarded(async ({ pipeline, on }) => {
        await pipelines.watch(pipeline, on)
        return view(store, pipelines, pipeline)
      }),
    }),
  ]
}
