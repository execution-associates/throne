// The container that the programs of one run of a job are in, and nothing else ever: named by the
// account's machine and the run, begun at the run's first program and gone with the run, or once it
// stops to wait, or when its time is up. Nothing of it is kept.
//
// In it everything is root, and what is said from it is anybody's word. It holds nothing of throne's:
// no token, no binding, no address of ours. What it is given is what the run was: the job's own files,
// the secrets of its settings, the files that it names. It reaches the web alone, through net.ts, and
// no other container. The wall is the machine that Cloudflare gives it, which no other run is given.
//
// It costs money while it is there, so it ends by itself in every way: this object's alarm ends it at
// its time, and the machine's guard, which has it on its books, looks every minute whether anybody asks
// for it any more (`look`). Until it is gone it is ended again and again.
//
// Many accounts' objects may be in this isolate, which has 128 MB. So nothing that a container says, and
// nothing that it is given, is held here: it passes as a stream from or to the machine, which is in an
// isolate of its account's own (hearing.ts, programs.ts). Of the tool's own short answers so much is read,
// and no more.
import { DurableObject } from "cloudflare:workers"
import { inTime } from "../agents/time.ts"
import type { Env } from "../guard.ts"
import { type BoxTerms, sizes } from "../limits.ts"

/** A run's own, whichever machine's: the machine is named by its guard alone (jobs/host.ts). */
export const boxOf = (machine: string, run: string): string => `${machine}:${run}`

/** A program as it is started in it. */
export interface Program {
  readonly argv: ReadonlyArray<string>
  readonly cwd: string
  readonly env: Readonly<Record<string, string>>
  readonly stdin: string | null
}
/** What a program has said since, and how it ended, once it has. */
export interface Heard {
  readonly out: string
  readonly err: string
  readonly over?: { readonly code: number; readonly why?: string }
}
export interface BoxFile {
  readonly path: string
  readonly size: number
}

/** So much of what the tool answers is read; one that says more is not the tool any more. */
const mostAnswer = 16_384
/** How long it stays when nobody asks for it: this object may be gone for a moment, as at a deploy. */
const idleMs = 120_000
/** How often that is written down. */
const askedMs = 15_000
/** How long it may take to be there, and to answer. */
const beginMs = 60_000
const answerMs = 30_000
/** When it is ended again, where that failed. */
const againMs = 30_000
/** How often a run may have a new one, where one was lost. */
const mostBegun = 3
const tool = "/usr/local/lib/throne/program"
const itself = "The container that it ran in is gone: it ended itself, or ran out of memory."
const timeUp = "The programs of this run have had all the time that they may here, and were ended."

interface State {
  readonly terms: BoxTerms
  /** What it is one of, as its programs are of it. */
  readonly begun: number
  /** The job's own files are in it. */
  readonly filled?: true
  /** Why it is to be ended, or was; and since when it is gone. */
  readonly over?: string
  readonly gone?: number
}
export class Box extends DurableObject<Env> {
  /** The turns that were ended, also before their program was started. */
  private readonly killed = new Set<string>()
  /** The hosts that the run has asked: in memory alone, never written, logged or told. */
  private readonly hosts = new Set<string>()
  /** How many ask it for something now. */
  private busy = 0
  private begins = false
  /** One thing at a time that begins or ends it. */
  private turn: Promise<unknown> = Promise.resolve()
  /** A second delivery waits for the first, but an alarm or cancellation can still end the box. */
  private starting: Promise<unknown> = Promise.resolve()

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx as never, env)
    // Begun anew beside one that is there: it is looked after again.
    if (this.container.running) this.lookAfter()
  }
  protected get container(): Container {
    const { container } = this.ctx as unknown as { container?: Container }
    if (!container) throw new Error("this throne has no containers")
    return container
  }
  private get kv() {
    return this.ctx.storage.kv
  }
  private get state(): State | undefined {
    return this.kv.get<State>("state")
  }
  private inTurn<A>(work: () => Promise<A>): Promise<A> {
    const mine = this.turn.then(work)
    this.turn = mine.catch(() => undefined)
    return mine
  }
  private lookAfter(): void {
    void this.container.setInactivityTimeout(idleMs).catch(() => undefined)
    this.container
      .monitor()
      .then(
        () => undefined,
        () => undefined,
      )
      .then(() => {
        if (this.container.running) return
        this.gone(itself)
        const { state } = this
        if (state)
          this.ctx.waitUntil(
            this.told(state).catch((error: unknown) =>
              console.error("the end of a container was not told:", message(error)),
            ),
          )
      })
  }
  /** It is not there any more: whatever ran in it is over, and is not run again by itself. */
  private gone(why: string): void {
    const { state } = this
    if (state && state.gone === undefined)
      this.kv.put("state", { ...state, over: state.over ?? why, gone: Date.now() } satisfies State)
  }
  private guard() {
    const { GUARDS } = this.env
    const machine = this.kv.get<string>("machine")
    return machine === undefined ? undefined : GUARDS.get(GUARDS.idFromString(machine))
  }
  private async told({ terms, gone }: State): Promise<void> {
    await this.guard()?.boxEnded(terms.id, gone)
  }
  /** Somebody asks for it: while nobody does it is ended. */
  private async asks<A>(work: () => Promise<A>): Promise<A> {
    const now = () => {
      if (Date.now() - (this.kv.get<number>("last") ?? 0) > askedMs) this.kv.put("last", Date.now())
    }
    now()
    this.busy++
    try {
      return await work()
    } finally {
      this.busy--
      if (this.state) now()
    }
  }
  /** Somebody waits for what goes on in it. */
  stays(): Promise<void> {
    return this.asks(async () => {})
  }
  /** Why it is over, or null while it is there. */
  why(): string | null {
    const { state } = this
    return state?.over ?? (this.container.running && state ? null : itself)
  }

  /** Whether one is there, for whoever would else ask for a place, and has the job's files. */
  there(): "there" | "new" | null {
    const { state } = this
    if (!this.container.running || !state || state.over || state.terms.until <= Date.now())
      return null
    return state.filled ? "there" : "new"
  }
  /**
   * Has one there, with what it may. "new": it has nothing in it yet; "again": another has to be asked for,
   * as this one is over; "no": it is not wanted any more.
   */
  open(machine: string, terms: BoxTerms): Promise<"there" | "new" | "again" | "no"> {
    return this.inTurn(async () => {
      const { container, state } = this
      if (state?.terms.id === terms.id) {
        const there = this.there()
        if (there) return there
        await this.finish(state.over ?? itself)
        return "again"
      }
      if (state && (container.running || state.gone === undefined))
        await this.finish(state.over ?? "It was ended for another.")
      const begun = (state?.begun ?? 0) + 1
      if (begun > mostBegun)
        throw new Error(`the container of this run was lost ${mostBegun} times: it has no other`)
      this.begins = true
      try {
        this.kv.put("machine", machine)
        this.kv.put("state", { terms, begun } satisfies State)
        this.kv.put("last", Date.now())
        // Before it is there, so that it is ended whatever comes.
        await this.ctx.storage.setAlarm(terms.until)
        const net = (this.ctx.exports as unknown as { BoxNet(options: object): unknown }).BoxNet({
          props: { box: this.ctx.id.toString(), script: machine },
        })
        await container.interceptAllOutboundHttp(net)
        await container.interceptOutboundHttps("*", net)
        const [image] = Object.values(container.images ?? {})
        if (!image) throw new Error("this throne has no image for its containers")
        // Whoever ends it from here on waits for this to be done, and finds it.
        if (!(await this.guard()!.boxStands(terms.id))) {
          await this.finish("It was ended before it began.")
          return "no"
        }
        container.start({
          image,
          instance: sizes[terms.size - 1] ?? sizes[0],
          enableInternet: false,
          entrypoint: ["/usr/local/lib/throne/begin"],
        })
        this.lookAfter()
        const answer = await inTime(this.run([tool, "files", "/work", "0"]), beginMs)
        if (answer.code !== 0) throw new Error(answer.err || "it does not answer")
        return "new"
      } catch (error) {
        await this.finish("It did not begin.").catch(() => undefined)
        throw new Error(`the container did not begin: ${message(error)}`)
      } finally {
        this.begins = false
      }
    })
  }
  /** The job's own files are in it: until this was said they are put there again. */
  filled(): void {
    const { state } = this
    if (state) this.kv.put("state", { ...state, filled: true } satisfies State)
  }

  // ---- files ---------------------------------------------------------------------------------

  /** Puts a file at this path, in folders that are made for it. */
  put(path: string, from: ReadableStream<Uint8Array>): Promise<void> {
    return this.asks(async () => {
      const { code, err } = await this.run([tool, "put", path], from)
      if (code !== 0) throw new Error(`${path} could not be put into the container: ${tail(err)}`)
    })
  }
  /** The files at this path, or in this folder, `most` and one more at the most, as the tool says them. */
  files(path: string, most: number): Promise<ReadableStream<Uint8Array>> {
    return this.passing([tool, "files", path, String(most)])
  }
  /** So many bytes of the file at this path: fewer is an error where they are read. */
  get({ path, size }: BoxFile): Promise<ReadableStream<Uint8Array>> {
    return this.passing([tool, "get", path, String(size)])
  }
  /** What the tool says to this, as it comes: whoever asked reads it, and nobody here. */
  private passing(argv: string[]): Promise<ReadableStream<Uint8Array>> {
    return this.asks(async () => (await this.exec(argv, "ignore")).stdout!)
  }

  // ---- programs ------------------------------------------------------------------------------

  /** A recovered script must leave the program's working files as it found them. */
  has(id: string): boolean {
    return this.kv.get(`program:${id}`) !== undefined
  }
  /**
   * Starts a program, once: asked again by the same id, that one goes on, or has ended. One that a
   * container was lost with is "lost", once, and is not started again by itself. `anew`: the one before
   * failed, and this is another try. `turn` is who asks: one whose turn was ended meanwhile starts nothing.
   * `asked` is the program (programs.ts), for the tool alone to read, so that no secret is among its arguments.
   */
  start(
    id: string,
    turn: string,
    anew: boolean,
    asked: ReadableStream<Uint8Array>,
  ): Promise<"started" | "lost" | "stopped" | { readonly why: string }> {
    const started = this.starting.then(() =>
      this.asks(async () => {
        const { state } = this
        if (!state || state.over || !this.container.running)
          throw new Error("there is no container")
        const had = this.kv.get<number | { begun: number; turn: string }>(`program:${id}`)
        const begun = typeof had === "number" ? had : had?.begun
        // A lost reply repeats the same turn. Forgetting twice would kill its replacement.
        const replace = anew && (typeof had === "number" || had?.turn !== turn)
        if (!replace && begun !== undefined && begun !== state.begun) return "lost" as const
        if (replace) {
          const forgotten = await this.run([tool, "forget", id])
          if (forgotten.code !== 0) throw new Error("the previous program could not be cleared")
          if (this.state?.begun !== state.begun || this.state?.over) return "lost" as const
        }
        if (this.killed.has(turn)) return "stopped" as const
        this.kv.put(`program:${id}`, { begun: state.begun, turn })
        const { code, err } = await this.run([tool, "start", id], asked)
        if (code !== 0) return { why: `it could not be started: ${tail(err)}` }
        // Too soon to be ended there as that was asked for.
        if (this.killed.has(turn)) await this.run([tool, "kill", id])
        return "started" as const
      }),
    )
    this.starting = started.catch(() => undefined)
    return started
  }
  /** What a program says from so many bytes of each way on, and how it ended (hearing.ts). */
  follow(id: string, out: number, err: number): Promise<ReadableStream<Uint8Array>> {
    return this.passing([tool, "follow", id, String(out), String(err)])
  }
  /**
   * Ends a program, and all that it started and left in its session, where it is `there`; and has it not
   * start where it is on its way.
   */
  async kill(id: string, turn: string, there: boolean): Promise<void> {
    if (this.killed.size > 1000) this.killed.clear()
    this.killed.add(turn)
    if (there && this.container.running) await this.run([tool, "kill", id])
  }

  // ---- what it asks of the web (net.ts) --------------------------------------------------------

  /**
   * Counts so many requests and bytes, of the whole run; bytes that were counted ahead may be given back.
   * "spent" once that is more than it may: then nothing is written down any more, and the container ends.
   * "hosts" for one host more than it may ask, which is refused and no more.
   */
  asked(requests: number, carried: number, host?: string): "fine" | "spent" | "over" | "hosts" {
    const { state } = this
    if (!state || state.over) return "over"
    const another = host !== undefined && !this.hosts.has(host)
    if (another && this.hosts.size >= (state.terms.hosts ?? Infinity)) return "hosts"
    if (another) this.hosts.add(host)
    const had = this.kv.get<{ requests: number; bytes: number }>("asked") ?? {
      requests: 0,
      bytes: 0,
    }
    const within = (one: { requests: number; bytes: number }) =>
      one.requests <= state.terms.requests && one.bytes <= state.terms.bytes
    if (within(had)) {
      const now = {
        requests: had.requests + requests,
        bytes: Math.max(0, had.bytes + (Number.isSafeInteger(carried) ? carried : 0)),
      }
      this.kv.put("asked", now)
      if (within(now)) return "fine"
    }
    this.endSoon(
      "The programs of this run have asked as much of the web as those of one run may, and were ended.",
    )
    return "spent"
  }

  // ---- its end -------------------------------------------------------------------------------

  /**
   * Ends it. The run goes on later with a new one, in which its programs may be started again, or with
   * `whole` it is over and nothing of it is left here. Fails while the container is there still.
   */
  end(whole: boolean, why: string): Promise<void> {
    return this.inTurn(async () => {
      if (this.state) await this.finish(why)
      else if (this.container.running) await this.destroyed()
      this.killed.clear()
      if (whole) this.hosts.clear()
      await this.ctx.storage.deleteAlarm()
      if (whole) return void (await this.ctx.storage.deleteAll())
      const kept = Array.from(this.kv.list({ prefix: "program:" }), ([name]) => name)
      for (const name of kept) this.kv.delete(name)
      this.kv.delete("state")
    })
  }
  /** What its guard asks each minute of one on its books; one that nobody asks for, or that is late, is ended. */
  async look(id: string): Promise<"there" | "unknown" | { at: number | null }> {
    const { state } = this
    if (this.begins) return "there"
    if (state?.terms.id !== id) return "unknown"
    if (this.container.running) {
      const idle = this.busy === 0 && Date.now() - (this.kv.get<number>("last") ?? 0) > idleMs
      if (!state.over && !idle && state.terms.until > Date.now()) return "there"
      await this.endThis(
        state.terms.until > Date.now() ? "Nobody asked for it any more, and it was ended." : timeUp,
      )
    }
    return { at: this.state?.gone ?? null }
  }
  /** Ends the one that is there now, and leaves what is written of it. */
  endThis(why: string): Promise<void> {
    const id = this.state?.terms.id
    return this.inTurn(async () => {
      if (id !== undefined && this.state?.terms.id === id) await this.finish(why)
    })
  }
  private endSoon(why: string): void {
    this.ctx.waitUntil(
      this.endThis(why).catch((error: unknown) =>
        console.error("a container was not ended:", message(error)),
      ),
    )
  }
  /** Ends it and tells its guard. Where that fails it is done again by the alarm, until it is done. */
  private async finish(why: string): Promise<void> {
    const { state } = this
    if (!state) return
    // Written first, so that whoever hears of its end hears why.
    if (state.over === undefined) this.kv.put("state", { ...state, over: why } satisfies State)
    await this.ctx.storage.setAlarm(Date.now() + againMs)
    await this.destroyed()
    this.gone(why)
    await this.told(this.state!)
    await this.ctx.storage.deleteAlarm()
  }
  private async destroyed(): Promise<void> {
    for (let n = 0; this.container.running && n < 3; n++)
      try {
        await inTime(this.container.destroy(), answerMs)
      } catch (error) {
        console.error("a container was not ended:", message(error))
        await new Promise((done) => setTimeout(done, 500))
      }
    if (this.container.running) throw new Error("the container is there still")
  }
  override async alarm(): Promise<void> {
    const { state } = this
    if (!state) return
    if (state.over === undefined && state.terms.until - Date.now() > 500)
      return void (await this.ctx.storage.setAlarm(state.terms.until))
    try {
      await this.endThis(state.over ?? timeUp)
    } catch (error) {
      // Cloudflare has an alarm that threw come back a few times only.
      console.error("a container was not ended:", message(error))
      await this.ctx.storage.setAlarm(Date.now() + againMs)
    }
  }

  private exec(
    argv: string[],
    stderr: "pipe" | "ignore",
    stdin?: ReadableStream<Uint8Array>,
  ): Promise<ExecProcess> {
    return this.container.exec(argv, {
      env: {
        PATH: "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
        LANG: "C.UTF-8",
      },
      stdout: "pipe",
      // Of what nobody reads nothing comes here at all.
      stderr,
      ...(stdin ? { stdin } : {}),
    })
  }
  /** One of the tool's own calls, whose answer is short. */
  private async run(argv: string[], stdin?: ReadableStream<Uint8Array>) {
    const process = await inTime(this.exec(argv, "pipe", stdin), beginMs)
    const read = async (from: ReadableStream<Uint8Array> | undefined) => {
      let all = ""
      const text = new TextDecoder()
      for await (const piece of from ?? []) {
        all += text.decode(piece, { stream: true })
        // What is left is not asked for, which ends whoever says it.
        if (all.length > mostAnswer) break
      }
      return all
    }
    const [out, err, code] = await inTime(
      Promise.all([read(process.stdout), read(process.stderr), process.exitCode]),
      stdin ? 10 * answerMs : answerMs,
    )
    return { out, err, code }
  }
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error))
const tail = (text: string) => text.trim().slice(-300)
