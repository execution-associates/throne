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
// its time, and Cloudflare a little after nobody asks for it any more (`idleMs`).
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

/** What a program may say, on each of its two ways, before it is ended for it. */
const mostSaid = 2_000_000
/** Programs at the same time. */
const mostPrograms = 8
/** How long it stays when nobody asks for it: this object may be gone for a moment, as at a deploy. */
const idleMs = 120_000
/** How long it may take to be there, and to answer. */
const beginMs = 60_000
const answerMs = 30_000
/** How often a run may have a new one, where one was lost. */
const mostBegun = 3
const tool = "/usr/local/lib/throne/program"

interface State {
  readonly terms: BoxTerms
  /** What it is one of, as its programs are of it. */
  readonly begun: number
}
/** One program that is listened to. */
interface Listened {
  out: string
  err: string
  over?: { code: number; why?: string }
  /** Woken as there is more. */
  more: ReturnType<typeof Promise.withResolvers<void>>
}

export class Box extends DurableObject<Env> {
  private readonly heard = new Map<string, Listened>()
  /** One thing at a time that begins or ends it. */
  private turn: Promise<unknown> = Promise.resolve()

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
      .then(() =>
        this.gone("The container that it ran in is gone: it ended itself, or ran out of memory."),
      )
  }
  /** It is not there any more: whatever ran in it is over, and is not run again by itself. */
  private gone(why: string): void {
    if (this.container.running) return
    for (const one of this.heard.values())
      if (!one.over) {
        one.over = { code: 137, why }
        one.more.resolve()
      }
    const { state } = this
    if (state) this.ctx.waitUntil(this.told(state.terms.id))
  }
  private async told(id: string): Promise<void> {
    const { GUARDS } = this.env
    const machine = this.kv.get<string>("machine")
    if (!machine) return
    await GUARDS.get(GUARDS.idFromString(machine)).boxEnded(id)
  }

  /** Whether one is there, for whoever would else ask for a place. */
  there(): boolean {
    const { state } = this
    return this.container.running && state !== undefined && state.terms.until > Date.now()
  }
  /** Has one there, with what it may; answers whether it is new, and so has nothing in it yet. */
  open(machine: string, terms: BoxTerms): Promise<boolean> {
    return this.inTurn(async () => {
      const { container, state } = this
      if (container.running && state?.terms.id === terms.id) return false
      if (container.running) await container.destroy()
      const begun = (state?.begun ?? 0) + 1
      if (begun > mostBegun)
        throw new Error(`the container of this run was lost ${mostBegun} times: it has no other`)
      this.heard.clear()
      this.kv.put("machine", machine)
      this.kv.put("state", { terms, begun } satisfies State)
      this.kv.put("asked", { requests: 0, bytes: 0 })
      // Before it is there, so that it is ended whatever comes.
      await this.ctx.storage.setAlarm(terms.until)
      const net = (this.ctx.exports as unknown as { BoxNet(options: object): unknown }).BoxNet({
        props: { box: this.ctx.id.toString(), script: machine },
      })
      await container.interceptAllOutboundHttp(net)
      await container.interceptOutboundHttps("*", net)
      const [image] = Object.values(container.images ?? {})
      if (!image) throw new Error("this throne has no image for its containers")
      container.start({
        image,
        instance: sizes[terms.size - 1] ?? sizes[0],
        enableInternet: false,
        entrypoint: ["/usr/local/lib/throne/begin"],
      })
      this.lookAfter()
      try {
        const answer = await inTime(this.run([tool, "files", "/work", "0"]), beginMs)
        if (answer.code !== 0) throw new Error(answer.err || "it does not answer")
        return true
      } catch (error) {
        await container.destroy().catch(() => undefined)
        throw new Error(`the container did not begin: ${message(error)}`)
      }
    })
  }

  // ---- files ---------------------------------------------------------------------------------

  /** Puts a file at this path, in folders that are made for it. */
  async put(path: string, from: ReadableStream<Uint8Array> | string): Promise<void> {
    const stdin = typeof from === "string" ? new Blob([from]).stream() : from
    const { code, err } = await this.run([tool, "put", path], stdin)
    if (code !== 0) throw new Error(`${path} could not be put into the container: ${tail(err)}`)
  }
  /** The files at this path, or in this folder, `most` and one more at the most. */
  async files(path: string, most: number): Promise<BoxFile[]> {
    const { code, out, err } = await this.run([tool, "files", path, String(most)])
    if (code !== 0) throw new Error(`${path} could not be looked for: ${tail(err)}`)
    const said: unknown = JSON.parse(out)
    if (!Array.isArray(said)) throw new Error("the container answers nonsense")
    return said.flatMap((one: unknown) => {
      const { path: at, size } = one as { path?: unknown; size?: unknown }
      return typeof at === "string" && Number.isSafeInteger(size) && (size as number) >= 0
        ? [{ path: at, size: size as number }]
        : []
    })
  }
  /** So many bytes of the file at this path: fewer is an error where they are read. */
  async get({ path, size }: BoxFile): Promise<ReadableStream<Uint8Array>> {
    const process = await this.exec([tool, "get", path, String(size)])
    void new Response(process.stderr).text().catch(() => undefined)
    return process.stdout!
  }

  // ---- programs ------------------------------------------------------------------------------

  /**
   * Starts a program, once: asked again by the same id, that one goes on, or has ended. One that a
   * container was lost with is said to have failed, once, and is not started again by itself.
   */
  async start(id: string, program: Program): Promise<void> {
    const { state } = this
    if (!state || !this.container.running) throw new Error("there is no container")
    const had = this.kv.get<number>(`program:${id}`)
    if (this.heard.has(id)) {
      const one = this.heard.get(id)!
      // It failed, and is asked for again: that is another try.
      if (!one.over || one.over.code === 0) return
      this.heard.delete(id)
      await this.run([tool, "forget", id])
    } else if (had !== undefined && had !== state.begun) {
      this.kv.delete(`program:${id}`)
      this.heard.set(id, {
        out: "",
        err: "",
        over: { code: 137, why: "The container that it ran in was lost with it." },
        more: Promise.withResolvers(),
      })
      return
    }
    if ([...this.heard.values()].filter((one) => !one.over).length >= mostPrograms)
      throw new Error(`a run has at most ${mostPrograms} programs at the same time`)
    this.kv.put(`program:${id}`, state.begun)
    const listened: Listened = { out: "", err: "", more: Promise.withResolvers() }
    this.heard.set(id, listened)
    // By its input, so that no secret is among its arguments.
    const { code, err } = await this.run(
      [tool, "start", id],
      new Blob([JSON.stringify({ ...program, most: mostSaid })]).stream(),
    )
    if (code !== 0) {
      listened.over = { code: 1, why: `it could not be started: ${tail(err)}` }
      listened.more.resolve()
      return
    }
    this.ctx.waitUntil(this.listen(id, listened))
  }
  private async listen(id: string, into: Listened): Promise<void> {
    const text = { out: new TextDecoder(), err: new TextDecoder() }
    const at = { out: 0, err: 0 }
    for (let tries = 0; tries < 3 && this.container.running; tries++) {
      try {
        const process = await this.exec([tool, "follow", id, String(at.out), String(at.err)])
        void new Response(process.stderr).text().catch(() => undefined)
        for await (const { kind, what } of pieces(process.stdout!)) {
          tries = 0
          if (kind === "x") {
            const { code, why } = JSON.parse(new TextDecoder().decode(what)) as {
              code?: unknown
              why?: unknown
            }
            into.over = {
              code: typeof code === "number" ? code : 1,
              ...(typeof why === "string" ? { why: why.slice(0, 1000) } : {}),
            }
            into.more.resolve()
            return
          }
          if (kind !== "o" && kind !== "e") continue
          const way = kind === "o" ? "out" : "err"
          at[way] += what.length
          // Its own keeper stops at this; what is there is root, and may have put another in its place.
          if (at[way] > mostSaid + 65_536) throw new Error("it says too much")
          into[way] += text[way].decode(what, { stream: true })
          into.more.resolve()
        }
      } catch (error) {
        console.error("a program was not heard:", message(error))
      }
      await new Promise((done) => setTimeout(done, 500))
    }
    if (into.over) return
    // Nothing starts in it any more: too many processes, no memory, no disk. It is of no use.
    if (this.container.running)
      await this.finish("The container that it ran in stopped answering, and was ended.")
    into.over ??= { code: 137, why: "The container that it ran in is gone." }
    into.more.resolve()
  }
  /** What it has said since so many characters of each: as soon as it is over, or after `ms`. */
  async wait(id: string, out: number, err: number, ms: number): Promise<Heard> {
    const one = this.heard.get(id)
    if (!one) {
      const { state } = this
      if (this.container.running && this.kv.get<number>(`program:${id}`) === state?.begun) {
        // This object is new, and the program isn't.
        const listened: Listened = { out: "", err: "", more: Promise.withResolvers() }
        this.heard.set(id, listened)
        this.ctx.waitUntil(this.listen(id, listened))
        return this.wait(id, out, err, ms)
      }
      return {
        out: "",
        err: "",
        over: { code: 137, why: "The container that it ran in is gone, and it with it." },
      }
    }
    const late = Date.now() + Math.min(Math.max(ms, 0), 50_000)
    while (!one.over && Date.now() < late) {
      one.more = Promise.withResolvers()
      let timer: ReturnType<typeof setTimeout> | undefined
      await Promise.race([
        one.more.promise,
        new Promise<void>((done) => void (timer = setTimeout(done, late - Date.now()))),
      ])
      clearTimeout(timer)
    }
    return {
      out: one.out.slice(out),
      err: one.err.slice(err),
      ...(one.over ? { over: one.over } : {}),
    }
  }
  /** Ends it, and all that it started and left in its session. */
  async kill(id: string): Promise<void> {
    if (this.container.running && this.heard.has(id)) await this.run([tool, "kill", id])
  }

  // ---- what it asks of the web (net.ts) --------------------------------------------------------

  /** Counts so many requests and bytes; false once that is more than it may. */
  asked(requests: number, carried: number): boolean {
    const { state } = this
    if (!state) return false
    const had = this.kv.get<{ requests: number; bytes: number }>("asked") ?? {
      requests: 0,
      bytes: 0,
    }
    const now = { requests: had.requests + requests, bytes: had.bytes + Math.max(0, carried) }
    this.kv.put("asked", now)
    return now.requests <= state.terms.requests && now.bytes <= state.terms.bytes
  }

  // ---- its end -------------------------------------------------------------------------------

  /**
   * Ends it. `waits`: the run goes on later, with a new one, in which its programs may be started
   * again. Asked of a run that never had one, it does nothing.
   */
  end(waits: boolean): Promise<void> {
    return this.inTurn(async () => {
      if (!this.state) return
      await this.finish("It was ended with its run.")
      this.heard.clear()
      if (waits) {
        const kept = Array.from(this.kv.list({ prefix: "program:" }), ([name]) => name)
        for (const name of kept) this.kv.delete(name)
        this.kv.delete("state")
      } else await this.ctx.storage.deleteAll()
      await this.ctx.storage.deleteAlarm()
    })
  }
  private async finish(why: string): Promise<void> {
    const { state } = this
    if (this.container.running) await this.container.destroy()
    this.gone(why)
    if (state) await this.told(state.terms.id)
  }
  override async alarm(): Promise<void> {
    const { state } = this
    if (!state) return
    const minutes = Math.round((state.terms.until - Date.now()) / 60_000)
    if (minutes > 0) return void (await this.ctx.storage.setAlarm(state.terms.until))
    // Again, should it fail: Cloudflare has an alarm come back that threw.
    await this.finish(
      "The programs of this run have had all the time that they may here, and were ended.",
    )
  }

  private exec(argv: string[], stdin?: ReadableStream<Uint8Array>): Promise<ExecProcess> {
    return this.container.exec(argv, {
      env: {
        PATH: "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
        LANG: "C.UTF-8",
      },
      ...(stdin ? { stdin } : {}),
    })
  }
  /** One of the tool's own calls, whose answer is short. */
  private async run(argv: string[], stdin?: ReadableStream<Uint8Array>) {
    const process = await inTime(this.exec(argv, stdin), beginMs)
    const read = async (from: ReadableStream<Uint8Array> | undefined) => {
      let all = ""
      const text = new TextDecoder()
      for await (const piece of from ?? []) {
        if (all.length < 1_000_000) all += text.decode(piece, { stream: true })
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

/** What `program follow` says, piece by piece: a letter, four bytes of length, and so many bytes. */
export async function* pieces(
  from: AsyncIterable<Uint8Array>,
): AsyncGenerator<{ kind: string; what: Uint8Array }> {
  let left = new Uint8Array()
  for await (const more of from) {
    const all = new Uint8Array(left.length + more.length)
    all.set(left)
    all.set(more, left.length)
    let at = 0
    while (all.length - at >= 5) {
      const size = new DataView(all.buffer, at + 1).getUint32(0)
      if (size > 1 << 20) throw new Error("the container answers nonsense")
      if (all.length - at - 5 < size) break
      yield {
        kind: String.fromCharCode(all[at]!),
        what: all.subarray(at + 5, at + 5 + size),
      }
      at += 5 + size
    }
    left = all.slice(at)
  }
}
