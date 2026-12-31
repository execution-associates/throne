// How a run is carried on: what the library (index.ts) is made on. Private: a
// job imports `throne`, never this file.
//
// A run is durable: throne keeps what each step answered, and a run that
// sleeps, waits or was cut off (throne restarted) is started again and
// replays its script, each finished step answering what it answered before
// without running again. So keep what touches the world inside steps: code
// outside them runs on every replay, and must take the same path each time.
// Steps may run side by side and share names: a replay hands the script its
// answers in the order they first came, and knows each call by the branch it
// is made in, so each finds its own.
// A step's own retries try that step again; a job's settings.retries runs a
// whole failed run again, as a new run.
//
// It stands on what starts it (`__Host`): a process of a machine (runtime.ts),
// or an isolate in the cloud, which several parts may share, so what is a
// part's is kept with the part. Copied into each job's folder by throne
// (build.ts); it needs nothing but Node's own modules.
import { AsyncLocalStorage } from "node:async_hooks"
import { createHash } from "node:crypto"

type Duration = number | `${number}${"ms" | "s" | "m" | "h" | "d"}`

/**
 * Optional named export in main.ts: `export const workflow = [...] satisfies Workflow`.
 * Diagram only. Order is top to bottom. Omit next to continue, use {} to stop,
 * or map short branch labels to stage IDs (including earlier IDs for loops).
 * Only step links to an existing replay key; it never creates a checkpoint.
 */
export type Workflow = ReadonlyArray<{
  readonly id: string
  readonly description: string
  readonly step?: string
  readonly next?: string | Readonly<Record<string, string>>
}>

interface NodeOptions {
  /** A short literal phrase shown in Shape. Never changes the step's replay key. */
  readonly description?: string
}

export interface StepOptions extends NodeOptions {
  /** Tries after the first when fn throws, 0 to 10. */
  readonly retries?: number
  /** Seconds before the first retry, doubled each time after; 5 by default. */
  readonly backoff_seconds?: number
  /** A try that takes longer fails. */
  readonly timeout_seconds?: number
}

export interface RunResult<T = unknown> {
  readonly run: string
  readonly status: "succeeded" | "failed" | "cancelled"
  readonly output?: T
  readonly error?: string
}

/** What `agent` takes: each means what create_agent's parameter of that name does. */
export interface AgentOptions {
  readonly repo: string
  readonly prompt: string
  readonly title?: string
  /** Claude Code's --model: an alias (fable, opus, sonnet, haiku), a model id, or <provider>/<model>. */
  readonly model?: string
  /** Claude Code's --effort: low, medium, high, xhigh or max. */
  readonly effort?: string
  /** The agent archives itself once its task is done and nothing waits on the person. */
  readonly archiveWhenFinished?: boolean
}
export interface Agent {
  readonly address: string
  /** Waits until herdr-core says the agent is no longer working (or it is gone). */
  readonly done: (options?: { readonly timeout?: Duration }) => Promise<void>
}

/** Aborted when nobody waits for the answer any more (a race it lost): the script goes on without it. */
interface Waited {
  readonly signal?: AbortSignal
}
export interface Context<I = unknown> {
  /** Where its programs run, when that is not beside the script: for `Command` alone (index.ts). */
  readonly __programs?: __Programs
  readonly input: I
  /** This run: its id, its number among its job's runs, and its job's name. */
  readonly self: { readonly id: string; readonly n: number; readonly job: string }
  /** The secrets this job's settings name, and no others. */
  readonly secrets: Readonly<Record<string, string>>
  /** Runs fn once for the run; a replay answers what it answered. Its answer must be JSON. */
  step<T>(name: string, fn: () => T | Promise<T>): Promise<T>
  step<T>(name: string, options: StepOptions, fn: () => T | Promise<T>): Promise<T>
  /** Waits, the script stopped meanwhile: "30s", "2h", "1d" or milliseconds. */
  sleep(duration: Duration, options?: NodeOptions & Waited): Promise<void>
  /** Waits for send_run_event with this topic; undefined when timeout comes first. */
  waitFor<T = unknown>(
    topic: string,
    options: NodeOptions & Waited & { readonly timeout: Duration },
  ): Promise<T | undefined>
  /** A message in a bot's chat, sent once. */
  bot(name: string, text: string, options?: NodeOptions): Promise<void>
  /**
   * Asks a decision model (Settings › Models) typed questions: noul (yes or
   * no, 0 to 1), choice, score. Every question is answered or it throws.
   */
  decide(ask: DecideInput, options?: NodeOptions): Promise<Decided>
  /**
   * The webhooks this job's settings bind, by the names given there:
   * `hooks.ORDERS.push("2 tickets")`. No key and no address: throne knows the
   * job. The webhook says where it goes: a bot, an agent, Duet, a
   * Claude project, or the log.
   */
  readonly hooks: Readonly<Record<string, Hook>>
  /** @deprecated By a webhook's name, which breaks when it is renamed: bind it, and use `hooks`. */
  push(source: string, item: PushItem, options?: NodeOptions): Promise<void>
  /**
   * Fires the bot this job's spec names (its `bot`): its prompt to the bot, or
   * its watch's command in the bot's folder where the bot runs, waiting for
   * that to end; a watch that failed fails this, and so does a bot whose
   * channel is away (a one-off waits for it, within an hour of its time).
   * A bot job's script is this one call.
   */
  botJob(): Promise<BotJobFired>
  /** Starts a throne agent with a prompt, in a repo (list_repos) or "scratch". */
  agent(options: NodeOptions & AgentOptions): Promise<Agent>
  /**
   * Runs a script or a pipeline and waits for its answer: what the script
   * returns, or what reaches the pipeline's `output`. Throws when it fails.
   */
  call<T = unknown>(job: string, input?: unknown, options?: NodeOptions): Promise<T>
  /** Starts a script or a pipeline without waiting for it: once, whatever restarts. */
  start(job: string, input?: unknown, options?: NodeOptions): Promise<{ readonly run: string }>
  /**
   * A service's alone: hands an item to every pipeline that has this service
   * in it. It is kept once this returns, so move your place in the source
   * after it. An item with an `id` handed over before is not taken again. It
   * throws when no pipeline takes it.
   */
  emit(item: unknown): Promise<void>
  /** Runs another job and waits for it to end, however it ends (`call` throws when it fails). */
  run<T = unknown>(
    job: string,
    input?: unknown,
    options?: NodeOptions & Waited,
  ): Promise<RunResult<T>>
  /**
   * Runs fn once per item, `concurrency` at a time (4), and waits for all:
   * however many there turn out to be, so read them in a step first. fn takes
   * steps, sleeps and the rest as the script does. Answers come in the items'
   * order; the first to throw fails it, and no more are started. More than
   * `max` items, when given, fails it before any starts.
   */
  map<A, T>(
    items: ReadonlyArray<A>,
    fn: (item: A, index: number) => T | Promise<T>,
    options?: { readonly concurrency?: number; readonly max?: number },
  ): Promise<Array<Awaited<T>>>
  /** Runs another job once per item, `concurrency` at a time (4, up to 32), and waits for all. */
  map<T = unknown>(
    job: string,
    items: ReadonlyArray<unknown>,
    options?: NodeOptions & { readonly concurrency?: number },
  ): Promise<ReadonlyArray<RunResult<T>>>
  /** A line in the run's log; console.log does the same. */
  log(...values: ReadonlyArray<unknown>): void
}

export type Question =
  | {
      readonly type: "noul"
      readonly instructions: string
      readonly criteria?: { readonly true?: string; readonly false?: string }
    }
  | {
      readonly type: "choice"
      readonly instructions: string
      readonly criteria: Readonly<Record<string, string>>
    }
  | {
      readonly type: "score"
      readonly instructions: string
      readonly criteria: ReadonlyArray<string>
    }
export interface DecideInput {
  readonly state: unknown
  readonly questions: Readonly<Record<string, Question>>
  /** By name; the default one otherwise. */
  readonly model?: string
}
export interface Decided {
  readonly model: string
  readonly answers: Readonly<
    Record<
      string,
      {
        readonly noul?: number
        readonly choice?: string
        readonly score?: number
        readonly confidence?: number
        readonly probabilities?: Readonly<Record<string, number>>
      }
    >
  >
  readonly input_tokens: number | null
  readonly ms: number
}

export interface Hook {
  /** Sent once, whatever restarts; an item with an `id` pushed before is not taken again. */
  push(item: string | PushItem, options?: NodeOptions): Promise<void>
}

/** Something pushed: `text` is what is read, the rest is what a webhook's conditions look at. */
export interface PushItem {
  /** Its own id where it came from, so it is taken once whoever sends it again. */
  readonly id?: string
  readonly at?: string | number
  readonly from?: string
  readonly title?: string
  readonly text: string
  /** What the target reads in place of the text, which the log keeps whole. In a digest, its title. */
  readonly note?: string
  readonly data?: unknown
  /** What this job knows of it, for a route's conditions: `{ vip: true }`. */
  readonly facts?: Readonly<Record<string, unknown>>
}

/** What firing a bot's job came to. */
export interface BotJobFired {
  /** prompt: queued for the bot (status queued); watch: its command ran (status, exit, ms). */
  readonly fired: "prompt" | "watch"
  /** A watch's: silent, output, failed, timed_out, dropped_offline. */
  readonly status?: string
  readonly exit?: number
  readonly ms?: number
  /** A watch's failures in a row, this run's included. */
  readonly streak?: number
}

export interface JobDefinition<I = unknown, O = unknown> {
  readonly run: (context: Context<I>) => Promise<O> | O
}

/**
 * What a service's main.ts may export as its default: `fetch`, served on its
 * port (a Hono app is one), `run`, or both. In a service `run` keeps going, and
 * nothing is replayed: step only runs its fn, sleep only waits, and waitFor,
 * run, botJob and a map over a job are not there. It hands what it finds to
 * its pipelines with emit.
 */
export interface ServiceDefinition {
  readonly fetch?: (request: Request) => Response | Promise<Response>
  readonly run?: (context: Context) => unknown
}

// ---- pipelines ---------------------------------------------------------------------

/** What a condition looks at: `text`, `title`, `from`, `facts.<path>`, or a path in the item. */
export interface Condition {
  readonly field: string
  readonly op: "is" | "is_not" | "contains" | "matches" | "exists"
  readonly value?: string | ReadonlyArray<string>
}
export type Outcome = "deliver" | "digest" | "log"
/** What decides each item: its rules in order, the first that holds; the model is asked only when one needs it. */
export interface Rules {
  readonly rules: ReadonlyArray<{
    readonly name?: string
    readonly item?: ReadonlyArray<Condition>
    readonly answers?: ReadonlyArray<{
      readonly question: string
      readonly at_least?: number
      readonly at_most?: number
      readonly is?: ReadonlyArray<string>
      readonly confidence_at_most?: number
    }>
    readonly outcome: Outcome
  }>
  readonly otherwise: Outcome
  /** What becomes of an item that the model could not judge; `hold`: it waits, and is asked about again. */
  readonly unjudged?: Outcome | "hold"
  readonly questions?: Readonly<Record<string, Question>>
  /** A decision model by name; the default one otherwise. */
  readonly model?: string
  /** What the model should know beside the item: text, or a script whose last answer is that text. */
  readonly context?: string | { readonly script: string }
}

/** A part of a pipeline, as its graph has it. */
export type GraphNode =
  | {
      readonly id: string
      readonly kind: "service" | "script" | "pipeline"
      readonly name: string
      readonly at_once?: number
      /** What it is called on the map; its own name otherwise. */
      readonly title?: string
    }
  | {
      readonly id: string
      readonly kind: "schedule"
      readonly name: string
      readonly config:
        | { readonly every_seconds: number }
        | { readonly cron: string; readonly time_zone: string }
    }
  | {
      readonly id: string
      readonly kind: "event"
      readonly name: string
      readonly match: Readonly<Record<string, string>>
    }
  | { readonly id: string; readonly kind: "decide"; readonly name: string; readonly rules: Rules }
  | {
      readonly id: string
      readonly kind:
        | "started"
        | "webhook"
        | "merge"
        | "duet"
        | "bot"
        | "project"
        | "input"
        | "output"
      readonly name: string
    }
/** A line between two parts. */
export interface GraphEdge {
  readonly from: string
  readonly to: string
  /** Only what a decision came to. */
  readonly on?: Outcome
  readonly where?: ReadonlyArray<Condition>
  readonly gather?: {
    readonly by: string
    readonly quiet_seconds: number
    readonly most_seconds: number
  }
  readonly digest?: { readonly times: ReadonlyArray<string>; readonly zone: string }
  readonly instructions?: string
  readonly expect?: { readonly within_seconds?: number; readonly every_seconds?: number }
}
/** What a pipeline is: what throne moves items along, and what it draws. */
/** What a part takes and gives, as JSON Schema: what throne holds a pipeline and its parts to. */
export interface Contract {
  readonly input?: unknown
  readonly output?: unknown
  readonly emits?: unknown
}
export interface Graph {
  /** By the job's name, as this pipeline has them. */
  readonly contracts?: Readonly<Record<string, Contract>>
  /** What the pipeline itself takes and gives, when it can be called. */
  readonly own?: Contract
  readonly nodes: ReadonlyArray<GraphNode>
  readonly edges: ReadonlyArray<GraphEdge>
}

type Shaping = Omit<GraphEdge, "from" | "to">

/** Items on their way: from the parts that gave them, to where `to` says. */
export interface Stream {
  /** Hands each item to a part, and goes on with what that part answers. */
  to(part: Stream): Stream
  /** Only the items that meet every condition. */
  where(...conditions: ReadonlyArray<Condition>): Stream
  /**
   * Items whose `by` field is the same wait for each other and go to the next
   * script together, as an array: once none has come for `quiet`, or `most`
   * after the first.
   */
  gather(options: {
    readonly by: string
    readonly quiet: Duration
    readonly most: Duration
  }): Stream
  /** Decides what becomes of each item; `on` takes those of one outcome. */
  decide(rules: Rules, options?: { readonly name?: string }): Stream
  /** Of a decision's items, those that came to this. */
  on(outcome: Outcome): Stream
  /** Kept for these times of day (HH:MM), then sent together. */
  digest(times: ReadonlyArray<string>, options?: { readonly zone?: string }): Stream
  /** What Duet, a bot or a project should do with what arrives, in your own words. */
  instructions(text: string): Stream
  /**
   * An alert in the Inbox when this line is stuck: something came in and has
   * not passed it `within` that time, or nothing has passed it for `every`.
   */
  expect(options: { readonly within?: Duration; readonly every?: Duration }): Stream
}
interface Origin extends Stream {
  readonly node: GraphNode
}

export interface PipelineParts {
  /** A service: what it emits. `title` is what the map calls it, "iMessage" say. */
  service(name: string, options?: { readonly title?: string }): Stream
  /** A script: it runs for each item, `at_once` at a time (4), and what it returns goes on; an array, one by one; nothing, nothing. */
  script(name: string, options?: { readonly at_once?: number; readonly title?: string }): Stream
  /** Another pipeline: each item is its input, and what reaches its output goes on. */
  pipeline(name: string): Stream
  /** Several as one, under a name of its own if the first is one: merge("messages", a, b). */
  merge(...streams: ReadonlyArray<Stream | string>): Stream
  /** Runs a script over and over, and goes on with what it returns: each item with an `id` once. */
  every(interval: Duration, script: Stream): Stream
  /** The same at a cron expression's times. */
  cron(expression: string, zone: string, script: Stream): Stream
  /** The same when something happens in throne; the script is given the event. */
  event(
    name: "agent_idle" | "run_ended" | "ask_changed",
    match: Readonly<Record<string, string>>,
    script: Stream,
  ): Stream
  /**
   * A script that something of its own starts: its webhook, its schedule, a
   * person, or for a bot's job the bot. What it returns comes in, as an
   * every's does; a run another job made of it answers that job alone.
   */
  started(script: Stream): Stream
  /** A webhook, by its name: what comes to it, or somewhere to send. */
  webhook(name: string): Stream
  /** A Duet channel, a bot, or a Claude project (by its name or id): somewhere to send. */
  duet(channel: string): Stream
  bot(name: string): Stream
  project(name: string): Stream
  /** What the pipeline is called with, and what it answers. */
  readonly input: Stream
  readonly output: Stream
}
export interface PipelineDefinition {
  readonly graph: () => Graph
}

const seconds = (duration: Duration, least: number, what: string): number => {
  const n = ms(duration) / 1000
  if (!(n >= least)) throw new Error(`${what} is at least ${least} seconds`)
  return Math.round(n)
}

/**
 * A pipeline: what main.ts exports as its default. The function says how the
 * parts are wired and nothing else: throne runs it once as it is saved, moves
 * items along the graph that comes of it, and draws that same graph.
 */
export function pipeline(wire: (parts: PipelineParts) => void): PipelineDefinition {
  return { graph: () => graphOf(wire) }
}

function graphOf(wire: (parts: PipelineParts) => void): Graph {
  const nodes = new Map<string, GraphNode>()
  const edges: GraphEdge[] = []
  const counted = new Map<string, number>()
  const nth = (word: string) => {
    const n = (counted.get(word) ?? 0) + 1
    counted.set(word, n)
    return n === 1 ? word : `${word} ${n}`
  }
  const nodeOf = (part: Stream): GraphNode => {
    const node = (part as Partial<Origin>).node
    if (!node) throw new Error("to() takes a part, such as script(name) or duet(channel)")
    return node
  }
  const connect = (from: GraphNode, to: GraphNode, shaping: Shaping) => {
    for (const one of [from, to]) {
      const had = nodes.get(one.id)
      if (had && JSON.stringify(had) !== JSON.stringify(one))
        throw new Error(`${one.name} is given two ways: keep it in a const and use that`)
      nodes.set(one.id, one)
    }
    edges.push({ from: from.id, to: to.id, ...shaping })
  }
  const stream = (from: GraphNode, shaping: Shaping = {}, part = false): Stream => {
    const shaped = (more: Shaping) => stream(from, { ...shaping, ...more })
    const made: Stream = {
      to: (next) => {
        const node = nodeOf(next)
        connect(from, node, shaping)
        return stream(node, {}, true)
      },
      where: (...conditions) => shaped({ where: [...(shaping.where ?? []), ...conditions] }),
      gather: ({ by, quiet, most }) =>
        shaped({
          gather: {
            by,
            quiet_seconds: seconds(quiet, 1, "gather's quiet"),
            most_seconds: seconds(most, 1, "gather's most"),
          },
        }),
      decide: (rules, options) => {
        const name = options?.name ?? nth("decide")
        const node: GraphNode = { id: `decide:${name}`, kind: "decide", name, rules }
        connect(from, node, shaping)
        return stream(node)
      },
      on: (outcome) => {
        if (from.kind !== "decide") throw new Error("on() comes after decide()")
        return shaped({ on: outcome })
      },
      digest: (times, options) =>
        shaped({ digest: { times, zone: options?.zone ?? "America/Los_Angeles" } }),
      instructions: (text) => shaped({ instructions: text }),
      expect: ({ within, every }) =>
        shaped({
          expect: {
            ...(within === undefined
              ? {}
              : { within_seconds: seconds(within, 10, "expect's within") }),
            ...(every === undefined ? {} : { every_seconds: seconds(every, 60, "expect's every") }),
          },
        }),
    }
    return part ? Object.assign(made, { node: from }) : made
  }
  const plain = (kind: "webhook" | "duet" | "bot" | "project" | "input" | "output", name: string) =>
    stream({ id: kind === name ? kind : `${kind}:${name}`, kind, name }, {}, true)
  const fires = (node: (script: string) => GraphNode, script: Stream): Stream => {
    const target = nodeOf(script)
    if (target.kind !== "script") throw new Error("a schedule or an event starts a script")
    connect(node(target.name), target, {})
    return stream(target, {}, true)
  }
  wire({
    service: (name, options) =>
      stream(
        {
          id: `service:${name}`,
          kind: "service",
          name,
          ...(options?.title === undefined ? {} : { title: options.title }),
        },
        {},
        true,
      ),
    script: (name, options) =>
      stream(
        {
          id: `script:${name}`,
          kind: "script",
          name,
          ...(options?.at_once === undefined ? {} : { at_once: options.at_once }),
          ...(options?.title === undefined ? {} : { title: options.title }),
        },
        {},
        true,
      ),
    pipeline: (name) => stream({ id: `pipeline:${name}`, kind: "pipeline", name }, {}, true),
    merge: (...given) => {
      const name = typeof given[0] === "string" ? given[0] : nth("merge")
      const streams = given.filter((one) => typeof one !== "string")
      const node = stream({ id: `merge:${name}`, kind: "merge", name }, {}, true)
      for (const one of streams) one.to(node)
      return node
    },
    every: (interval, script) =>
      fires(
        (name) => ({
          id: `schedule:${name}`,
          kind: "schedule",
          name: typeof interval === "number" ? `every ${interval}ms` : `every ${interval}`,
          config: { every_seconds: seconds(interval, 10, "every") },
        }),
        script,
      ),
    cron: (expression, zone, script) =>
      fires(
        (name) => ({
          id: `schedule:${name}`,
          kind: "schedule",
          name: expression,
          config: { cron: expression, time_zone: zone },
        }),
        script,
      ),
    event: (event, match, script) =>
      fires(
        (name) => ({ id: `event:${event}:${name}`, kind: "event", name: event, match }),
        script,
      ),
    started: (script) =>
      fires((name) => ({ id: `started:${name}`, kind: "started", name }), script),
    webhook: (name) => plain("webhook", name),
    duet: (channel) => plain("duet", channel),
    bot: (name) => plain("bot", name),
    project: (name) => plain("project", name),
    input: plain("input", "input"),
    output: plain("output", "output"),
  })
  return { nodes: [...nodes.values()], edges }
}

/** What a main.ts says of itself: a pipeline's graph, or the contract of a script or a service. */
export function __read(
  definition: { graph?: unknown; contract?: unknown } | undefined,
  kind: "script" | "service" | "pipeline",
): unknown {
  if (kind !== "pipeline") {
    if (typeof definition?.contract !== "function")
      throw new Error(
        `a ${kind}'s main.ts has \`export default ${kind === "script" ? "Script" : "Service"}...\``,
      )
    return definition.contract()
  }
  if (typeof definition?.graph !== "function")
    throw new Error("a pipeline's main.ts has `export default Pipeline.make(...)`")
  const graph = JSON.stringify(definition.graph())
  if (JSON.stringify(definition.graph()) !== graph)
    throw new Error("the pipeline is wired another way each time it is read")
  return JSON.parse(graph)
}

// ---- the runtime: throne starts each part of a run --------------------------------

/** The exit of a script that waits: throne starts it again when it is time. */
const suspendedExit = 75

const ms = (duration: Duration): number => {
  if (typeof duration === "number") return duration
  const found = /^(\d+(?:\.\d+)?)(ms|s|m|h|d)$/.exec(duration)
  if (!found) throw new Error(`throne: ${duration} is no duration ("30s", "2h", "1d")`)
  const unit = { ms: 1, s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 }[found[2] as "ms"]
  return Number(found[1]) * unit
}

class Suspended extends Error {}

/** What the script was seen to use: a host, a database's file, a program. Never an address's path, nor arguments. */
export interface __Touch {
  readonly kind: "host" | "database" | "program"
  readonly name: string
}
/** A program to be run where the script is not. */
export interface __Asked {
  /** The same for the same call of the run, however often the script is begun again. */
  readonly id: string
  readonly argv: ReadonlyArray<string>
  readonly cwd?: string
  readonly env?: Readonly<Record<string, string | undefined>>
  readonly stdin?: string
  readonly files?: ReadonlyArray<string>
  readonly keep?: ReadonlyArray<string>
  /** Told what it says as it comes, where that is asked for. */
  readonly said?: (text: string) => void
}
export interface __Ended {
  readonly out: string
  readonly err: string
  readonly code: number
  /** Why it is said to have failed, where that isn't in what it said. */
  readonly why?: string
}
/** Runs a program elsewhere; `signal` ends it. Fails only where throne couldn't. */
export type __Programs = (asked: __Asked, signal: AbortSignal) => Promise<__Ended>

/** What a part of a run stands on. */
export interface __Host {
  /** Where its programs run, when that is not beside the script. */
  readonly programs?: __Programs
  /** What throne gave it, by its names: THRONE_RUN_ID and the rest, and its secrets. */
  readonly env: Readonly<Record<string, string | undefined>>
  /** Asks throne: one call of the SDK's, with this part's token. */
  readonly ask: (
    op: string,
    body: string,
  ) => Promise<{ readonly status: number; readonly text: string }>
  /** Ends the part: 0 done, 1 failed, 75 stopped to wait. A process ends there and then. */
  readonly exit: (code: number) => void
  /** What the script was seen to use, where that can be seen. */
  readonly uses?: {
    readonly all: () => ReadonlyArray<__Touch>
    readonly forget: () => void
    /** Told each time there is something new. */
    readonly onNew: (told: () => void) => void
  }
}

/** The longest a timer can wait, some 25 days: one asked for longer goes off at once. */
const longest = 2 ** 31 - 1
const pause = (wait: number) =>
  new Promise<void>((done) => {
    const end = Date.now() + wait
    const on = () => {
      const left = end - Date.now()
      if (left > longest) setTimeout(on, longest)
      else setTimeout(done, left)
    }
    on()
  })

/** Where the script is: after which call, or in which item of a map or step's fn. */
interface Place {
  readonly id: string
  /** The nearest place up to here that throne knows of from before. */
  readonly near: string
  /** Inside a step's fn. A replay skips what is made there with its step, so it has no turn. */
  readonly nested: boolean
  /** Only failed tries advance the program identity. An interrupted try resumes in place. */
  readonly programAttempt?: number
  programs?: number
  /** How many calls of each name were made from here. */
  readonly made: Map<string, number>
  /** The places the script has been to in this part. */
  readonly been: Set<string>
}
/**
 * Where a place cannot be moved on by itself (`enterWith`, which workerd has not), one that `run`
 * began is moved on for all that is in it. The library begins one for each of its calls, so no
 * two branches share one.
 */
class Places {
  private readonly cells = new AsyncLocalStorage<{ now: Place }>()
  run<A>(now: Place, work: () => A): A {
    return this.cells.run({ now }, work)
  }
  getStore(): Place | undefined {
    return this.cells.getStore()?.now
  }
  enterWith(next: Place): void {
    const cell = this.cells.getStore()
    if (cell) cell.now = next
  }
}
const movesOn = (() => {
  const tried = new AsyncLocalStorage<number>()
  try {
    // Inside a run(), so that nothing is left behind in whatever loads this.
    return tried.run(0, () => (tried.enterWith(1), tried.getStore() === 1))
  } catch {
    return false
  }
})()
const place: Pick<AsyncLocalStorage<Place>, "getStore" | "enterWith"> & {
  run<A>(now: Place, work: () => A): A
} = movesOn ? new AsyncLocalStorage<Place>() : new Places()
const newStart = (): Place => ({
  id: "",
  near: "",
  nested: false,
  made: new Map(),
  been: new Set([""]),
})
/** Where the part begun last began: what is outside any place is there. */
let start = newStart()
/** For throne's library alone (index.ts): where a fiber is, which the async context does not follow. */
export const __place = {
  store: place,
  get start(): Place {
    return place.getStore() ?? start
  },
  /** What a program that is run from there is known by: it is no call of throne's, and moves nothing on. */
  program(from: Place, argv: ReadonlyArray<string>): string {
    const nth = (from.programs ?? 0) + 1
    from.programs = nth
    return from.programAttempt && from.programAttempt > 1
      ? idOf(from.id, "program", nth, from.programAttempt, ...argv)
      : idOf(from.id, "program", nth, ...argv)
  },
}
export type __Place = Place
const idOf = (...parts: ReadonlyArray<string | number>) =>
  createHash("sha256").update(JSON.stringify(parts)).digest("base64url").slice(0, 16)

/** A place of its own inside another: the calls made in it are after no other's. */
const placeIn = (
  { been, programAttempt = 1 }: Pick<Place, "been" | "programAttempt">,
  nested: boolean,
  ...parts: ReadonlyArray<string | number>
): Place => {
  const id = idOf(...parts)
  been.add(id)
  return { id, near: id, nested, made: new Map(), been, programAttempt }
}
/** The key of the nth call of a name: at most the 200 characters throne keeps. */
const keyFor = (name: string, n: number | "") =>
  n === 1 ? name.slice(0, 200) : `${name.slice(0, 190)}#${n}`

/** A call throne has from before. */
interface Kept {
  readonly id: string
  readonly key: string
  /** The place it was made from. */
  readonly from: string
}
interface History {
  /** The keys of what the script was told, in that order. */
  readonly order: string[]
  /** This run's, and those of the run it picks up (`here` false), which a call is only when it is made in the same place. */
  readonly calls: ReadonlyArray<Kept & { readonly here: boolean }>
}
interface Call extends Kept {
  readonly nested: boolean
}

/** `work` for each item, `width` at a time, the next started as one ends; its answers in the items' order. */
async function pool<A>(
  items: ReadonlyArray<A>,
  width: number,
  work: (item: A, index: number) => unknown,
): Promise<unknown[]> {
  const answers = Array.from<unknown>({ length: items.length })
  let at = 0
  let failed = false
  const from = place.getStore() ?? start
  const nth = (from.made.get("map") ?? 0) + 1
  from.made.set("map", nth)
  // What comes after the map is made from here, whichever item was last.
  const here = placeIn(from, from.nested, from.id, "map", nth, "of")
  place.enterWith(here)
  const worker = async () => {
    while (at < items.length && !failed) {
      const index = at++
      try {
        // Each item is a place of its own, whichever worker takes it, and when.
        const own = placeIn(from, from.nested, here.id, index)
        answers[index] = await place.run(own, async () => work(items[index] as A, index))
      } catch (error) {
        failed = true
        throw error
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(width, items.length) }, worker))
  return answers
}

/** Runs one part of a run, or a service until it ends, on `host`. */
export async function __begin(
  definition: JobDefinition,
  service: boolean,
  host: __Host,
): Promise<void> {
  const { env } = host
  const runId = env.THRONE_RUN_ID ?? ""
  const origin = newStart()
  start = origin
  const { been } = origin
  let inFlight = 0
  let suspended = 0
  let served = 0
  // Every branch has finished or stopped to wait: the script stops here. Looked
  // at once the script has gone on from what it was just told: it may call again.
  // A little later, as a fiber may be resumed by a timer of its own.
  const settle = () =>
    setTimeout(() => {
      if (suspended > 0 && inFlight === 0 && !over) host.exit(suspendedExit)
    }, 20)
  /** The script has answered: what it left waiting is nobody's. */
  let over = false
  /** Throne's own refusal: said as throne said it, and not tried again. */
  class Refused extends Error {
    constructor(
      message: string,
      readonly status: number,
    ) {
      super(message)
    }
  }
  const call = async <T>(op: string, body: Record<string, unknown>): Promise<T> => {
    for (let tries = 0; ; tries++) {
      try {
        const { status, text } = await host.ask(op, JSON.stringify({ run: runId, ...body }))
        if (status >= 200 && status < 300) return JSON.parse(text) as T
        let said = text
        try {
          said = (JSON.parse(text) as { error?: string }).error ?? text
        } catch {}
        // Only throne being away (a restart) is worth another try.
        if (status < 502 || status > 504) throw new Refused(said, status)
        throw new Error(said)
      } catch (error) {
        if (error instanceof Refused || tries >= 4) throw error
        await pause(250 * 2 ** tries)
      }
    }
  }
  // The script is told one answer at a time, and goes on from it before the
  // next: throne numbers the answers as they are told, and a replay tells them
  // in that order again (`order`, what is left of it), anything new after them.
  // So the script goes on as it went, races and all.
  const history = await call<History>("history", {}).catch((error): History => {
    // A throne from before this (rolled back to) keeps none.
    if (error instanceof Refused && error.status === 404) return { order: [], calls: [] }
    throw error
  })
  const { order } = history
  const known = new Map(history.calls.map((one) => [one.id, one]))
  const taken = new Set(history.calls.map((one) => one.key))
  /** The calls answered before throne kept where each was made. */
  const unplaced = new Set(order.filter((key) => !taken.has(key)))
  const used = new Map<string, number>()
  const turns: Array<{ key: string; take: () => Promise<void> }> = []
  let taking = false
  let stalled: ReturnType<typeof setTimeout> | undefined
  const next = () => {
    if (taking) return
    clearTimeout(stalled)
    const at = order.length === 0 ? 0 : turns.findIndex((turn) => turn.key === order[0])
    const turn = turns[at]
    if (!turn) {
      if (turns.length > 0) stalled = setTimeout(skip, 5000)
      return
    }
    turns.splice(at, 1)
    order.shift()
    taking = true
    void turn.take().then(() =>
      setImmediate(() => {
        taking = false
        next()
      }),
    )
  }
  /** The script took another path than before, and never asks for what is next: go on without it. */
  const skip = () => {
    const asked = order.findIndex((key) => turns.some((turn) => turn.key === key))
    const left = order.splice(0, asked === -1 ? order.length : asked)
    console.error(
      `throne: this replay did not ask in time for ${left.join(", ")}: code outside steps must take the same path each time`,
    )
    next()
  }
  /** `work`'s answer, told to the script when it is its turn. */
  const inTurn = <T>(key: string, work: () => Promise<T>): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      turns.push({ key, take: () => work().then(resolve, reject) })
      next()
    })
  /** A call that may say to wait: the branch then stops, and the script ends once all have. */
  const waiting = async <T>(
    op: string,
    made: Call,
    body: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<T> => {
    if (service) throw new Error(`throne: a service has no ${op === "child" ? "run" : "waitFor"}`)
    // The script stops while it waits, and a step is not done until its work is: it would never end.
    if (made.nested)
      throw new Error(
        `throne: ${op === "sleep" ? "sleep" : op === "child" ? "a call of another job" : "waitFor"} is inside a step: put it between steps`,
      )
    inFlight++
    try {
      const ask = () => call<{ suspend?: boolean } & T>(op, { ...made, ...body })
      const answer = await inTurn(made.key, ask)
      if (answer.suspend) {
        if (signal?.aborted) return new Promise<T>(() => {})
        suspended++
        signal?.addEventListener("abort", () => suspended--, { once: true })
        return new Promise<T>(() => {})
      }
      return answer
    } finally {
      inFlight--
      settle()
    }
  }
  /**
   * A call of the script's. Its key is its name, numbered when the name comes
   * again. Its id is where it was made: after which call, in which branch. A
   * branch keeps its place across its awaits, so a replay's call has the id it
   * had, whatever runs beside it and however long that takes, and throne says
   * which key that id has.
   */
  const claim = (name: string): Call => {
    // A service is never replayed, and runs on: nothing is kept of its calls.
    if (service) return { key: `${name}#${++served}`, id: "", from: "", nested: false }
    const from = place.getStore() ?? origin
    const nth = (from.made.get(name) ?? 0) + 1
    from.made.set(name, nth)
    const here = idOf(from.id, name, nth)
    const own = been.has(here) ? idOf(here, "again") : here
    // A call from before throne kept ids is known by its order alone.
    const byOrder = unplaced.has(keyFor(name, (used.get(name) ?? 0) + 1))
    const kept = known.get(own) ?? (byOrder ? undefined : strayed(name, from))
    const id = kept?.id ?? own
    let key = kept?.key
    let old = false
    // New, or from before throne kept ids: then the calls' order tells them apart.
    for (let n = (used.get(name) ?? 0) + 1; key === undefined; n++) {
      const free = keyFor(name, n)
      used.set(name, n)
      if (taken.has(free)) continue
      key = free
      old = unplaced.has(free)
    }
    taken.add(key)
    been.add(id)
    // What the script does next, it does after this call.
    place.enterWith({
      id,
      near: kept || old ? id : from.near,
      nested: from.nested,
      programAttempt: from.programAttempt ?? 1,
      made: new Map(),
      been,
    })
    return { key, id, from: from.id, nested: from.nested }
  }
  /**
   * The call this one was, when the script came to it another way (it left out
   * a call, or made one more): one of its name that came later on this same
   * branch, nothing in between made this time. Never another branch's.
   */
  const strayed = (name: string, from: Place): Kept | undefined =>
    history.calls.find((one) => {
      if (!one.here || been.has(one.id)) return false
      if (one.key !== keyFor(name, 1) && !one.key.startsWith(keyFor(name, ""))) return false
      let at: string | undefined = one.from
      while (at !== undefined && !been.has(at)) at = known.get(at)?.from
      return at === from.near
    })
  const step = <T>(
    name: string,
    second: StepOptions | (() => T | Promise<T>),
    third?: () => T | Promise<T>,
  ): Promise<T> =>
    keyed(
      claim(name),
      typeof second === "function" ? {} : second,
      (typeof second === "function" ? second : third) as () => T | Promise<T>,
    )
  /** A service's step: its fn, with its retries and timeout, and nothing kept. */
  const direct = async <T>(options: StepOptions, fn: () => T | Promise<T>): Promise<T> => {
    const most = Math.min(Math.max(options.retries ?? 0, 0), 10) + 1
    for (let attempt = 1; ; attempt++) {
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        const work = Promise.resolve().then(fn)
        if (!options.timeout_seconds) return await work
        const late = new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error(`timed out after ${options.timeout_seconds} seconds`)),
            options.timeout_seconds! * 1000,
          )
        })
        return await Promise.race([work, late])
      } catch (error) {
        if (attempt >= most) throw error
        await pause((options.backoff_seconds ?? 5) * 1000 * 2 ** (attempt - 1))
      } finally {
        clearTimeout(timer)
      }
    }
  }
  const keyed = async <T>(
    made: Call,
    options: StepOptions,
    fn: () => T | Promise<T>,
  ): Promise<T> => {
    if (service) return direct(options, fn)
    inFlight++
    const tell = <A>(work: () => Promise<A>) => (made.nested ? work() : inTurn(made.key, work))
    const inside = placeIn({ been }, true, made.id, "in")
    try {
      const begun = await call<{
        done: boolean
        output?: T
        error?: string
        attempt: number
        programAttempt?: number
      }>("step/begin", { ...made, kind: "step" })
      if (begun.done) {
        return await tell(async () => {
          if (begun.error !== undefined) throw new Error(begun.error)
          return begun.output as T
        })
      }
      const most = Math.min(Math.max(options.retries ?? 0, 0), 10) + 1
      for (let attempt = begun.attempt; ; attempt++) {
        try {
          const programAttempt = (begun.programAttempt ?? 1) + attempt - begun.attempt
          // Nested calls keep their numbering. Programs start counting afresh for this try.
          const work = Promise.resolve().then(() => place.run({ ...inside, programAttempt }, fn))
          const output = await (options.timeout_seconds
            ? Promise.race([
                work,
                pause(options.timeout_seconds * 1000).then(() => {
                  throw new Error(`timed out after ${options.timeout_seconds} seconds`)
                }),
              ])
            : work)
          await tell(() => call("step/end", { ...made, attempt, ok: true, output: output ?? null }))
          return output
        } catch (error) {
          if (error instanceof Suspended) throw error
          // A refusal of throne's needs no stack: it points into this file, not the script.
          const message =
            error instanceof Refused
              ? error.message
              : error instanceof Error
                ? (error.stack ?? error.message)
                : String(error)
          // What the script says will not change is not tried again.
          const last =
            attempt - begun.attempt + 1 >= most || (error as { final?: unknown }).final === true
          const end = () =>
            call("step/end", { ...made, attempt, ok: false, error: message, final: last })
          if (last) {
            await tell(end)
            throw error
          }
          await end()
          await pause((options.backoff_seconds ?? 5) * 1000 * 2 ** (attempt - begun.attempt))
          await call("step/begin", { ...made, kind: "step", again: attempt + 1 })
        }
      }
    } finally {
      inFlight--
      settle()
    }
  }
  // Told a little after it is seen, several at once; a service's again now and
  // then, so what it no longer uses can be told from what it does.
  let telling: ReturnType<typeof setTimeout> | undefined
  const tellUse = async () => {
    clearTimeout(telling)
    telling = undefined
    const used = host.uses?.all() ?? []
    if (used.length > 0) await call("touch", { used }).catch(() => undefined)
  }
  host.uses?.onNew(() => {
    telling ??= setTimeout(() => void tellUse(), 1000)
    telling.unref()
  })
  if (service) {
    // It also keeps a service going whose run only waits.
    setInterval(() => {
      const had = host.uses?.all() ?? []
      host.uses?.forget()
      void call("touch", { used: had }).catch(() => undefined)
    }, 600_000)
  }
  const input = JSON.parse(env.THRONE_JOB_INPUT ?? "null") as unknown
  const names = (env.THRONE_JOB_SECRETS ?? "").split(",").filter(Boolean)
  const secrets = Object.freeze(Object.fromEntries(names.map((name) => [name, env[name] ?? ""])))
  /** Another job's run, waited for: a script stops meanwhile, a service looks now and then. */
  const child = async (
    jobName: string,
    childInput: unknown,
    signal?: AbortSignal,
  ): Promise<RunResult> => {
    const made = claim(`run ${jobName}`)
    if (!service) return waiting("child", made, { job: jobName, input: childInput ?? null }, signal)
    const { run } = await call<{ run: string }>("start", {
      job: jobName,
      input: childInput ?? null,
      key: made.key,
    })
    for (let wait = 100; ; wait = Math.min(wait * 1.5, 2000)) {
      const ended = await call<RunResult | { status: "going" }>("ended", { of: run })
      if (ended.status !== "going") return ended
      await pause(wait)
    }
  }
  const context: Context = {
    ...(host.programs === undefined ? {} : { __programs: host.programs }),
    input,
    self: {
      id: runId,
      n: Number(env.THRONE_RUN_N ?? "0"),
      job: env.THRONE_JOB ?? "",
    },
    secrets,
    step: step as Context["step"],
    sleep: async (duration, options) => {
      if (service) return pause(ms(duration))
      const made = claim(`sleep ${typeof duration === "number" ? `${duration}ms` : duration}`)
      await waiting("sleep", made, { ms: ms(duration) }, options?.signal)
    },
    waitFor: async (topic, options) => {
      const made = claim(`waitFor ${topic}`)
      const got = await waiting<{ value?: unknown }>(
        "wait",
        made,
        { topic, ms: ms(options.timeout) },
        options.signal,
      )
      return got.value as never
    },
    call: (async (jobName: string, childInput?: unknown) => {
      const { status, output, error } = await child(jobName, childInput)
      if (status !== "succeeded") throw new Error(`${jobName} ${status}: ${error ?? "no reason"}`)
      return output
    }) as Context["call"],
    start: async (jobName, childInput) => {
      const made = claim(`start ${jobName}`)
      return keyed(made, {}, () =>
        call<{ run: string }>("start", { job: jobName, input: childInput ?? null, key: made.key }),
      )
    },
    emit: async (item) => {
      if (!service) throw new Error("throne: a script returns what goes on; emit is a service's")
      const made = claim("emit")
      await call("emit", { item: item ?? null, key: made.key })
    },
    bot: async (name, text) => {
      // Chat keeps one message per key: a step tried again after a crash sends once.
      const made = claim(`bot ${name}`)
      await keyed(made, {}, () => call("bot", { bot: name, text, key: made.key }))
    },
    decide: async (ask) => keyed(claim("decide"), {}, () => call<Decided>("decide", { ...ask })),
    push: async (source, item) => {
      const made = claim(`push ${source}`)
      await keyed(made, {}, () => call("push", { source, item, key: made.key }))
    },
    hooks: new Proxy<Record<string, Hook>>(
      {},
      {
        get: (_, name) =>
          typeof name === "symbol"
            ? undefined
            : {
                push: async (item: string | PushItem) => {
                  const made = claim(`push ${name}`)
                  const given = typeof item === "string" ? { text: item } : item
                  await keyed(made, {}, () =>
                    call("push", { hook: name, item: given, key: made.key }),
                  )
                },
              },
      },
    ),
    botJob: async () => {
      if (service) throw new Error("throne: a service has no botJob")
      // A scheduled run's input says which time it fires.
      const due = (input as { due?: unknown } | null)?.due
      type Fired = Omit<BotJobFired, "fired"> & {
        fired: BotJobFired["fired"] | "waiting"
        watch_run?: string
      }
      let fired: Fired
      for (;;) {
        fired = await keyed(claim("bot job"), {}, () =>
          call<Fired>("bot-job", { due: typeof due === "string" ? due : null }),
        )
        // A one-off whose bot's channel is away waits for it.
        if (fired.fired !== "waiting") break
        await context.sleep("30s")
      }
      const { watch_run: watchRun, ...answer } = fired
      if (watchRun === undefined) return answer as BotJobFired
      return await keyed(claim("bot job ended"), {}, async () => {
        for (;;) {
          const state = await call<BotJobFired & { running: boolean }>("bot-job-state", {})
          if (!state.running) {
            const { running: _, ...ended } = state
            if (["failed", "timed_out", "dropped_offline"].includes(ended.status ?? "")) {
              throw new Error(
                ended.status === "failed"
                  ? `the watch's command failed (exit ${ended.exit})`
                  : ended.status === "timed_out"
                    ? "the watch's command timed out"
                    : "the bot's channel is not connected, so the watch's output was dropped",
              )
            }
            return ended
          }
          await pause(2000)
        }
      })
    },
    agent: async (options) => {
      const asked = claim(`agent ${options.title ?? options.repo}`)
      const made = await keyed(asked, {}, () =>
        call<{ address: string }>("agent", {
          repo: options.repo,
          prompt: options.prompt,
          title: options.title,
          model: options.model,
          effort: options.effort,
          archiveWhenFinished: options.archiveWhenFinished,
          key: asked.key,
        }),
      )
      return {
        address: made.address,
        done: async (wait) => {
          const limit = wait?.timeout === undefined ? 3_600_000 : ms(wait.timeout)
          for (let looked = 0; looked * 15_000 < limit; looked++) {
            const idle = await step(`agent ${made.address} idle?`, () =>
              call<{ idle: boolean }>("agent-idle", { address: made.address }).then((a) => a.idle),
            )
            if (idle) return
            await context.sleep("15s")
          }
          throw new Error(`agent ${made.address} was still working after ${limit / 1000} seconds`)
        },
      }
    },
    run: async (jobName, childInput, options) =>
      (await child(jobName, childInput, options?.signal)) as RunResult<never>,
    map: (async (
      first: string | ReadonlyArray<unknown>,
      second: ReadonlyArray<unknown> | ((item: unknown, index: number) => unknown),
      options?: { concurrency?: number; max?: number },
    ) => {
      const wide = Math.max(Math.floor(options?.concurrency ?? 4) || 1, 1)
      if (typeof first === "string") {
        return pool(second as ReadonlyArray<unknown>, Math.min(wide, 32), (item) =>
          context.run(first, item),
        )
      }
      if (options?.max !== undefined && first.length > options.max) {
        throw new Error(`map: ${first.length} items, more than its max of ${options.max}`)
      }
      return pool(first, wide, second as (item: unknown, index: number) => unknown)
    }) as Context["map"],
    log: (...values) => console.log(...values),
  }
  try {
    const output = await place.run(origin, () => definition.run(context))
    over = true
    await tellUse()
    await call("done", { output: output ?? null })
    host.exit(0)
  } catch (error) {
    over = true
    // The run's error is the message; the step that threw keeps its stack.
    const message = error instanceof Error ? error.message : String(error)
    await call("fail", { error: message }).catch(() => undefined)
    host.exit(1)
  }
}
