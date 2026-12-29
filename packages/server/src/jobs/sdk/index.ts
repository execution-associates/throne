// throne: what scripts, services and pipelines are written with. A script and a
// service are Effects; a pipeline only says how they are wired, so throne can
// read it without running it. Each has a contract, the schemas of what it takes
// and gives: TypeScript checks the wiring by it as the file is saved, throne
// checks that every job still keeps it, and values are checked by it as they
// come and go. Copied into each job's folder, beside what it is made on (core.ts), which only this file may use.
import { existsSync } from "node:fs"
import {
  Cause,
  Context,
  Duration,
  Effect,
  Exit,
  Fiber,
  Option,
  Redacted,
  Schedule,
  Schema,
  Stream,
} from "effect"
import {
  __place,
  type __Place,
  type __Programs,
  pipeline as wired,
  type Condition,
  type Context as Runtime,
  type Contract,
  type DecideInput,
  type Decided as Answers,
  type Graph,
  type Outcome,
  type PipelineParts,
  type PushItem,
  type Question,
  type Stream as Line,
} from "./core.ts"

export type { Outcome, PushItem, Question }
/** For `export const workflow = [...] satisfies Workflow`: the stages the job's page draws. */
export type { Workflow } from "./core.ts"

// ---- the run -----------------------------------------------------------------------

/** This run: what every call to throne is made through. Throne gives it; a test gives its own. */
export class Run extends Context.Service<Run, Runtime>()("throne/Run") {}

/** Throne refused a call, or could not do it: a bot away, a model without an answer. */
export class ThroneError extends Schema.TaggedError<ThroneError>()("ThroneError", {
  message: Schema.String,
}) {}

/** Another job that was called did not succeed. */
export class CallError extends Schema.TaggedError<CallError>()("CallError", {
  job: Schema.String,
  status: Schema.String,
  message: Schema.String,
}) {}

/**
 * Where each fiber is among the run's calls, so that a replay finds each call's
 * answer. The runtime follows promises; fibers are resumed in one another's.
 */
const Here = Context.Reference<{ place: __Place }>("throne/Here", {
  defaultValue: () => ({ place: __place.start }),
})
const places = new WeakMap<Fiber.Fiber<unknown, unknown>, __Place>()
/** Where this run's programs run, when that is not beside the script. */
const Elsewhere = Context.Reference<__Programs | undefined>("throne/Elsewhere", {
  defaultValue: () => undefined,
})

/** A call of the runtime's, made from this fiber's place, which it moves on. */
const made = <A>(
  call: (run: Runtime, signal: AbortSignal) => Promise<A>,
): Effect.Effect<A, unknown, Run> =>
  Effect.gen(function* () {
    const run = yield* Run
    const here = yield* Here
    return yield* Effect.withFiber<A, unknown>((fiber) =>
      Effect.tryPromise({
        try: (signal) =>
          __place.store.run(places.get(fiber) ?? here.place, () => {
            const answer = call(run, signal)
            const place = __place.store.getStore() ?? here.place
            places.set(fiber, place)
            // What is forked from here begins from here, not from where the run does.
            fiber.setContext(Context.add(fiber.context, Here, { place }))
            return answer
          }),
        catch: (error) => error,
      }),
    )
  })
const asked = <A>(
  call: (run: Runtime, signal: AbortSignal) => Promise<A>,
): Effect.Effect<A, ThroneError, Run> =>
  made(call).pipe(Effect.mapError((error) => new ThroneError({ message: said(error) })))
const sure = <A>(
  call: (run: Runtime, signal: AbortSignal) => Promise<A>,
): Effect.Effect<A, never, Run> => Effect.orDie(made(call))

const said = (error: unknown): string =>
  error instanceof Error
    ? error.message || ((error as { _tag?: string })._tag ?? error.name)
    : typeof error === "object" && error !== null && "_tag" in error
      ? `${String(error._tag)}: ${JSON.stringify(error)}`
      : String(error)
const why = (cause: Cause.Cause<unknown>): string => {
  const error = Cause.squash(cause)
  const tag = (error as { _tag?: unknown } | null)?._tag
  const words = said(error)
  return typeof tag === "string" && !words.startsWith(tag) ? `${tag}: ${words}` : words
}

/** Runs an effect as a promise, in a place of its own: a step's inside, an item of a list. */
const inPlace = <A, E, R>(
  effect: Effect.Effect<A, E, R>,
  services: Context.Context<R>,
  signal?: AbortSignal,
) =>
  Effect.runPromiseExitWith(services)(
    Effect.provideService(effect, Here, { place: __place.store.getStore() ?? __place.start }),
    signal === undefined ? undefined : { signal },
  )

// ---- steps -------------------------------------------------------------------------

/** What is the same after it was written as JSON and read again. */
type Json<A> = A extends Schema.Json | undefined | void
  ? A
  : A extends Date | bigint | symbol | ((...args: never) => unknown) | Uint8Array
    ? never
    : A extends ReadonlyMap<unknown, unknown> | ReadonlySet<unknown>
      ? never
      : { readonly [K in keyof A]: Json<A[K]> }
type Kept<A> = [A] extends [Json<A>]
  ? unknown
  : { readonly "a step's answer is kept as JSON: give this step a `success` schema": A }

export interface StepOptions {
  readonly description?: string
  /** Tries after the first, each after a longer wait. */
  readonly retries?: number
  readonly backoff?: Duration.Input
  readonly timeout?: Duration.Input
}

class Interrupted extends Error {
  readonly final = true
  constructor() {
    super("interrupted")
  }
}
const failedWith = "\n[failed with] "
class StepFailed extends Error {
  readonly error: unknown
  readonly final: boolean
  constructor(error: unknown, encoded: unknown, final: boolean) {
    super(said(error))
    this.error = error
    this.final = final
    // Kept as the step's error, and read again from there in a replay.
    this.stack = `${said(error).slice(0, 4000)}${failedWith}${JSON.stringify(encoded)}`
  }
}

/**
 * Work that is done once for the run: throne keeps its answer, and a run cut
 * off goes on after it. What is outside steps runs again, so it only computes.
 */
function runStep<A, R>(
  name: string,
  effect: Effect.Effect<A, never, R> & Kept<A>,
): Effect.Effect<A, never, R | Run>
function runStep<A, R>(
  name: string,
  options: StepOptions,
  effect: Effect.Effect<A, never, R> & Kept<A>,
): Effect.Effect<A, never, R | Run>
/** With how it fails: the failure is kept too, and is the same one in a replay. */
function runStep<A, E, R>(
  name: string,
  options: StepOptions & {
    readonly error: Schema.Codec<E, unknown>
    /** Which failures another try may change; all of them otherwise. */
    readonly retryWhen?: (error: E) => boolean
  },
  effect: Effect.Effect<A, E, R> & Kept<A>,
): Effect.Effect<A, E, R | Run>
/** With what it answers, when that is more than JSON. */
function runStep<A, E, R>(
  name: string,
  options: StepOptions & {
    readonly success: Schema.Codec<A, unknown>
    readonly error?: Schema.Codec<E, unknown>
    readonly retryWhen?: (error: E) => boolean
  },
  effect: Effect.Effect<A, E, R>,
): Effect.Effect<A, E, R | Run>
function runStep(
  name: string,
  second: unknown,
  third?: unknown,
): Effect.Effect<unknown, unknown, unknown> {
  const effect = (third ?? second) as Effect.Effect<unknown, unknown, unknown>
  const options = (third === undefined ? {} : second) as StepOptions & {
    readonly success?: Schema.Codec<unknown, unknown>
    readonly error?: Schema.Codec<unknown, unknown>
    readonly retryWhen?: (error: unknown) => boolean
  }
  const { success, error, retryWhen, timeout } = options
  // Out of time, the work is interrupted before it is tried again.
  const work =
    timeout === undefined
      ? effect
      : Effect.timeoutOrElse(effect, {
          duration: timeout,
          orElse: () =>
            Effect.die(new Error(`timed out after ${Duration.toMillis(timeout) / 1000} seconds`)),
        })
  return Effect.gen(function* () {
    const services = yield* Effect.context<unknown>()
    const kept = yield* made((run, signal) =>
      run.step(
        name,
        {
          ...(options.description === undefined ? {} : { description: options.description }),
          ...(options.retries === undefined ? {} : { retries: options.retries }),
          ...(options.backoff === undefined
            ? {}
            : { backoff_seconds: Duration.toMillis(options.backoff) / 1000 }),
        },
        async () => {
          if (signal.aborted) throw new Interrupted()
          const exit = await inPlace(work, services as Context.Context<unknown>, signal)
          // Nobody waits for it any more (a race it lost): it has stopped, and is not tried again.
          if (signal.aborted && Exit.isFailure(exit)) throw new Interrupted()
          if (Exit.isSuccess(exit))
            return success ? Schema.encodeUnknownSync(success)(plain(exit.value)) : exit.value
          const failed = Cause.findErrorOption(exit.cause)
          if (Option.isNone(failed) || !error) throw Cause.squash(exit.cause)
          throw new StepFailed(
            failed.value,
            Schema.encodeUnknownSync(error)(failed.value),
            retryWhen !== undefined && !retryWhen(failed.value),
          )
        },
      ),
    ).pipe(
      Effect.catch((thrown) => {
        if (thrown instanceof StepFailed) return Effect.fail(thrown.error)
        const text = thrown instanceof Error ? thrown.message : ""
        const at = text.lastIndexOf(failedWith)
        if (!error || at === -1) return Effect.die(thrown)
        return Effect.flatMap(
          Effect.try({
            try: () =>
              Schema.decodeUnknownSync(error)(JSON.parse(text.slice(at + failedWith.length))),
            catch: () => thrown,
          }).pipe(Effect.orDie),
          Effect.fail,
        )
      }),
    )
    return success ? Schema.decodeUnknownSync(success)(kept) : kept
  })
}

export const Step = {
  run: runStep,
  /**
   * `work` for each item, `concurrency` at a time (4), with steps of its own.
   * Each item keeps its place in a replay, whichever ends first.
   */
  forEach: <A, B, E, R>(
    items: ReadonlyArray<A>,
    work: (item: A, index: number) => Effect.Effect<B, E, R>,
    options?: { readonly concurrency?: number },
  ): Effect.Effect<ReadonlyArray<B>, E, R | Run> =>
    Effect.gen(function* () {
      const services = yield* Effect.context<R>()
      const exits = yield* sure((run) =>
        run.map(
          items,
          async (item, index) => {
            const exit = await inPlace(work(item, index), services)
            // The first to fail fails it, and no more are begun.
            if (Exit.isFailure(exit)) throw new Stopped(exit.cause)
            return exit.value
          },
          options,
        ),
      ).pipe(
        Effect.catchDefect((thrown) =>
          thrown instanceof Stopped
            ? Effect.failCause(thrown.stopped as Cause.Cause<E>)
            : Effect.die(thrown),
        ),
      )
      return exits as ReadonlyArray<B>
    }),
}
class Stopped extends Error {
  readonly stopped: Cause.Cause<unknown>
  constructor(stopped: Cause.Cause<unknown>) {
    super(why(stopped))
    this.stopped = stopped
  }
}

/** Waits, through restarts: the script is stopped meanwhile. `Effect.sleep` waits only while it runs. */
export const sleep = (duration: Duration.Input): Effect.Effect<void, never, Run> =>
  sure((run, signal) => run.sleep(briefly(duration), { signal }))
const units = { d: 86_400_000, h: 3_600_000, m: 60_000, s: 1000, ms: 1 } as const
/** "2 hours" as "2h", by which its run and its Shape (shape.ts) both name a wait. */
const briefly = (duration: Duration.Input) => {
  const wait = Math.ceil(Duration.toMillis(duration))
  const unit = (["d", "h", "m", "s"] as const).find((one) => wait > 0 && wait % units[one] === 0)
  return `${wait / units[unit ?? "ms"]}${unit ?? "ms"}` as const
}

/** Waits for send_run_event with this topic; none when the time is up first. */
export const waitFor = <A>(
  topic: string,
  options: { readonly schema: Schema.Codec<A, unknown>; readonly timeout: Duration.Input },
): Effect.Effect<Option.Option<A>, Schema.SchemaError, Run> =>
  sure((run, signal) =>
    run.waitFor(topic, { timeout: Duration.toMillis(options.timeout), signal }),
  ).pipe(
    Effect.flatMap((got) =>
      got === undefined
        ? Effect.succeed(Option.none<A>())
        : Effect.map(Schema.decodeUnknownEffect(options.schema)(got), Option.some),
    ),
  )

/** A secret this job's settings name. It is redacted: `Redacted.value` where it is used. */
export const secret = (name: string): Effect.Effect<Redacted.Redacted<string>, never, Run> =>
  Effect.flatMap(Run, ({ secrets }) =>
    secrets[name]
      ? Effect.succeed(Redacted.make(secrets[name], { label: name }))
      : Effect.die(new Error(`the secret ${name} is not among this job's settings`)),
  )
/** This run: its id, its number, its job's name. */
export const self = Effect.map(Run, (run) => run.self)

/** A message in a bot's chat, sent once. */
export const tellBot = (name: string, text: string) => asked((run) => run.bot(name, text))
/** An item to a webhook this job's settings bind, by the name given there; once. */
export const push = (hook: string, item: PushItem) => asked((run) => run.hooks[hook]!.push(item))
/** Fires the bot this job is for: all a bot's job does. */
export const fireBot = asked((run) => run.botJob())
/** Asks a decision model typed questions. */
export const ask = (input: DecideInput): Effect.Effect<Answers, ThroneError, Run> =>
  asked((run) => run.decide(input))
/** Starts an agent with a prompt, in a repo or "scratch"; `done` waits until it has stopped working. */
export const agent = (options: {
  readonly repo: string
  readonly prompt: string
  readonly title?: string
  readonly description?: string
}) =>
  Effect.map(
    asked((run) => run.agent(options)),
    ({ address, done }) => ({
      address,
      done: (wait: { readonly timeout: Duration.Input }) =>
        asked(() => done({ timeout: Duration.toMillis(wait.timeout) })),
    }),
  )

// ---- programs ----------------------------------------------------------------------

/** A program that ended badly, with the end of what it said. */
export class CommandFailed extends Schema.TaggedError<CommandFailed>()("CommandFailed", {
  command: Schema.String,
  code: Schema.Finite,
  message: Schema.String,
}) {}

interface CommandOptions {
  readonly cwd?: string
  readonly env?: Readonly<Record<string, string | undefined>>
  readonly stdin?: string
  /** Each line it writes goes into the run's log as it comes. */
  readonly log?: boolean
  /**
   * The files, or folders, that it needs, by their whole paths. One that is missing fails it before it
   * begins. In the cloud, where it runs in a container, they are brought there from the machine's /files.
   */
  readonly files?: ReadonlyArray<string>
  /** Those that it leaves behind, missing ones being a failure. In the cloud they are kept, in /files. */
  readonly keep?: ReadonlyArray<string>
}
/** The first of these paths where nothing is. */
const missing = (paths: ReadonlyArray<string> = []): string | undefined =>
  paths.find((path) => !existsSync(path))
/** All a stream says, each line of it logged as it comes when that is asked. */
const heard = async (stream: ReadableStream<Uint8Array>, log: boolean): Promise<string> => {
  if (!log) return new Response(stream).text()
  const text = new TextDecoder()
  let all = ""
  let logged = 0
  for await (const chunk of stream) {
    all += text.decode(chunk, { stream: true })
    const end = all.lastIndexOf("\n")
    if (end < logged) continue
    console.log(all.slice(logged, end))
    logged = end + 1
  }
  if (logged < all.length) console.log(all.slice(logged))
  return all
}
/** Runs a program with its arguments, no shell between, and has what it said; it is stopped with the run. */
const command = (
  argv: ReadonlyArray<string>,
  options: CommandOptions = {},
): Effect.Effect<{ readonly out: string; readonly err: string }, CommandFailed> =>
  Effect.gen(function* () {
    const failed = (code: number, message: string) =>
      new CommandFailed({ command: argv[0] ?? "", code, message: message.trim().slice(-2000) })
    const elsewhere = yield* Elsewhere
    if (elsewhere) {
      const here = yield* Here
      const { log, ...given } = options
      const id = yield* Effect.withFiber<string>((fiber) =>
        Effect.succeed(__place.program(places.get(fiber) ?? here.place, argv)),
      )
      const { out, err, code, why } = yield* Effect.tryPromise({
        try: (signal) =>
          elsewhere(
            { id, argv, ...given, ...(log === true ? { said: (text) => console.log(text) } : {}) },
            signal,
          ),
        catch: (error) => failed(1, said(error)),
      })
      if (code !== 0 || why !== undefined)
        return yield* failed(code || 1, why ?? (err.trim() || out))
      return { out, err }
    }
    const none = missing(options.files)
    if (none !== undefined) return yield* failed(1, `there is no ${none}`)
    const { out, err, code } = yield* Effect.callback<
      { out: string; err: string; code: number },
      CommandFailed
    >((resume) => {
      try {
        const proc = Bun.spawn([...argv], {
          stdin: options.stdin === undefined ? "ignore" : new Blob([options.stdin]),
          stdout: "pipe",
          stderr: "pipe",
          env: { ...process.env, ...options.env },
          ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
        })
        void Promise.all([
          heard(proc.stdout, options.log === true),
          heard(proc.stderr, options.log === true),
          proc.exited,
        ]).then(([out, err, code]) => resume(Effect.succeed({ out, err, code })))
        return Effect.sync(() => proc.kill())
      } catch (error) {
        resume(Effect.fail(failed(127, said(error))))
        return undefined
      }
    })
    if (code !== 0) return yield* failed(code, err.trim() || out)
    const left = missing(options.keep)
    if (left !== undefined) return yield* failed(1, `it left no ${left}`)
    return { out, err }
  })

/**
 * Starts one of this user's systemd units and waits until it stops: the unit
 * keeps its command, environment and limits. What it wrote is in the run's log.
 */
const unit = (name: string) =>
  runStep(
    `run ${name}`,
    { error: CommandFailed },
    Effect.gen(function* () {
      const runtime = `/run/user/${process.getuid?.() ?? 1000}`
      const env = {
        XDG_RUNTIME_DIR: runtime,
        DBUS_SESSION_BUS_ADDRESS: `unix:path=${runtime}/bus`,
      }
      const since = Math.floor(Date.now() / 1000) - 1
      const ended = yield* Effect.exit(
        command(["systemctl", "--user", "start", "--wait", name], { env }),
      )
      const shown = yield* command(
        ["systemctl", "--user", "show", name, "-p", "Result", "-p", "ExecMainStatus", "--value"],
        { env },
      )
      const [result = "", status = ""] = shown.out.trim().split("\n")
      const journal = yield* command(
        [
          "journalctl",
          "--user",
          "--user-unit",
          name,
          "--since",
          `@${since}`,
          "-o",
          "cat",
          "--no-pager",
          "-n",
          "2000",
        ],
        { env },
      )
      if (journal.out.trim() !== "") console.log(journal.out.trimEnd())
      if (Exit.isFailure(ended))
        return yield* new CommandFailed({
          command: name,
          code: Number(status) || 1,
          message: `${name}: ${result || "failed"} (exit ${status || "unknown"})`,
        })
      return { result, status: Number(status) }
    }),
  )
export const Command = { run: command, unit }

// ---- contracts ---------------------------------------------------------------------

/** Any schema whose values can be written and read as JSON without help. */
type Codec<T, E> = Schema.Codec<T, E>

/** A key with no value is no key, as it is once written as JSON. */
const plain = (value: unknown): unknown =>
  Array.isArray(value)
    ? value.map(plain)
    : typeof value === "object" &&
        value !== null &&
        [Object.prototype, null].includes(Object.getPrototypeOf(value))
      ? Object.fromEntries(
          Object.entries(value).flatMap(([key, one]) =>
            one === undefined ? [] : [[key, plain(one)]],
          ),
        )
      : value
const encode = <T, E>(schema: Codec<T, E>, value: T) =>
  Schema.encodeUnknownEffect(schema)(plain(value))

const document = (schema: Schema.Top | undefined): unknown =>
  schema === undefined ? undefined : Schema.toJsonSchemaDocument(schema)

/** A job that is called and answers: a script, or a pipeline with an input. */
export interface Callable<I, O, IE, OE> {
  readonly name: string
  readonly input: Codec<I, IE>
  readonly output: Codec<O, OE>
  /** Runs it and waits for its answer, through restarts. */
  readonly call: (input: I) => Effect.Effect<O, CallError | Schema.SchemaError, Run>
  /** Starts it, once, and does not wait. */
  readonly start: (
    input: I,
  ) => Effect.Effect<{ readonly run: string }, ThroneError | Schema.SchemaError, Run>
}
export interface Script<I, O, IE, OE> extends Callable<I, O, IE, OE> {
  readonly kind: "script"
  /** What the job of this name has as its main.ts's default export. */
  readonly handler: (run: (input: I) => Effect.Effect<O, unknown, Run>) => Definition
}
/** What a main.ts exports: throne runs `run`, and keeps `contract` with the revision. */
export interface Definition {
  readonly name: string
  readonly contract: () => Contract
  readonly run?: (run: Runtime) => Promise<unknown>
  readonly fetch?: (request: Request) => Response | Promise<Response>
}

const finish = async (effect: Effect.Effect<unknown, unknown, Run>, run: Runtime) => {
  const exit = await Effect.runPromiseExit(
    effect.pipe(
      Effect.provideService(Run, run),
      Effect.provideService(Elsewhere, run.__programs),
      Effect.provideService(Here, { place: __place.start }),
    ),
  )
  if (Exit.isSuccess(exit)) return exit.value
  console.error(Cause.pretty(exit.cause))
  throw new Error(why(exit.cause))
}

const callable = <I, O, IE, OE>(
  name: string,
  input: Codec<I, IE>,
  output: Codec<O, OE>,
): Callable<I, O, IE, OE> => ({
  name,
  input,
  output,
  call: (given) =>
    Effect.gen(function* () {
      const encoded = yield* encode(input, given)
      const ended = yield* made((run) => run.run(name, encoded)).pipe(
        // Never begun: no job of the name, or one at a time and busy.
        Effect.mapError(
          (error) =>
            new CallError({ job: name, status: "refused", message: `${name}: ${said(error)}` }),
        ),
      )
      if (ended.status !== "succeeded")
        return yield* new CallError({
          job: name,
          status: ended.status,
          message: `${name} ${ended.status}: ${ended.error ?? "no reason"}`,
        })
      return yield* Schema.decodeUnknownEffect(output)(ended.output)
    }),
  start: (given) =>
    Effect.flatMap(encode(input, given), (encoded) => asked((run) => run.start(name, encoded))),
})

/** What is not said is any JSON. */
type Shape<I, O, IE, OE> = { readonly input?: Codec<I, IE>; readonly output?: Codec<O, OE> }
const define = <I = Schema.Json, O = Schema.Json, IE = I, OE = O>(
  name: string,
  shape: Shape<I, O, IE, OE> = {},
): Script<I, O, IE, OE> => {
  const input = (shape.input ?? Schema.Json) as Codec<I, IE>
  const output = (shape.output ?? Schema.Json) as Codec<O, OE>
  return {
    ...callable(name, input, output),
    kind: "script",
    handler: (run) => ({
      name,
      contract: () => ({ input: document(input), output: document(output) }),
      run: (runtime) =>
        finish(
          Effect.gen(function* () {
            const given = yield* Schema.decodeUnknownEffect(input)(runtime.input)
            return yield* encode(output, yield* run(given))
          }),
          runtime,
        ),
    }),
  }
}

/**
 * A script: it runs and ends. `define` says what it takes and gives, for its
 * own main.ts, the pipelines it is in and the scripts that call it to share;
 * `make` says that and what it does at once, for one nobody else names.
 */
export const Script = {
  define,
  make: <I = Schema.Json, O = Schema.Json, IE = I, OE = O>(
    name: string,
    shape: Shape<I, O, IE, OE> & {
      readonly run: (input: I) => Effect.Effect<O, unknown, Run>
    },
  ): Definition => define<I, O, IE, OE>(name, shape).handler(shape.run),
}

export interface Service<A, AE> {
  readonly kind: "service"
  readonly name: string
  readonly emits: Codec<A, AE>
  /**
   * What keeps running: a stream of what it finds, or an effect that is given
   * `emit`, for one that moves its place in the source after each is kept.
   */
  readonly handler: (
    run:
      | Stream.Stream<A, unknown, Run>
      | ((
          emit: (item: A) => Effect.Effect<void, ThroneError | Schema.SchemaError, Run>,
        ) => Effect.Effect<unknown, unknown, Run>),
    options?: { readonly fetch?: Fetch },
  ) => Definition
}
/** Answers requests on the service's port, on this machine alone. A Hono app's `fetch` is one. */
type Fetch = (request: Request) => Response | Promise<Response>
/** While no pipeline takes it (it is off, say), an item waits, and the stream behind it. */
const patiently =
  <A>(emit: (item: A) => Effect.Effect<void, ThroneError | Schema.SchemaError, Run>) =>
  (item: A) =>
    emit(item).pipe(
      Effect.tapErrorTag("ThroneError", (error) =>
        Effect.logWarning(`not taken yet: ${error.message}`),
      ),
      Effect.retry({
        while: (error) => error._tag === "ThroneError",
        schedule: Schedule.spaced("10 seconds"),
      }),
    )
export const Service = {
  /** One that is a part of pipelines: what it emits. */
  define: <A, AE>(name: string, shape: { readonly emits: Codec<A, AE> }): Service<A, AE> => {
    const emit = (item: A) =>
      Effect.flatMap(encode(shape.emits, item), (encoded) => asked((run) => run.emit(encoded)))
    return {
      kind: "service",
      name,
      emits: shape.emits,
      handler: (run, options) => ({
        name,
        contract: () => ({ emits: document(shape.emits) }),
        run: (runtime) =>
          finish(
            typeof run === "function" ? run(emit) : Stream.runForEach(run, patiently(emit)),
            runtime,
          ),
        ...options,
      }),
    }
  },
  /** One that only keeps going, or only answers requests, or both. */
  make: (
    name: string,
    does: { readonly run?: Effect.Effect<unknown, unknown, Run>; readonly fetch?: Fetch },
  ): Definition => ({
    name,
    contract: () => ({}),
    ...(does.fetch === undefined ? {} : { fetch: does.fetch }),
    ...(does.run === undefined
      ? {}
      : {
          run: (runtime: Runtime) =>
            finish(does.run as Effect.Effect<unknown, unknown, Run>, runtime),
        }),
  }),
}

// ---- pipelines ---------------------------------------------------------------------

/** A path to a value in an item: "facts.burst". Checked against what the item is. */
export type Path<A, Deep extends ReadonlyArray<unknown> = []> = Deep["length"] extends 5
  ? never
  : A extends ReadonlyArray<unknown> | string | number | boolean | null | undefined
    ? never
    : A extends object
      ? {
          [K in keyof A & string]: K | `${K}.${Path<NonNullable<A[K]>, [...Deep, 0]>}`
        }[keyof A & string]
      : never
/** Every member's, where the item is one of several. */
type PathOf<A> = A extends unknown ? Path<A> : never

export interface When<A> {
  readonly field: PathOf<A>
  readonly op: Condition["op"]
  readonly value?: Condition["value"]
}
export interface Rule<A, Q extends string> {
  readonly name?: string
  readonly item?: ReadonlyArray<When<A>>
  /** What the model must have answered; a question asked in `questions`. */
  readonly answers?: ReadonlyArray<{
    readonly question: Q
    readonly at_least?: number
    readonly at_most?: number
    readonly is?: ReadonlyArray<string>
    readonly confidence_at_most?: number
  }>
  readonly outcome: Outcome
}
export interface Decision<A, Q extends string> {
  readonly rules: ReadonlyArray<Rule<A, Q>>
  readonly otherwise: Outcome
  /** What becomes of an item that the model could not judge; `hold`: it waits, and is asked about again. */
  readonly unjudged?: Outcome | "hold"
  readonly questions?: Readonly<Record<Q, Question>>
  readonly model?: string
  /** What the model should know beside the item: text, or a script whose last answer is that text. */
  readonly context?: string | Script<any, string, any, string>
}
/** An item, with what was decided of it. */
export type Decided<A> = A & {
  readonly decided: { readonly outcome: Outcome; readonly rule: string | null }
}

/** What Duet, a bot or a project can be sent. */
export type Told =
  | string
  | {
      readonly text: string
      readonly note?: string | undefined
      readonly title?: string | undefined
      readonly from?: string | undefined
    }
  | { readonly note: string }

/** A script, or a pipeline that can be called. */
type Part<I, O> = Callable<any, any, I, O> & { readonly kind: "script" | "pipeline" }

export interface End {
  readonly kind: "end"
  readonly part: (parts: PipelineParts) => Line
}
/** One of an answer: a list goes on one by one, and nothing not at all. */
type Each<O> = O extends null | undefined | void ? never : O extends ReadonlyArray<infer X> ? X : O

/** Items on their way: `A` is each as JSON, as throne moves it and the next part is given it. */
export interface Flow<A> {
  /** On to what the pipeline answers, or to where items end up. */
  to<O>(end: Answer<O> & Takes<A, O>): Wire
  to(end: End & Sendable<A>): Wire
  /** On to a script; what it answers goes on from it. */
  to<I, O>(part: Part<I, O> & Takes<A, I>, options?: PartOptions): Flow<Each<O>>
  where(...conditions: ReadonlyArray<When<A>>): Flow<A>
  /** Several as one list, before a script: those with the same `by`, until it has been quiet. */
  gather(options: {
    readonly by: PathOf<A>
    readonly quiet: Duration.Input
    readonly most: Duration.Input
  }): Flow<ReadonlyArray<A>>
  decide<Q extends string = never>(name: string, decision: Decision<A, Q>): Judged<A>
  digest(times: ReadonlyArray<string>, options?: { readonly zone?: string }): Flow<A>
  instructions(text: string): Flow<A>
  /** Alerts when an item takes longer to get on, or none comes for so long. */
  expect(options: { readonly within?: Duration.Input; readonly every?: Duration.Input }): Flow<A>
}
export interface Judged<A> extends Flow<Decided<A>> {
  on(outcome: Outcome): Flow<Decided<A>>
}
type Takes<A, I> = [A] extends [I]
  ? unknown
  : { readonly "this script does not take what comes to it": { comes: A; takes: I } }
type Sendable<A> = [A] extends [Told] ? unknown : { readonly "this has no text or note to send": A }
/** What a schedule gives the script it runs. A type, as an interface is not known to be JSON. */
type Due = { readonly due: string }
export interface PartOptions {
  readonly title?: string
  readonly atOnce?: number
}

/** A line that is wired to its end. */
export interface Wire {
  readonly kind: "wire"
}

const span = (duration: Duration.Input) => Duration.toMillis(duration)

/** A flow is only a description; wired once for each pipeline, however many lines go on from it. */
class Flowing {
  readonly kind = "wire"
  readonly make: (wiring: Wiring) => Line
  constructor(make: (wiring: Wiring) => Line) {
    this.make = make
  }
  private after(next: (line: Line, wiring: Wiring) => Line) {
    return new Flowing((wiring) => next(wiring.line(this), wiring))
  }
  to(part: Part<any, any> | End, options?: PartOptions) {
    return this.after((line, wiring) =>
      line.to(part.kind === "end" ? part.part(wiring.parts) : wiring.part(part, options)),
    )
  }
  where(...conditions: ReadonlyArray<Condition>) {
    return this.after((line) => line.where(...conditions))
  }
  gather({ by, quiet, most }: { by: string; quiet: Duration.Input; most: Duration.Input }) {
    return this.after((line) => line.gather({ by, quiet: span(quiet), most: span(most) }))
  }
  decide(name: string, { context, ...rules }: Decision<any, any>) {
    return this.after((line, wiring) => {
      if (typeof context === "object") wiring.note(context)
      return line.decide(
        {
          ...rules,
          ...(context === undefined
            ? {}
            : { context: typeof context === "string" ? context : { script: context.name } }),
        } as never,
        { name },
      )
    })
  }
  on(outcome: Outcome) {
    return this.after((line) => line.on(outcome))
  }
  digest(times: ReadonlyArray<string>, options?: { zone?: string }) {
    return this.after((line) => line.digest(times, options))
  }
  instructions(text: string) {
    return this.after((line) => line.instructions(text))
  }
  expect({ within, every }: { within?: Duration.Input; every?: Duration.Input }) {
    return this.after((line) =>
      line.expect({
        ...(within === undefined ? {} : { within: span(within) }),
        ...(every === undefined ? {} : { every: span(every) }),
      }),
    )
  }
}

class Wiring {
  readonly contracts: Record<string, Contract> = {}
  private readonly lines = new Map<Flowing, Line>()
  /** How each part was given: named again without options, it is the same part. */
  private readonly given = new Map<string, PartOptions>()
  readonly parts: PipelineParts
  constructor(parts: PipelineParts) {
    this.parts = parts
  }
  line(flow: Flowing): Line {
    const had = this.lines.get(flow)
    if (had) return had
    const made = flow.make(this)
    this.lines.set(flow, made)
    return made
  }
  note(part: Part<any, any> | Service<any, any>) {
    this.contracts[part.name] =
      part.kind === "service"
        ? { emits: document(part.emits) }
        : { input: document(part.input), output: document(part.output) }
  }
  private options(id: string, options: PartOptions | undefined): PartOptions {
    if (options) this.given.set(id, options)
    return this.given.get(id) ?? {}
  }
  part(part: Part<any, any>, options?: PartOptions): Line {
    this.note(part)
    if (part.kind === "pipeline") return this.parts.pipeline(part.name)
    const { title, atOnce } = this.options(`script ${part.name}`, options)
    return this.parts.script(part.name, {
      ...(title === undefined ? {} : { title }),
      ...(atOnce === undefined ? {} : { at_once: atOnce }),
    })
  }
  service(part: Service<any, any>, options?: PartOptions): Line {
    this.note(part)
    const { title } = this.options(`service ${part.name}`, options)
    return this.parts.service(part.name, title === undefined ? {} : { title })
  }
}

const flow = <A>(make: (wiring: Wiring) => Line) => new Flowing(make) as unknown as Flow<A>
const end = (part: (parts: PipelineParts) => Line): End => ({ kind: "end", part })

const wire = (
  name: string,
  wires: ReadonlyArray<Wire | Flow<any>>,
  own?: () => Contract,
): PipelineDefinition => {
  const contracts: Record<string, Contract> = {}
  const { graph } = wired((parts) => {
    const wiring = new Wiring(parts)
    for (const one of wires) wiring.line(one as unknown as Flowing)
    Object.assign(contracts, wiring.contracts)
  })
  return {
    name,
    graph: () => ({ ...graph(), contracts, ...(own === undefined ? {} : { own: own() }) }),
  }
}
export interface PipelineDefinition {
  readonly name: string
  readonly graph: () => Graph
}
/** A pipeline that is called with an input and answers, as a script is, or is a part of another. */
export interface CallablePipeline<I, O, IE, OE> extends Callable<I, O, IE, OE> {
  readonly kind: "pipeline"
  /** What its main.ts exports: from what it is called with, to `answer`. */
  readonly wire: (
    wires: (parts: {
      readonly input: Flow<IE>
      readonly answer: Answer<OE>
    }) => ReadonlyArray<Wire | Flow<any>>,
  ) => PipelineDefinition
}
interface Answer<OE> extends End {
  readonly answers: OE
}

/** A pipeline: what flows where. Throne reads it as it is saved, and moves items along just that. */
export const Pipeline = {
  make: (name: string, wires: ReadonlyArray<Wire | Flow<any>>): PipelineDefinition =>
    wire(name, wires),
  define: <I, O, IE, OE>(
    name: string,
    shape: { readonly input: Codec<I, IE>; readonly output: Codec<O, OE> },
  ): CallablePipeline<I, O, IE, OE> => ({
    ...callable(name, shape.input, shape.output),
    kind: "pipeline",
    wire: (wires) =>
      wire(
        name,
        wires({
          input: flow<IE>((wiring) => wiring.parts.input),
          answer: end((parts) => parts.output) as Answer<OE>,
        }),
        () => ({ input: document(shape.input), output: document(shape.output) }),
      ),
  }),
  /** What a service emits. */
  from: <AE>(service: Service<any, AE>, options?: PartOptions): Flow<AE> =>
    flow((wiring) => wiring.service(service, options)),
  /** What a script answers whenever something of its own starts it: its webhook, its schedule, a person. */
  started: <O>(script: Script<any, any, any, O>, options?: PartOptions): Flow<Each<O>> =>
    flow((wiring) => wiring.parts.started(wiring.part(script, options))),
  /** What a script answers, run so often; it is given the time it was due. */
  every: <I, O>(
    duration: Duration.Input,
    script: Script<any, any, I, O> & Takes<Due, I>,
    options?: PartOptions,
  ): Flow<Each<O>> =>
    flow((wiring) => wiring.parts.every(span(duration), wiring.part(script, options))),
  cron: <I, O>(
    expression: string,
    zone: string,
    script: Script<any, any, I, O> & Takes<Due, I>,
    options?: PartOptions,
  ): Flow<Each<O>> =>
    flow((wiring) => wiring.parts.cron(expression, zone, wiring.part(script, options))),
  /** What a script answers, run at each of throne's events that match; it is given the event. */
  event: <O>(
    event: "ask_changed" | "run_ended" | "agent_idle",
    match: Readonly<Record<string, string>>,
    script: Script<any, any, any, O>,
    options?: PartOptions,
  ): Flow<Each<O>> =>
    flow((wiring) => wiring.parts.event(event, match, wiring.part(script, options))),
  /** A bot's job: its bot stays in charge of it, and it is only shown here. */
  botJob: (name: string, options?: PartOptions): Wire =>
    flow((wiring) =>
      wiring.parts.started(
        wiring.parts.script(name, options?.title === undefined ? {} : { title: options.title }),
      ),
    ) as unknown as Wire,
  /** What comes to a webhook that is there already. */
  webhook: <AE>(name: string, schema: Codec<any, AE>): Flow<AE> => {
    void schema
    return flow((wiring) => wiring.parts.webhook(name))
  },
  /** Several as one. */
  merge: <A>(name: string, flows: ReadonlyArray<Flow<A>>): Flow<A> =>
    flow((wiring) =>
      wiring.parts.merge(name, ...flows.map((one) => wiring.line(one as unknown as Flowing))),
    ),
  duet: (channel: string): End => end((parts) => parts.duet(channel)),
  bot: (name: string): End => end((parts) => parts.bot(name)),
  project: (name: string): End => end((parts) => parts.project(name)),
}
