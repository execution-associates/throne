// Pipelines: jobs whose main.ts wires scripts and services together. The
// graph it wires (graph.ts) is kept with its revision, and going live makes
// each line of it a push route (push/store.ts) of the pipeline's own: there
// is no other wiring, so what is drawn from the graph is what items follow.
//
// An item comes in at a service (`emit`), a webhook, a script on a schedule or
// an event, or a call's `input`. From there it is a run of the pipeline, its
// journey: on each line it is a delivery, waiting, then with the script that
// has it (`running`), then delivered as what the script answered goes on, all
// in one transaction. So a crash leaves each item exactly where it was. What
// goes to Duet, a bot or a project, digests and decisions are push/deliver.ts's.
//
// It runs in the throne that holds the runner lease.
import { AsyncLocalStorage } from "node:async_hooks"
import { createHash, randomBytes } from "node:crypto"
import type { Db } from "@throne/chat-server/pg"
import { oneLine, passes, plain, readable } from "../push/match.ts"
import type { Verdict } from "../decisions/rules.ts"
import type { Payload, PushItem, PushTarget, Route } from "../push/model.ts"
import { type PushStore, reopen } from "../push/store.ts"
import type { Telling } from "../push/trouble.ts"
import {
  before,
  decisionOf,
  type Graph,
  type GraphEdge,
  type GraphNode,
  isClock,
  isJob,
  isOutside,
  type Contract,
  differing,
} from "./graph.ts"
import type { EventConfig, ScheduleConfig } from "./spec.ts"
import { kindOf } from "./spec.ts"
import type { Build } from "./build.ts"
import { type Job, JobError, type JobStore, nextOf, type RunSummary } from "./store.ts"

/** Jobs saved together, by their ids, as they were built. */
export type Along = ReadonlyMap<string, Build>
/** What a job takes and gives, as it was built. */
export const contractOf = (build: Build | undefined): Contract | undefined =>
  build?.contract ?? build?.graph?.own

/** A graph whose parts are found: `ref` is the job, webhook, bot or project each is. */
export type Placed = GraphNode & { readonly ref?: string }
export interface Wiring extends Graph {
  readonly nodes: ReadonlyArray<Placed>
}

interface Row {
  job_id: string
  revision: number
  graph: Wiring
  watch: boolean
  held_at: number | null
  held_lines: ReadonlyArray<string>
  stopped: ReadonlyArray<string>
  since: number
  enabled: boolean
  name: string
}
interface Moving {
  id: number
  route: string
  entry: number | null
  payload: Payload
  outcome: string
  attempts: number
  gather_key: string | null
  journey: string | null
  run: string | null
  pipeline: string
  target: Extract<PushTarget, { kind: "script" | "pipeline" | "pipe" | "webhook" }>
  gathers: boolean
  verdict: Verdict | null
}

export interface PipelineDeps {
  readonly db: Db
  readonly jobs: JobStore
  readonly push: PushStore
  /** Starts a run of a script, or of a pipeline part; the same id again is that run. */
  readonly start: (
    job: string,
    how: { readonly id: string; readonly trigger_kind: string; readonly input: unknown },
  ) => Promise<RunSummary>
  readonly cancel: (run: string, why: string) => Promise<unknown>
  /** Wakes a run that waits for one of a pipeline's. */
  readonly wake: (run: string) => Promise<unknown>
  readonly ended: (run: RunSummary) => Promise<void>
  readonly bot: (name: string) => Promise<string>
  readonly project: (given: string) => Promise<{ readonly id: string; readonly name: string }>
  /** Whether this throne runs them. */
  readonly held: () => boolean
  readonly tell?: Telling
  readonly log?: (line: string) => void
  readonly now?: () => number
}

const open = "('deciding','waiting','digest','running')"
/** The journeys that `r` was gathered into; not one that was cancelled, which the rest went on without. */
const together = `FROM push_deliveries a JOIN push_deliveries b ON b.run=a.run AND b.id<a.id AND b.journey<>a.journey
  JOIN job_runs o ON o.id=b.journey AND o.status<>'cancelled' WHERE a.journey=r.id AND a.run IS NOT NULL`
const tries = 12
const leaseMs = 60_000
/** Items of one kind a script is given at once. */
const gatheredMost = 100
const dayMs = 86_400_000
/** How the error of a run that never began starts (runner.ts). */
const notStarted = "it did not start: "
const idsOf = (rows: ReadonlyArray<{ readonly id: number }>) =>
  JSON.stringify(rows.map((row) => Number(row.id)))
const chosen = "id IN (SELECT value::bigint FROM jsonb_array_elements_text(?::jsonb))"

/** A line's route: the same line keeps it from one revision to the next, and what waits on it with it. */
export const lineId = (pipeline: string, edge: Pick<GraphEdge, "from" | "on" | "to">): string =>
  `rte_${createHash("sha256")
    .update(JSON.stringify([pipeline, edge.from, edge.on ?? null, edge.to]))
    .digest("hex")
    .slice(0, 24)}`

/** What a part gave, as an item: text, something with a text of its own, or any other value. */
export function itemOf(value: unknown): PushItem {
  if (typeof value === "string") return { text: value, value }
  const one = (typeof value === "object" && value !== null ? value : {}) as Record<string, unknown>
  const word = (given: unknown) =>
    typeof given === "string" && given.trim() !== "" ? given.slice(0, 500) : undefined
  const id = typeof one.id === "number" ? String(one.id) : word(one.id)
  if (typeof one.text !== "string")
    return { ...(id === undefined ? {} : { id }), text: readable(value), data: value, value }
  const at = typeof one.at === "number" ? one.at : Date.parse(String(one.at ?? ""))
  const facts = one.facts
  return {
    ...(id === undefined ? {} : { id }),
    ...(Number.isFinite(at) ? { at } : {}),
    ...(word(one.from) === undefined ? {} : { from: oneLine(String(one.from)) }),
    ...(word(one.title) === undefined ? {} : { title: oneLine(String(one.title)) }),
    text: plain(one.text),
    ...(word(one.note) === undefined ? {} : { note: String(one.note) }),
    ...(one.data === undefined ? {} : { data: one.data }),
    ...(typeof facts === "object" && facts !== null && !Array.isArray(facts)
      ? { facts: facts as Record<string, unknown> }
      : {}),
    value,
  }
}

/** What a script is given of a delivery: what the part before gave, or what came by a webhook. */
export const valueOf = (payload: Payload): unknown => {
  if (payload.value !== undefined) return payload.value
  const { source: _, headers: _headers, excluded: _excluded, why: _why, at, ...item } = payload
  return { ...item, at: new Date(at).toISOString() }
}
/** A script after a decision is given what was decided with the item, under `decided`. */
const withDecision = (value: unknown, { outcome, verdict }: Moving): unknown =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? {
        ...value,
        decided: {
          outcome,
          rule: verdict?.rule ?? null,
          ...(verdict?.unclassified === undefined ? {} : { unclassified: verdict.unclassified }),
          ...(verdict?.decided === undefined ? {} : { answers: verdict.decided.answers }),
        },
      }
    : value
const again = (payload: Payload): PushItem => {
  const { source: _, headers: _headers, excluded: _excluded, why: _why, ...item } = payload
  return { ...item, value: valueOf(payload) }
}
/** What a script answered, one by one. */
const answersOf = (output: unknown): ReadonlyArray<unknown> =>
  output === null || output === undefined
    ? []
    : Array.isArray(output)
      ? output.filter((one) => one !== null && one !== undefined)
      : [output]

export class Pipelines {
  private going: Promise<void> | undefined
  private more = false
  /**
   * Out of whatever asked for a look: from inside a run's own workflow step, as
   * when a script ends, DBOS starts and wakes nothing.
   */
  private readonly outside = AsyncLocalStorage.snapshot()
  /** Runs being started here, so a look meanwhile does not start them too. */
  private readonly starting = new Set<string>()

  constructor(private readonly deps: PipelineDeps) {}

  private get db() {
    return this.deps.db
  }
  private now() {
    return this.deps.now?.() ?? Date.now()
  }
  /** A transaction that makes or changes runs, in turn with the runner's (store.ts, `inTurn`). */
  private inTurn<T>(work: () => Promise<T>): Promise<T> {
    return this.deps.jobs.inTurn(() => this.db.tx(work))
  }

  // ---- what is live ---------------------------------------------------------------

  private async rows(which = "true", ...params: Array<string | number>): Promise<Row[]> {
    const rows = await this.db.all<Row>(
      `SELECT p.*, j.enabled, j.name FROM pipelines p JOIN jobs j ON j.id=p.job_id WHERE ${which} ORDER BY j.name`,
      ...params,
    )
    // The database answers a yes as 1.
    return rows.map((row) => ({ ...row, watch: Boolean(row.watch), enabled: Boolean(row.enabled) }))
  }
  async row(ref: string): Promise<Row> {
    const [row] = await this.rows("(j.id=? OR j.name=?)", ref, ref)
    if (row) return row
    const job = await this.deps.jobs.must(ref)
    throw new JobError(
      job.spec.pipeline
        ? `${job.name} is not live: its wiring failed`
        : `${job.name} is no pipeline`,
      409,
    )
  }
  /** The live pipelines a job is a part of. */
  async using(jobId: string): Promise<ReadonlyArray<Row>> {
    return this.rows("p.graph @> ?::jsonb", JSON.stringify({ nodes: [{ ref: jobId }] }))
  }

  /** Finds each part of a graph; throws, saying which is not there. */
  async place(
    job: Pick<Job, "id" | "name">,
    graph: Graph,
    /** What is saved with it, by the job's id: held to that, not to what is live. */
    along: Along = new Map(),
  ): Promise<Wiring> {
    const nodes: Placed[] = []
    for (const node of graph.nodes) {
      if (isJob(node)) {
        const found = await this.deps.jobs.get(node.name)
        if (!found) throw new JobError(`there is no ${node.kind} named ${node.name}`, 422)
        // A bot's job is the bot's to start: it can be here, but nothing here starts it.
        const its = graph.edges.filter((edge) => edge.to === node.id)
        const own = its.length > 0 && its.every((edge) => edge.from.startsWith("started:"))
        if ((found.spec.bot && !own) || kindOf(found.spec) !== node.kind)
          throw new JobError(
            `${node.name} is ${found.spec.bot ? "a bot's job" : `a ${kindOf(found.spec)}`}, not a ${node.kind}`,
            422,
          )
        if (node.kind === "pipeline") await this.nests(job, found, along)
        await this.keeps(found, node.name, graph.contracts?.[node.name], along)
        nodes.push({ ...node, ref: found.id })
      } else if (node.kind === "webhook") {
        const source = await this.deps.push.source(node.name)
        if (!source) throw new JobError(`there is no webhook named ${node.name}`, 422)
        nodes.push({ ...node, ref: source.id })
      } else if (node.kind === "bot") {
        const id = await this.deps.bot(node.name).catch(() => {
          throw new JobError(`there is no bot named ${node.name}`, 422)
        })
        nodes.push({ ...node, ref: id })
      } else if (node.kind === "project") {
        const { id, name } = await this.deps.project(node.name)
        nodes.push({ ...node, name, ref: id })
      } else if (node.kind === "schedule") {
        // A cron that cannot be read, or never comes, is said now.
        if (nextOf(node.config as ScheduleConfig, this.now()) === null)
          throw new JobError(`${node.name} never comes`, 422)
        nodes.push(node)
      } else if (node.kind === "decide" && typeof node.rules.context === "object") {
        const { script } = node.rules.context
        const found = await this.deps.jobs.get(script)
        if (!found || kindOf(found.spec) !== "script")
          throw new JobError(`there is no script named ${script} to give a context`, 422)
        await this.keeps(found, script, graph.contracts?.[script], along)
        nodes.push({ ...node, ref: found.id })
      } else nodes.push(node)
    }
    return {
      nodes,
      edges: graph.edges,
      ...(graph.contracts === undefined ? {} : { contracts: graph.contracts }),
    }
  }

  /** Refuses a part this pipeline has another way than the job itself says it is. */
  private async keeps(
    part: Job,
    name: string,
    has: Contract | undefined,
    along: Along,
  ): Promise<void> {
    if (has === undefined) return
    const own = along.has(part.id)
      ? contractOf(along.get(part.id))
      : contractOf(await this.deps.jobs.buildOf(part.id, part.revision))
    const differs = own === undefined ? "a contract" : differing(has, own)
    if (differs === undefined) return
    throw new JobError(
      own === undefined
        ? `${name} has no contract yet: save it first`
        : `${name} ${differs} is another here than in the job itself: take its definition from one file`,
      422,
    )
  }

  /** Why a job's new revision would break a pipeline it is in: undefined when it would not. */
  async breaks(
    job: Pick<Job, "id">,
    next: Contract | undefined,
    /** Pipelines saved with it: each is held to it as it is placed. */
    along: Along = new Map(),
  ): Promise<string | undefined> {
    for (const row of await this.using(job.id)) {
      if (along.has(row.job_id)) continue
      // By the name it was wired by: it may have another since.
      const node = row.graph.nodes.find((one) => one.ref === job.id)
      const name =
        node?.kind === "decide" && typeof node.rules.context === "object"
          ? node.rules.context.script
          : (node?.name ?? "")
      const has = row.graph.contracts?.[name]
      const differs =
        has === undefined ? undefined : next === undefined ? "contract" : differing(has, next)
      if (differs !== undefined)
        return `${row.name} has ${name} as a part, and its ${differs} would no longer be what is wired there: save both together (save_jobs)`
    }
    return undefined
  }

  /** Whether a placed graph still fits its parts: asked again as it goes live, beside other saves. */
  async fits(graph: Wiring, along: Along): Promise<void> {
    for (const node of graph.nodes) {
      const name =
        node.kind === "decide" && typeof node.rules.context === "object"
          ? node.rules.context.script
          : node.name
      const has = graph.contracts?.[name]
      if (has === undefined || !node.ref) continue
      await this.keeps(await this.deps.jobs.must(node.ref), name, has, along)
    }
  }

  /** How many items are on their way to a script or a pipeline, given what the part before made of them. */
  async coming(jobId: string): Promise<number> {
    let n = 0
    for (const row of await this.using(jobId)) {
      const lines = row.graph.edges
        .filter((edge) => row.graph.nodes.some((one) => one.ref === jobId && one.id === edge.to))
        .map((edge) => lineId(row.job_id, edge))
      const [found] = await this.db.all<{ n: number }>(
        `SELECT count(*)::int AS n FROM push_deliveries
           WHERE route IN (SELECT jsonb_array_elements_text(?::jsonb)) AND state IN ('waiting','running')`,
        JSON.stringify(lines),
      )
      n += found?.n ?? 0
    }
    return n
  }

  /** Refuses a pipeline inside one that is inside it. */
  private async nests(
    job: Pick<Job, "id" | "name">,
    part: Job,
    along: Along = new Map(),
  ): Promise<void> {
    const seen = new Set<string>()
    const look = [part.id]
    for (let id = look.pop(); id !== undefined; id = look.pop()) {
      if (id === job.id) throw new JobError(`${part.name} has ${job.name} in it already`, 422)
      if (seen.has(id)) continue
      seen.add(id)
      const [row] = await this.rows("j.id=?", id)
      // What it will be, when it is saved with this one: its parts are still only names.
      const nodes: ReadonlyArray<Placed> = along.get(id)?.graph?.nodes ?? row?.graph.nodes ?? []
      if (id === part.id && !nodes.some((one) => one.kind === "input"))
        throw new JobError(`${part.name} takes no input, so it is no part of another`, 422)
      for (const one of nodes)
        if (one.kind === "pipeline") {
          const inner = one.ref ?? (await this.deps.jobs.get(one.name))?.id
          if (inner) look.push(inner)
        }
    }
  }

  private targetOf(row: Pick<Row, "job_id" | "name">, node: Placed): PushTarget {
    switch (node.kind) {
      case "script":
      case "pipeline":
        return {
          kind: node.kind,
          id: node.ref!,
          name: node.name,
          node: node.id,
          at_once: node.at_once ?? 4,
        }
      case "duet":
        return { kind: "duet", channel: node.name }
      case "bot":
      case "webhook":
      case "project":
        return { kind: node.kind, id: node.ref!, name: node.name }
      default:
        return { kind: "pipe", id: row.job_id, name: row.name, node: node.id }
    }
  }

  /**
   * Makes a placed graph the pipeline's, all of it or none: in the caller's
   * transaction, the one its revision goes live in. A line that is gone while
   * something waits on it refuses the whole.
   */
  async install(job: Pick<Job, "id" | "name">, revision: number, graph: Wiring): Promise<void> {
    await this.db.tx(async () => {
      const now = this.now()
      await this.db.run(
        `INSERT INTO pipelines(job_id,revision,graph,since) VALUES (?,?,?::jsonb,?)
           ON CONFLICT (job_id) DO UPDATE SET revision=excluded.revision,graph=excluded.graph,since=excluded.since`,
        job.id,
        revision,
        JSON.stringify(graph),
        now,
      )
      const name = `pipeline:${job.name}`
      await this.db.run(
        `INSERT INTO push_sources(id,name,kind,owner,created,pipeline) VALUES (?,?,'webhook','you',?,?)
           ON CONFLICT (id) DO UPDATE SET name=excluded.name`,
        `src_${job.id.slice(4)}`,
        name,
        now,
        job.id,
      )
      const own = `src_${job.id.slice(4)}`
      const row = (await this.rows("j.id=?", job.id))[0]!
      const by = new Map(graph.nodes.map((one) => [one.id, one]))
      const lines = new Set<string>()
      const put = async (
        id: string,
        source: string,
        from: string | null,
        to: Placed,
        edge: Partial<GraphEdge>,
      ) => {
        lines.add(id)
        const decision =
          to.kind === "decide"
            ? { ...decisionOf(to), ...(to.ref === undefined ? {} : { context_from: to.ref }) }
            : null
        await this.db.run(
          `INSERT INTO push_routes(id,source,name,target,filter,outcome,digest,gather,decision,mode,content,instructions,enabled,created,pipeline,from_node,port)
             VALUES (?,?,?,?::jsonb,?::jsonb,?,?::jsonb,?::jsonb,?::jsonb,?,'inline',?,1,?,?,?,?)
           ON CONFLICT (id) DO UPDATE SET source=excluded.source,name=excluded.name,target=excluded.target,filter=excluded.filter,
             outcome=excluded.outcome,
             slot=CASE WHEN push_routes.digest IS DISTINCT FROM excluded.digest THEN NULL ELSE push_routes.slot END,
             digest=excluded.digest,gather=excluded.gather,decision=excluded.decision,mode=excluded.mode,
             instructions=excluded.instructions,enabled=1,problem=NULL`,
          id,
          source,
          job.name,
          JSON.stringify(this.targetOf(row, to)),
          JSON.stringify(edge.where ?? []),
          edge.digest ? "digest" : "deliver",
          edge.digest ? JSON.stringify(edge.digest) : null,
          edge.gather ? JSON.stringify(edge.gather) : null,
          decision === null ? null : JSON.stringify(decision),
          row.watch && isOutside(to) ? "shadow" : "live",
          edge.instructions ?? null,
          now,
          job.id,
          from,
          edge.on ?? null,
        )
        // A digest it no longer gathers for goes with the rest.
        if (!edge.digest)
          await this.db.run(
            "UPDATE push_deliveries SET state='waiting',due=?,waiting_since=? WHERE route=? AND state='digest'",
            now,
            now,
            id,
          )
      }
      for (const edge of graph.edges)
        await put(lineId(job.id, edge), own, edge.from, by.get(edge.to)!, edge)
      // What comes by a webhook comes in at its part.
      for (const node of graph.nodes)
        if (node.kind === "webhook" && graph.edges.some((edge) => edge.from === node.id))
          await put(
            lineId(job.id, { from: "", to: node.id }),
            node.ref!,
            null,
            { ...node, kind: "merge" },
            {},
          )
      for (const gone of await this.db.all<{ id: string; from_node: string | null; n: number }>(
        `SELECT r.id,r.from_node,(SELECT count(*)::int FROM push_deliveries d WHERE d.route=r.id AND d.state IN ${open}) AS n
           FROM push_routes r WHERE r.pipeline=? AND r.enabled=1 AND r.id NOT IN (SELECT jsonb_array_elements_text(?::jsonb))`,
        job.id,
        JSON.stringify([...lines]),
      )) {
        if (gone.n > 0)
          throw new JobError(
            `${gone.n} ${gone.n === 1 ? "item is" : "items are"} still on a line from ${gone.from_node?.replace(/^\w+:/, "") ?? "a webhook"} that this takes away: let ${gone.n === 1 ? "it" : "them"} go on first`,
            409,
          )
        await this.db.run("UPDATE push_routes SET enabled=0 WHERE id=?", gone.id)
      }
      const clocks = graph.nodes.filter((one) => isClock(one) && one.kind !== "started")
      await this.db.run(
        "DELETE FROM pipeline_clocks WHERE pipeline=? AND node NOT IN (SELECT jsonb_array_elements_text(?::jsonb))",
        job.id,
        JSON.stringify(clocks.map((one) => one.id)),
      )
      for (const node of clocks) {
        const config =
          node.kind === "schedule"
            ? node.config
            : { event: node.name, match: (node as { match?: object }).match ?? {} }
        await this.db.run(
          `INSERT INTO pipeline_clocks(pipeline,node,config,next_fire) VALUES (?,?,?::jsonb,?)
             ON CONFLICT (pipeline,node) DO UPDATE SET config=excluded.config,
               next_fire=CASE WHEN pipeline_clocks.config=excluded.config THEN pipeline_clocks.next_fire ELSE excluded.next_fire END`,
          job.id,
          node.id,
          JSON.stringify(config),
          node.kind === "schedule" ? nextOf(node.config as ScheduleConfig, now) : null,
        )
      }
      await this.pauses(job.id)
    })
  }

  /** Which lines are held, from what is held and whether it is on. */
  private async pauses(pipeline: string): Promise<void> {
    const row = (await this.rows("j.id=?", pipeline))[0]
    if (!row) return
    const now = this.now()
    const kinds = new Map(row.graph.nodes.map((one) => [one.id, one]))
    for (const line of await this.db.all<{
      id: string
      from_node: string | null
      paused_at: number | null
    }>("SELECT id,from_node,paused_at FROM push_routes WHERE pipeline=? AND enabled=1", pipeline)) {
      const from = line.from_node === null ? undefined : kinds.get(line.from_node)
      // While all is held, what collects goes on: it is what comes of it that waits.
      const held =
        !row.enabled ||
        (row.held_at !== null && from !== undefined && !isClock(from)) ||
        row.held_lines.includes(line.id)
      if (held === (line.paused_at !== null)) continue
      await this.db.run(
        held
          ? "UPDATE push_routes SET paused_at=? WHERE id=?"
          : "UPDATE push_routes SET paused_at=NULL,resumed_at=? WHERE id=?",
        now,
        line.id,
      )
      // It could not be had while it was held: only from now on is it late.
      if (!held)
        await this.db.run(
          "UPDATE push_deliveries SET waiting_since=? WHERE route=? AND state='waiting'",
          now,
          line.id,
        )
    }
  }

  /** Holds the whole pipeline or one of its lines, or lets it go on. */
  async hold(ref: string, on: boolean, line?: string): Promise<void> {
    await this.db.tx(async () => {
      const row = await this.row(ref)
      if (line === undefined)
        await this.db.run(
          "UPDATE pipelines SET held_at=?,held_lines='[]' WHERE job_id=?",
          on ? (row.held_at ?? this.now()) : null,
          row.job_id,
        )
      else {
        if (!row.graph.edges.some((edge) => lineId(row.job_id, edge) === line))
          throw new JobError(`${row.name} has no line ${line} (get_pipeline)`, 404)
        if (!on && row.held_at !== null)
          throw new JobError(`all of ${row.name} is held: release it whole`, 409)
        const others = row.held_lines.filter((one) => one !== line)
        await this.db.run(
          "UPDATE pipelines SET held_lines=?::jsonb WHERE job_id=?",
          JSON.stringify(on ? [...others, line] : others),
          row.job_id,
        )
      }
      await this.pauses(row.job_id)
    })
    this.poke()
  }

  /** Holds the lines another decision model has come behind, until they are released or it is turned off and on. */
  async holdDecided(models: ReadonlyArray<string | null>): Promise<number> {
    let n = 0
    for (const row of await this.rows())
      for (const edge of row.graph.edges) {
        const node = row.graph.nodes.find((one) => one.id === edge.to)
        if (node?.kind !== "decide" || !node.rules.rules.some((one) => one.answers?.length))
          continue
        if (!models.includes(node.rules.model ?? null)) continue
        await this.hold(row.job_id, true, lineId(row.job_id, edge))
        n++
      }
    return n
  }

  /** Watch only: everything runs, and nothing reaches Duet, a bot, a project or a webhook. */
  async watch(ref: string, on: boolean): Promise<void> {
    await this.db.tx(async () => {
      const row = await this.row(ref)
      await this.db.run("UPDATE pipelines SET watch=? WHERE job_id=?", on, row.job_id)
      const outside = row.graph.edges.filter((edge) =>
        isOutside(row.graph.nodes.find((one) => one.id === edge.to)!),
      )
      for (const edge of outside) {
        const id = lineId(row.job_id, edge)
        await this.db.run("UPDATE push_routes SET mode=? WHERE id=?", on ? "shadow" : "live", id)
        // What was to be sent and has not been is not sent later either.
        if (on)
          await this.db.run(
            `UPDATE push_deliveries SET state='shadow',payload=NULL,settled=? WHERE route=? AND state IN ('waiting','digest')`,
            this.now(),
            id,
          )
      }
    })
    this.poke()
  }

  /**
   * After a pipeline is turned on or off. Off, it holds all and the services
   * only it uses stop; on, those start again, and no other that was off. On
   * also ends any hold: the person's one switch is enough to get it going.
   */
  async turned(jobId: string, on: boolean): Promise<void> {
    await this.db.tx(async () => {
      const [row] = await this.rows("j.id=?", jobId)
      if (!row) return
      if (on) {
        for (const id of row.stopped)
          if (await this.deps.jobs.get(id)) await this.deps.jobs.update(id, { enabled: true })
        await this.db.run(
          "UPDATE pipelines SET stopped='[]',held_at=NULL,held_lines='[]' WHERE job_id=?",
          jobId,
        )
      } else {
        const stopped: string[] = []
        for (const node of row.graph.nodes) {
          if (node.kind !== "service") continue
          const job = await this.deps.jobs.get(node.ref!)
          const others = (await this.using(node.ref!)).filter(
            (one) => one.enabled && one.job_id !== jobId,
          )
          if (!job?.enabled || others.length > 0) continue
          await this.deps.jobs.update(job.id, { enabled: false })
          stopped.push(job.id)
        }
        // Turned off twice, those of the first time are still to be started.
        await this.db.run(
          "UPDATE pipelines SET stopped=?::jsonb WHERE job_id=?",
          JSON.stringify([...new Set([...row.stopped, ...stopped])]),
          jobId,
        )
      }
      await this.pauses(jobId)
    })
    this.poke()
  }

  /**
   * Before a pipeline is turned on: its next times are from now, and what it
   * missed while off is not made up for. Before, so no look finds it on and late.
   */
  async rewind(jobId: string): Promise<void> {
    const now = this.now()
    await this.db.tx(async () => {
      for (const one of await this.db.all<{ node: string; config: ScheduleConfig }>(
        "SELECT node,config FROM pipeline_clocks WHERE pipeline=? AND next_fire<=?",
        jobId,
        now,
      ))
        await this.db.run(
          "UPDATE pipeline_clocks SET next_fire=? WHERE pipeline=? AND node=?",
          nextOf(one.config, now),
          jobId,
          one.node,
        )
    })
  }

  /** Its source is called by its name, in the log. */
  async renamed(jobId: string, name: string): Promise<void> {
    await this.db.run("UPDATE push_sources SET name=? WHERE pipeline=?", `pipeline:${name}`, jobId)
  }

  // ---- what comes in ---------------------------------------------------------------

  /** A service's item, to every pipeline it is in that is on. */
  async emit(jobId: string, value: unknown, fallback: string): Promise<void> {
    const using = await this.using(jobId)
    const live = using.filter((one) => one.enabled)
    if (live.length === 0)
      throw new JobError(
        using.length === 0
          ? "no pipeline has this service in it"
          : `${using.map((one) => one.name).join(", ")} is turned off`,
        409,
      )
    const item = itemOf(value)
    await this.inTurn(async () => {
      for (const row of live)
        for (const node of row.graph.nodes)
          if (node.ref === jobId && node.kind === "service")
            await this.enter(row, node.id, { ...item, id: item.id ?? fallback }, "emit")
    })
    this.poke()
  }

  /** An item's start in a pipeline: into the log, unless its id came before, and a run of its own. */
  private async enter(
    row: Pick<Row, "job_id" | "revision">,
    node: string,
    item: PushItem,
    kind: string,
    more: { readonly entry?: number | null; readonly run?: string; readonly parent?: string } = {},
  ): Promise<string | undefined> {
    const source = await this.deps.push.pipelineSource(row.job_id)
    let journey: string | undefined
    await this.deps.push.accept(source, item, {
      node,
      ...(more.entry === undefined ? {} : { entry: more.entry }),
      begin: async () => {
        journey = more.run ?? `run_${randomBytes(10).toString("hex")}`
        await this.db.get(
          "SELECT pg_advisory_xact_lock(hashtextextended(?,0))",
          `job:${row.job_id}`,
        )
        await this.db.run(
          `INSERT INTO job_runs(id,job_id,revision,n,trigger_kind,input,status,started_at,parent_id,attempt,step)
             VALUES (?,?,?,(SELECT coalesce(max(n),0)+1 FROM job_runs WHERE job_id=?),?,?::jsonb,'running',?,?,1,?)`,
          journey,
          row.job_id,
          row.revision,
          row.job_id,
          kind,
          JSON.stringify(item.value ?? null),
          this.now(),
          more.parent ?? null,
          node,
        )
        return journey
      },
    })
    return journey
  }

  /** A call: the pipeline's run, begun with its input. The same id again is that run. */
  async begin(
    job: Job,
    how: {
      readonly id?: string
      readonly trigger_kind: string
      readonly input: unknown
      readonly parent_id?: string
    },
  ): Promise<RunSummary> {
    const id = how.id ?? `run_${randomBytes(10).toString("hex")}`
    await this.inTurn(async () => {
      if (await this.deps.jobs.run(id)) return
      const row = await this.row(job.id)
      if (!row.enabled) throw new JobError(`${job.name} is turned off`, 409)
      if (!row.graph.nodes.some((one) => one.kind === "input"))
        throw new JobError(`${job.name} takes no input: what it is wired to starts it`, 409)
      // Two calls with one input are two calls.
      const { id: _, ...item } = itemOf(how.input)
      await this.enter(row, "input", { ...item, value: how.input ?? null }, how.trigger_kind, {
        run: id,
        ...(how.parent_id === undefined ? {} : { parent: how.parent_id }),
      })
    })
    this.poke()
    return (await this.deps.jobs.run(id))!
  }

  /** Ends a pipeline's run: what is still on its way stops, its scripts too. */
  async cancel(journey: string, why: string): Promise<void> {
    const rows = await this.db.all<{ run: string | null }>(
      `UPDATE push_deliveries SET state='failed',error=?,settled=? WHERE journey=? AND state IN ${open} RETURNING run`,
      why,
      this.now(),
      journey,
    )
    await this.deps.jobs.markRun(journey, "cancelled", { error: why })
    for (const run of new Set(rows.flatMap((one) => (one.run === null ? [] : [one.run])))) {
      // Others gathered with it are still at it.
      if (await this.db.get("SELECT 1 FROM push_deliveries WHERE run=? AND state='running'", run))
        continue
      await this.deps.cancel(run, why).catch(() => undefined)
    }
  }

  /** Something happened in throne (clock.ts): the scripts that wait for it get it, once. */
  async happened(event: {
    readonly seq: number
    readonly event: string
    readonly fields: Record<string, string>
    readonly at: number
  }): Promise<void> {
    if (event.event === "run_ended" && event.fields.status === "succeeded")
      await this.ranItself(event.fields.job_id!, event.fields.run!)
    const clocks = await this.db.all<{ pipeline: string; node: string; config: EventConfig }>(
      "SELECT c.pipeline,c.node,c.config FROM pipeline_clocks c JOIN jobs j ON j.id=c.pipeline WHERE j.enabled AND c.config->>'event'=?",
      event.event,
    )
    for (const { pipeline, node, config } of clocks) {
      if (Object.entries(config.match ?? {}).some(([key, value]) => event.fields[key] !== value))
        continue
      const row = (await this.rows("j.id=?", pipeline))[0]!
      // Its own runs ending would start it again, for ever.
      const own = event.fields.job_id
      if (event.event === "run_ended")
        if (own === pipeline || row.graph.nodes.some((one) => one.ref === own)) continue
      await this.db.tx(async () => {
        const source = await this.deps.push.pipelineSource(pipeline)
        const { changes } = await this.db.run(
          "INSERT INTO push_seen(source,id,at) VALUES (?,?,?) ON CONFLICT DO NOTHING",
          source.id,
          `event ${event.seq} ${node}`,
          this.now(),
        )
        if (changes === 0) return
        await this.fire(pipeline, node, {
          event: event.event,
          ...event.fields,
          at: new Date(event.at).toISOString(),
        })
      })
    }
    if (clocks.length > 0) this.poke()
  }

  /**
   * A script that something of its own started has ended: what it answered
   * comes in where it is `started`. On a pipeline that is off it waits there.
   */
  private async ranItself(jobId: string, run: string): Promise<void> {
    const using = (await this.using(jobId)).flatMap((row) => {
      const node = row.graph.nodes.find((one) => one.kind === "script" && one.ref === jobId)
      const here =
        node &&
        row.graph.edges.some((one) => one.from === `started:${node.name}` && one.to === node.id)
      return here && row.graph.edges.some((one) => one.from === node.id)
        ? [{ row, node: node.id }]
        : []
    })
    if (using.length === 0) return
    // Started by what its first try was: a pipeline's own, or another job's, is that one's.
    const first = await this.db.get<{ trigger_kind: string }>(
      `WITH RECURSIVE tries AS (SELECT id,trigger_kind,forked_from FROM job_runs WHERE id=?
         UNION ALL SELECT r.id,r.trigger_kind,r.forked_from FROM job_runs r JOIN tries t ON r.id=t.forked_from AND t.trigger_kind='retry')
       SELECT trigger_kind FROM tries WHERE trigger_kind<>'retry' LIMIT 1`,
      run,
    )
    if (first === undefined || first.trigger_kind === "pipeline" || first.trigger_kind === "job")
      return
    const answers = answersOf(await this.deps.jobs.runOutput(run))
    if (answers.length === 0) return
    await this.inTurn(async () => {
      for (const { row, node } of using)
        for (const [at, value] of answers.entries()) {
          const item = itemOf(value)
          await this.enter(row, node, { ...item, id: item.id ?? `${run} ${at}` }, "emit")
        }
    })
    this.poke()
  }

  private async linesFrom(source: string, node: string, port: string | null, item: PushItem) {
    return (await this.deps.push.routes(source)).filter(
      (one: Route) =>
        one.enabled &&
        one.from_node === node &&
        (one.port === null || one.port === port) &&
        passes(item, one.filter),
    )
  }

  /** Starts the script a clock is wired to: outside any journey, which what it finds begins. */
  private async fire(pipeline: string, node: string, value: Record<string, unknown>) {
    const source = await this.deps.push.pipelineSource(pipeline)
    const item: PushItem = { text: "", value }
    await this.deps.push.hand(
      source.name,
      await this.linesFrom(source.id, node, null, item),
      item,
      null,
    )
  }

  // ---- moving on -------------------------------------------------------------------

  /** A look now, not at the next tick. */
  poke(): void {
    void this.tick()
  }

  /** Moves everything on as far as it goes. Never rejects; a call while one runs is looked at after it. */
  tick(): Promise<void> {
    this.more = true
    this.going ??= this.outside(async () => {
      try {
        for (let round = 0; this.more && round < 100; round++) {
          this.more = false
          if (!this.deps.held()) return
          if (await this.round()) this.more = true
        }
      } catch (error) {
        this.deps.log?.(`pipelines: ${error instanceof Error ? error.message : error}`)
      }
      // Cleared after it is set, however soon this ends: a look that finds nothing to do awaits nothing.
    }).finally(() => {
      this.going = undefined
    })
    return this.going
  }

  private async round(): Promise<boolean> {
    let moved = await this.clocks()
    await this.follow()
    moved = (await this.finish()) || moved
    moved = (await this.pass()) || moved
    moved = (await this.starts()) || moved
    await this.settle()
    return moved
  }

  private async clocks(): Promise<boolean> {
    const now = this.now()
    const due = await this.db.all<{
      pipeline: string
      node: string
      config: ScheduleConfig
      next_fire: number
    }>(
      `SELECT c.pipeline,c.node,c.config,c.next_fire FROM pipeline_clocks c JOIN jobs j ON j.id=c.pipeline
         WHERE j.enabled AND c.next_fire<=?`,
      now,
    )
    for (const { pipeline, node, config, next_fire: at } of due)
      await this.db.tx(async () => {
        const { changes } = await this.db.run(
          "UPDATE pipeline_clocks SET next_fire=?,last_fired=? WHERE pipeline=? AND node=? AND next_fire=?",
          nextOf(config, now),
          now,
          pipeline,
          node,
          at,
        )
        if (changes === 0) return
        // The time before is not done yet: this one adds nothing to it.
        const going = await this.db.get(
          `SELECT 1 FROM push_deliveries d JOIN push_routes r ON r.id=d.route
             WHERE r.pipeline=? AND r.from_node=? AND d.state IN ('waiting','running')`,
          pipeline,
          node,
        )
        if (!going) await this.fire(pipeline, node, { due: new Date(Number(at)).toISOString() })
      })
    return due.length > 0
  }

  private moving(which: string, ...params: Array<string | number>): Promise<Moving[]> {
    return this.db.all<Moving>(
      `SELECT d.id,d.route,d.entry,d.payload,d.outcome,d.attempts,d.gather_key,d.journey,d.run,d.verdict,r.pipeline,r.target,
           r.gather IS NOT NULL AS gathers
         FROM push_deliveries d JOIN push_routes r ON r.id=d.route
         WHERE r.pipeline IS NOT NULL AND ${which} ORDER BY d.id LIMIT 5000`,
      ...params,
    )
  }

  /** What waits for a part that only passes it on. */
  private async pass(): Promise<boolean> {
    const rows = await this.moving(
      `d.state='waiting' AND d.due<=? AND d.payload IS NOT NULL AND r.enabled=1 AND r.paused_at IS NULL
         AND r.mode='live' AND r.target->>'kind' IN ('pipe','webhook')`,
      this.now(),
    )
    for (const row of rows)
      try {
        await this.inTurn(async () => {
          if (!(await this.done([row]))) return
          await this.through(row)
        })
      } catch (error) {
        await this.failed([row], error)
      }
    return rows.length > 0
  }

  private async through(row: Moving): Promise<void> {
    const { target, payload } = row
    const item = again(payload)
    if (target.kind === "webhook") {
      const source = await this.deps.push.source(target.id)
      if (!source) throw new Error(`the webhook ${target.name} is gone`)
      await this.deps.push.accept(source, item)
      return
    }
    if (target.kind !== "pipe") return
    if (row.journey === null) {
      const [live] = await this.rows("j.id=?", row.pipeline)
      if (live) await this.enter(live, target.node, item, "webhook", { entry: row.entry })
      return
    }
    if (target.node === "output") {
      await this.db.run(
        "UPDATE job_runs SET output=COALESCE(output,'[]'::jsonb) || jsonb_build_array(?::jsonb) WHERE id=?",
        JSON.stringify(item.value ?? null),
        row.journey,
      )
      return
    }
    const decides = target.node.startsWith("decide:")
    await this.onward(
      row,
      target.node,
      decides ? row.outcome : null,
      decides ? { ...item, value: withDecision(item.value, row) } : item,
    )
  }

  /** Hands an item on from a part, on its journey. */
  private async onward(row: Moving, node: string, port: string | null, item: PushItem) {
    const source = await this.deps.push.pipelineSource(row.pipeline)
    await this.deps.push.hand(
      source.name,
      await this.linesFrom(source.id, node, port, item),
      item,
      row.entry,
      row.journey,
      row.payload?.why,
    )
  }

  /** Marks what went on; false when another look had it first. */
  private async done(rows: ReadonlyArray<Moving>, from = "waiting"): Promise<boolean> {
    const { changes } = await this.db.run(
      `UPDATE push_deliveries SET state='delivered',payload=NULL,lease_until=0,error=NULL,settled=? WHERE ${chosen} AND state=?`,
      this.now(),
      idsOf(rows),
      from,
    )
    return changes === rows.length
  }

  /** Not taken: tried again later, each time longer, and given up in the end. `away`: not counted. */
  private async failed(rows: ReadonlyArray<Moving>, error: unknown, away?: number): Promise<void> {
    const why = error instanceof Error ? error.message : String(error)
    const now = this.now()
    for (const row of rows) {
      const attempts = Number(row.attempts) + (away === undefined ? 1 : 0)
      const over = attempts >= tries
      await this.db.run(
        `UPDATE push_deliveries SET state=?,run=NULL,attempts=?,error=?,due=?,lease_until=0,settled=? WHERE id=? AND state IN ('waiting','running')`,
        over ? "failed" : "waiting",
        attempts,
        why.slice(0, 500),
        now + (away ?? Math.min(600_000, 2000 * 2 ** Math.min(attempts, 9))),
        over ? now : null,
        row.id,
      )
    }
  }

  /** Gives waiting items to their scripts, as many at once as each line allows. */
  private async starts(): Promise<boolean> {
    const now = this.now()
    // Of each line only the oldest: a long queue on one holds up no other.
    const rows = await this.moving(
      `r.target->>'kind' IN ('script','pipeline') AND d.id IN (SELECT id FROM (
         SELECT w.id,row_number() OVER (PARTITION BY w.route ORDER BY w.id) AS place
           FROM push_deliveries w JOIN push_routes o ON o.id=w.route
           WHERE o.pipeline IS NOT NULL AND o.enabled=1 AND o.paused_at IS NULL AND w.state='waiting' AND w.due<=? AND w.payload IS NOT NULL
         ) oldest WHERE place<=${gatheredMost})`,
      now,
    )
    const busy = new Map(
      (
        await this.db.all<{ route: string; n: number }>(
          "SELECT route,count(DISTINCT run)::int AS n FROM push_deliveries WHERE state='running' GROUP BY route",
        )
      ).map((one) => [one.route, one.n]),
    )
    const groups = new Map<string, Moving[]>()
    for (const row of rows) {
      // A line that gathers no more gives them one by one.
      const key =
        !row.gathers || row.gather_key === null ? String(row.id) : `${row.route} ${row.gather_key}`
      const group = groups.get(key)
      if (group && group.length < gatheredMost) group.push(row)
      else if (!group) groups.set(key, [row])
    }
    const begun: Array<Promise<void>> = []
    for (const group of groups.values()) {
      const first = group[0]!
      const target = first.target as Extract<PushTarget, { kind: "script" | "pipeline" }>
      const n = busy.get(first.route) ?? 0
      if (n >= target.at_once) continue
      const run = `run_${randomBytes(10).toString("hex")}`
      const { changes } = await this.db.run(
        `UPDATE push_deliveries SET state='running',run=?,lease_until=? WHERE ${chosen} AND state='waiting'`,
        run,
        now + leaseMs,
        idsOf(group),
      )
      if (changes === 0) continue
      busy.set(first.route, n + 1)
      begun.push(this.launch(run))
    }
    // Claimed, and throne stopped before its run was made or handed to DBOS.
    for (const { run } of await this.db.all<{ run: string }>(
      `SELECT DISTINCT d.run FROM push_deliveries d LEFT JOIN job_runs j ON j.id=d.run
         WHERE d.state='running' AND d.lease_until<=? AND (j.id IS NULL OR j.status='queued')`,
      now,
    ))
      begun.push(this.launch(run))
    await Promise.all(begun)
    return begun.length > 0
  }

  private async launch(run: string): Promise<void> {
    if (this.starting.has(run)) return
    this.starting.add(run)
    try {
      const rows = await this.moving("d.run=? AND d.state='running'", run)
      const first = rows[0]
      if (!first || !("at_once" in first.target)) return
      await this.db.run(
        "UPDATE push_deliveries SET lease_until=? WHERE run=? AND state='running'",
        this.now() + leaseMs,
        run,
      )
      const values = rows.map((row) => valueOf(row.payload))
      try {
        await this.deps.start(first.target.id, {
          id: run,
          trigger_kind: "pipeline",
          input: first.gathers ? values : (values[0] ?? null),
        })
      } catch (error) {
        // Turned off, busy with its one run, or throne still starting: it waits, for as long as that lasts.
        const waits = error instanceof JobError && (error.status === 409 || error.status === 503)
        await this.failed(rows, error, waits ? 10_000 : undefined)
      }
    } finally {
      this.starting.delete(run)
    }
  }

  /** A run that was run again, by its retries or by hand, has its items now. */
  private async follow(): Promise<void> {
    const rows = await this.db.all<{ journey: string | null }>(
      `UPDATE push_deliveries d SET run=again.id,state='running',settled=NULL,error=NULL
         FROM job_runs again WHERE again.forked_from=d.run AND again.trigger_kind='retry'
           AND d.state IN ('running','failed') RETURNING d.journey`,
    )
    const journeys = rows.flatMap((one) => (one.journey === null ? [] : [one.journey]))
    if (journeys.length > 0) await this.inTurn(() => reopen(this.db, journeys))
  }

  /** What scripts that ended answered goes on. */
  private async finish(): Promise<boolean> {
    const ended = await this.db.all<{
      run: string
      status: string
      error: string | null
      output: unknown
      ended_at: number
      attempt: number
      retries: number
      enabled: boolean
    }>(
      `SELECT DISTINCT ON (j.id) j.id AS run,j.status,j.error,j.output,j.ended_at,j.attempt,o.enabled,
           COALESCE((o.spec->'settings'->>'retries')::int,0) AS retries
         FROM push_deliveries d JOIN job_runs j ON j.id=d.run JOIN jobs o ON o.id=j.job_id
         WHERE d.state='running' AND j.ended_at IS NOT NULL AND j.retry_at IS NULL
           AND NOT EXISTS (SELECT 1 FROM job_runs again WHERE again.forked_from=j.id AND again.trigger_kind='retry') LIMIT 100`,
    )
    let moved = false
    for (const one of ended) {
      // Its retry is planned just after it ends: not given up before that had its time.
      const mayRetry = one.status === "failed" && one.enabled && one.attempt <= one.retries
      if (mayRetry && Number(one.ended_at) > this.now() - 5000) continue
      moved = true
      const its = () => this.moving("d.run=? AND d.state='running'", one.run)
      if (one.status !== "succeeded") {
        if (one.error?.startsWith(notStarted)) await this.failed(await its(), one.error)
        else
          await this.db.run(
            `UPDATE push_deliveries SET state='failed',error=?,settled=? WHERE run=? AND state='running'`,
            (one.error ?? one.status).slice(0, 500),
            this.now(),
            one.run,
          )
        continue
      }
      try {
        await this.inTurn(async () => {
          const rows = await its()
          if (rows.length === 0) return
          await this.done(rows, "running")
          // One kept from the models outside keeps all it was gathered with from them.
          const kept = rows.find((row) => row.payload.excluded)
          const first = kept ? { ...rows[0]!, entry: kept.entry } : rows[0]!
          const { node } = first.target as { node: string }
          const [live] = await this.rows("j.id=?", first.pipeline)
          for (const [at, value] of answersOf(one.output).entries()) {
            const item = itemOf(value)
            // What a clock's script found comes in here, each with an id of its own once.
            if (first.journey === null) {
              // What nothing takes on, as a decision's context, is only its run's answer.
              if (live?.graph.edges.some((edge) => edge.from === node))
                await this.enter(
                  live,
                  node,
                  { ...item, id: item.id ?? `${one.run} ${at}` },
                  "schedule",
                )
            } else await this.onward(first, node, null, item)
          }
        })
      } catch (error) {
        this.deps.log?.(`pipelines: what ${one.run} answered did not go on: ${error}`)
        moved = false
      }
    }
    return moved
  }

  /**
   * Ends the journeys nothing is left of. One gathered with others went on as
   * the first of them: it ends when that does, and as that does.
   */
  private async settle(): Promise<void> {
    const over = await this.db.all<{ id: string; output: unknown; error: string | null }>(
      `SELECT r.id,r.output,COALESCE(
           (SELECT d.error FROM push_deliveries d WHERE d.journey=r.id AND d.state='failed' ORDER BY d.id LIMIT 1),
           (SELECT min(o.error) ${together})) AS error
         FROM job_runs r JOIN pipelines p ON p.job_id=r.job_id
         WHERE r.status='running' AND r.ended_at IS NULL
           AND NOT EXISTS (SELECT 1 FROM push_deliveries d WHERE d.journey=r.id AND d.state IN ${open})
           AND NOT EXISTS (SELECT 1 ${together} AND o.ended_at IS NULL) LIMIT 500`,
    )
    for (const { id, output, error } of over) {
      const given = Array.isArray(output) ? output : []
      await this.deps.jobs.markRun(id, error === null ? "succeeded" : "failed", {
        ...(error === null ? {} : { error }),
        // One answer is that answer; several, all of them.
        output: given.length > 1 ? given : (given[0] ?? null),
      })
      const run = await this.deps.jobs.run(id)
      if (!run) continue
      await this.deps.ended(run).catch(() => undefined)
      if (run.parent_id !== null) await this.deps.wake(run.parent_id).catch(() => undefined)
    }
  }

  // ---- stuck -----------------------------------------------------------------------

  private readonly told = new Map<string, number>()

  /**
   * Alerts for the lines that expect something and do not get it, taken back
   * once they do; and one for a pipeline that is held, again each day.
   */
  async check(): Promise<void> {
    const { tell } = this.deps
    if (!tell || !this.deps.held()) return
    await this.wakeCallers()
    const now = this.now()
    const alerts = new Map<string, { question: string; why: string }>()
    for (const row of await this.rows("j.enabled")) {
      if (row.held_at !== null || row.held_lines.length > 0) {
        const { n } = (await this.db.get<{ n: number }>(
          `SELECT count(*)::int AS n FROM push_deliveries d JOIN push_routes r ON r.id=d.route
             WHERE r.pipeline=? AND r.paused_at IS NOT NULL AND d.state IN ('waiting','deciding')`,
          row.job_id,
        ))!
        if (n > 0)
          alerts.set(`pipeline-held:${row.job_id}`, {
            question: `The pipeline ${row.name} is held, with ${n} ${n === 1 ? "item" : "items"} waiting`,
            why: "Nothing is lost while it is held. Turn it off and on again to let all of it go on.",
          })
      }
      for (const edge of row.graph.edges)
        if (edge.expect) {
          const line = lineId(row.job_id, edge)
          const late = await this.late(row, edge, line)
          if (late) alerts.set(`pipeline-stuck:${line}`, late)
        }
    }
    for (const [key, alert] of alerts) {
      if (now - (this.told.get(key) ?? 0) < dayMs) continue
      await tell.raise({ ...alert, dedupe_key: key })
      this.told.set(key, now)
    }
    for (const prefix of ["pipeline-held:", "pipeline-stuck:"])
      for (const { id, key } of await tell.open(prefix))
        if (!alerts.has(key)) await tell.withdraw(id)
    for (const key of this.told.keys()) if (!alerts.has(key)) this.told.delete(key)
  }

  /** A run that waits for one that has ended was not woken: throne stopped in between. */
  private async wakeCallers(): Promise<void> {
    for (const { id } of await this.db.all<{ id: string }>(
      `SELECT r.id FROM job_runs r WHERE r.status='waiting'
         AND EXISTS (SELECT 1 FROM job_run_steps s WHERE s.run_id=r.id AND s.kind='child' AND s.status='waiting' AND s.started_at<?)
         AND NOT EXISTS (SELECT 1 FROM job_runs c WHERE c.parent_id=r.id AND (c.ended_at IS NULL OR c.ended_at>?))`,
      this.now() - 10_000,
      this.now() - 10_000,
    ))
      await this.deps.wake(id).catch(() => undefined)
  }

  private async late(
    row: Row,
    edge: GraphEdge,
    line: string,
  ): Promise<{ question: string; why: string } | undefined> {
    const now = this.now()
    const name = (id: string) => row.graph.nodes.find((one) => one.id === id)!.name
    const { within_seconds: within, every_seconds: every } = edge.expect!
    const passed =
      (
        await this.db.get<{ at: number | null }>(
          // Through is done with: a script that takes one and never ends lets nothing through.
          "SELECT max(created) AS at FROM push_deliveries WHERE route=? AND state NOT IN ('deciding','waiting','running')",
          line,
        )
      )?.at ?? null
    const last = passed === null ? null : Number(passed)
    if (every !== undefined && now - (last ?? Number(row.since)) > every * 1000)
      return {
        question: `Nothing has come from ${name(edge.from)} in ${row.name} for over ${lasting(every)}`,
        why: `It last did ${last === null ? "before this pipeline was saved" : new Date(last).toISOString()}. What it comes from may be running and finding nothing.`,
      }
    if (within === undefined) return undefined
    const parts = JSON.stringify([...before(row.graph, edge.to)])
    // What came in before the last to pass has had its turn; what came after and is late has not.
    const waiting = await this.db.get<{ n: number; since: number }>(
      `SELECT count(*)::int AS n, min(started_at) AS since FROM job_runs
         WHERE job_id=? AND started_at>? AND started_at<? AND step IN (SELECT jsonb_array_elements_text(?::jsonb))`,
      row.job_id,
      Math.max(last ?? 0, Number(row.since), now - dayMs),
      now - within * 1000,
      parts,
    )
    // And what is on it or on its way to it, and has been for too long.
    const stuck = await this.db.get<{ n: number; since: number }>(
      `SELECT count(DISTINCT d.journey)::int AS n, min(d.created) AS since FROM push_deliveries d JOIN push_routes r ON r.id=d.route
         WHERE r.pipeline=? AND r.enabled=1 AND r.paused_at IS NULL AND d.journey IS NOT NULL AND d.state IN ('deciding','waiting','running')
           AND d.created<? AND (r.id=? OR r.target->>'node' IN (SELECT jsonb_array_elements_text(?::jsonb)))`,
      row.job_id,
      now - within * 1000,
      line,
      parts,
    )
    const n = Math.max(waiting?.n ?? 0, stuck?.n ?? 0)
    if (n === 0) return undefined
    const since = Math.min(
      ...[waiting, stuck].flatMap((one) => (one && one.n > 0 ? [Number(one.since)] : [])),
    )
    return {
      question: `${n} ${n === 1 ? "item is" : "items are"} stuck at or before ${name(edge.to)} in ${row.name}`,
      why: `The oldest came in ${lasting(Math.round((now - since) / 1000))} ago, and ${name(edge.to)} expects each within ${lasting(within)}. Jobs › Pipelines shows where they are.`,
    }
  }

  // ---- what each part reaches ------------------------------------------------------

  async touched(
    jobId: string,
    used: ReadonlyArray<{ readonly kind: string; readonly name: string }>,
  ): Promise<void> {
    const now = this.now()
    for (const { kind, name } of used.slice(0, 200)) {
      if (!["host", "database", "program"].includes(kind) || typeof name !== "string") continue
      await this.db.run(
        `INSERT INTO job_touches(job_id,kind,name,first,last) VALUES (?,?,?,?,?)
           ON CONFLICT (job_id,kind,name) DO UPDATE SET last=excluded.last`,
        jobId,
        kind,
        name.slice(0, 200),
        now,
        now,
      )
    }
  }

  async prune(): Promise<void> {
    await this.db.run("DELETE FROM job_touches WHERE last<?", this.now() - 30 * dayMs)
    // A line no revision has any more goes once nothing is left of what was on it.
    await this.db.run(
      `DELETE FROM push_routes r WHERE r.pipeline IS NOT NULL AND r.enabled=0
         AND NOT EXISTS (SELECT 1 FROM push_deliveries d WHERE d.route=r.id)`,
    )
  }
}

export const lasting = (seconds: number): string => {
  const [n, unit] =
    seconds < 120
      ? [seconds, "second"]
      : seconds < 7200
        ? [Math.round(seconds / 60), "minute"]
        : seconds < 2 * 86_400
          ? [Math.round(seconds / 3600), "hour"]
          : [Math.round(seconds / 86_400), "day"]
  return `${n} ${unit}${n === 1 ? "" : "s"}`
}
