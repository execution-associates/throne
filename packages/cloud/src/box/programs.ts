// What a job's script asks for its programs (`Command`, jobs/part.ts), between the script and the run's
// container (box.ts): the files that a program needs are looked for before a container is begun, what
// it leaves is kept in the machine's files, and a run waits here for a place among those that have one.
import { posix } from "node:path"
import { type FileRow, type FileStore, home, limits, NoRoom, partSize } from "../files/store.ts"
import type { Host } from "../jobs/host.ts"
import type { BoxFile, Heard, Program } from "./box.ts"
import { Hearing, mostSaid } from "./hearing.ts"

/** The machine's own way to its containers, which it can name by a run alone. */
export type BoxHost = Pick<
  Host,
  | "boxOpen"
  | "boxHas"
  | "boxPut"
  | "boxFilled"
  | "boxStart"
  | "boxFollow"
  | "boxKill"
  | "boxFiles"
  | "boxGet"
  | "boxStays"
  | "boxWhy"
  | "boxFail"
  | "boxEnd"
>
/** All the files that one program is given, or leaves, together. */
const mostBytes = 256 << 20
const mostFiles = 1000
/** Of one run, at the same time. */
const mostPrograms = 8
/** What the list of the files that one leaves is, at the most. */
const mostList = 6 << 20
/** How often its container is told that the script waits still. */
const staysMs = 20_000
/** All that it is asked by: its arguments, its variables and its input. */
const mostAsked = 4 << 20
/** How often it is asked whether there is a place now. */
const placeMs = 3000
/** The run's own folder in its container, where the job's files are. */
const work = "/work"
const id = /^[\w-]{1,64}$/

/** Said to the script as the program's own failure, and not as throne's. */
class Failed extends Error {}

/** The pauses before it is asked again. */
const againMs = [300, 1000, 3000, 6000]
/**
 * What the container's object answers. It is begun anew now and then, as at each deploy, and what it was
 * asked then fails, while the container and its programs go on. All that is asked of it is the same when
 * it is asked twice, so it is asked again.
 */
async function sure<A>(ask: () => Promise<A>, wanted: () => void = () => {}): Promise<A> {
  for (const pause of againMs)
    try {
      wanted()
      return await ask()
    } catch (error) {
      if (error instanceof Failed) throw error
      await new Promise((done) => setTimeout(done, pause))
    }
  wanted()
  return ask()
}

export interface ProgramsDeps {
  readonly host: BoxHost
  readonly files: FileStore
  /** The files that a run's job is written in, by their names. */
  readonly jobFiles: (run: string) => Promise<Readonly<Record<string, string>>>
}

export class Programs {
  /** What begins or ends a run's container, one after the other. */
  private readonly turns = new Map<string, Promise<unknown>>()
  /** The programs that were ended, by the turn that their script had for them: also before they began. */
  private readonly ended = new Set<string>()
  private readonly hearing: Hearing
  /** When each run's container was told last that its script waits. */
  private readonly told = new Map<string, number>()
  constructor(private readonly deps: ProgramsDeps) {
    const { host } = deps
    this.hearing = new Hearing({
      follow: (run, id, out, err) => host.boxFollow(run, id, out, err),
      why: (run) => host.boxWhy(run),
      fail: (run, why) => host.boxFail(run, why),
    })
  }

  private inTurn<A>(run: string, work: () => Promise<A>): Promise<A> {
    const mine = (this.turns.get(run) ?? Promise.resolve()).then(work)
    const over = mine.then(
      () => undefined,
      () => undefined,
    )
    this.turns.set(run, over)
    void over.then(() => void (this.turns.get(run) === over && this.turns.delete(run)))
    return mine
  }

  /**
   * One call of a script's; what it answers is JSON. `given`: the variables that the run has. `part` is
   * aborted as the part of the run that asks is over: nothing begins for it then.
   */
  async ask(
    run: string,
    op: string,
    body: Readonly<Record<string, unknown>>,
    given: Readonly<Record<string, string>>,
    part: AbortSignal,
  ): Promise<unknown> {
    const { turn } = body
    if (typeof body.id !== "string" || !id.test(body.id)) throw new Error("a program has an id")
    if (typeof turn !== "string" || !id.test(turn)) throw new Error("a program has a turn")
    switch (op) {
      case "start":
        return this.failing(() => this.start(run, body.id as string, turn, body, given, part))
      case "wait":
        return this.failing(() => this.wait(run, body.id as string, body))
      case "kill":
        // It may be on its way there still.
        if (this.ended.size > 1000) this.ended.clear()
        this.ended.add(turn)
        const there = this.hearing.one(run, body.id)?.turn === turn
        await sure(() => this.deps.host.boxKill(run, body.id as string, turn, there))
        return {}
      default:
        throw new Error("there is no such call")
    }
  }
  private async failing<A>(
    work: () => Promise<A>,
  ): Promise<A | { over: { code: number; why: string } }> {
    try {
      return await work()
    } catch (error) {
      if (error instanceof Failed || error instanceof NoRoom)
        return { over: { code: 1, why: error.message } }
      throw error
    }
  }

  private async start(
    run: string,
    name: string,
    turn: string,
    body: Readonly<Record<string, unknown>>,
    given: Readonly<Record<string, string>>,
    part: AbortSignal,
  ): Promise<{ waits: true; why: string } | { begun: true }> {
    const program = asProgram(body, given)
    // Looked at after all that takes time, and last of all just before it starts.
    const wanted = () => {
      if (part.aborted || this.ended.has(turn)) throw new Failed("it was stopped")
    }
    // Before a container is begun for it, which costs time and money.
    const { host } = this.deps
    const inputs = paths(body.files, "files")
    const recovering =
      inputs.length > 0 &&
      !this.hearing.one(run, name) &&
      (await sure(() => host.boxHas(run, name), wanted))
    const files = recovering ? [] : await this.wanted(inputs)
    paths(body.keep, "keep")
    let no = await this.opened(run, wanted)
    // Asked again here for a while, and by the script after: neither is counted as its own time.
    for (let n = 0; no?.soon && n < 8; n++) {
      await new Promise((done) => setTimeout(done, placeMs))
      no = await this.opened(run, wanted)
    }
    if (no) {
      if (no.soon) return { waits: true, why: no.why }
      throw new Failed(no.why)
    }
    // Reserve a place through the start reply, so concurrent starts cannot take the same place.
    return this.inTurn(run, async () => {
      wanted()
      const { hearing } = this
      const before = hearing.one(run, name)
      if (before) {
        // Its end was asked for, and this is another try: what is left of it is not waited for in vain.
        for (const late = Date.now() + 10_000; this.ended.has(before.turn) && !before.over;) {
          if (Date.now() > late) throw new Error("the one before it has not ended yet")
          await new Promise((done) => setTimeout(done, 50))
        }
        // Only one that failed is started again.
        if (before.turn === turn || !before.over || before.over.code === 0) {
          before.turn = turn
          return { begun: true } as const
        }
      }
      if (hearing.going(run) >= mostPrograms)
        throw new Failed(`a run has at most ${mostPrograms} programs at the same time`)
      for (const file of files)
        await sure(() => host.boxPut(run, file.path, this.reading(file)), wanted)
      const asked = JSON.stringify({ ...program, most: mostSaid })
      const how = await sure(
        () => host.boxStart(run, name, turn, before !== undefined, streamOf(asked)),
        wanted,
      )
      if (how === "started") hearing.began(run, name, turn)
      else
        hearing.failed(
          run,
          name,
          turn,
          how === "lost"
            ? { code: 137, why: "The container that it ran in was lost with it." }
            : how === "stopped"
              ? { code: 137, why: "it was stopped" }
              : { code: 1, why: how.why },
        )
      return { begun: true } as const
    })
  }
  /** Has a container there with the job's files in it; whoever comes meanwhile waits until they are. */
  private opened(run: string, wanted: () => void) {
    return this.inTurn(run, async () => {
      wanted()
      const { host } = this.deps
      const { no, isNew } = await host.boxOpen(run)
      if (no) return no
      // Should it stop here, whoever comes next puts them there.
      if (isNew) {
        for (const [path, text] of Object.entries(await this.deps.jobFiles(run)))
          await sure(() => host.boxPut(run, posix.join(work, path), streamOf(text)), wanted)
        await sure(() => host.boxFilled(run), wanted)
      }
      return null
    })
  }

  private async wait(
    run: string,
    name: string,
    { out, err, ms, keep }: Readonly<Record<string, unknown>>,
  ): Promise<Heard> {
    const { host } = this.deps
    if (Date.now() - (this.told.get(run) ?? 0) > staysMs) {
      this.told.set(run, Date.now())
      // One that doesn't hear it is over, or begun anew just now, and is told again soon.
      void host.boxStays(run).catch(() => this.told.delete(run))
    }
    const heard = await this.hearing.wait(run, name, count(out), count(err), count(ms))
    if (heard.over?.code !== 0 || heard.over.why !== undefined) return heard
    // Said to have ended once what it leaves is kept: cut off in between, it is kept again.
    await this.kept(run, paths(keep, "keep"))
    return heard
  }

  /** The files at these paths, and in these folders. */
  private async wanted(all: ReadonlyArray<string>): Promise<FileRow[]> {
    const found = new Map<string, FileRow>()
    for (const path of all) {
      const file = await this.deps.files.file(path)
      const here = file ? [file] : await this.deps.files.under(path)
      if (here.length === 0) throw new Failed(`there is no ${path}`)
      for (const one of here) found.set(one.path, one)
    }
    const files = [...found.values()]
    tooMuch(files, "files")
    return files
  }
  private reading(row: FileRow): ReadableStream<Uint8Array> {
    const { files } = this.deps
    let n = 0
    return new ReadableStream<Uint8Array>({
      type: "bytes",
      pull: async (into: ReadableByteStreamController) => {
        if (n * partSize >= row.size) {
          into.close()
          // Whoever reads into a place of their own is told as well.
          ;(into as unknown as { byobRequest?: { respond(n: number): void } }).byobRequest?.respond(
            0,
          )
          return
        }
        into.enqueue(new Uint8Array(await files.part(row, n++)))
      },
    } as unknown as UnderlyingDefaultSource<Uint8Array>)
  }
  /** Check all the requested files together before publishing even the first one. */
  private async kept(run: string, paths: string[]): Promise<void> {
    const { files, host } = this.deps
    const found = new Map<string, BoxFile>()
    for (const path of new Set(paths)) {
      const left = await sure(async () => filesIn(await host.boxFiles(run, path, mostFiles)))
      if (left.length === 0) throw new Failed(`it left no ${path}`)
      tooMuch(left, "keep")
      for (const one of left) {
        // Nothing is kept outside the path the script asked for.
        const at = posix.normalize(one.path)
        if (at !== path && !at.startsWith(`${path}/`)) throw new Failed(`it left no ${path}`)
        if (one.size > limits.file)
          throw new NoRoom(`a file here is at most ${limits.file >> 20} MB: ${at}`)
        found.set(at, one)
      }
      tooMuch([...found.values()], "keep")
    }
    for (const [at, one] of found) {
      const aside = await files.stage()
      try {
        let size = 0
        let piece = new Uint8Array(partSize)
        let filled = 0
        const put = async () => {
          if (filled === 0) return
          await files.patch(aside, size, piece.slice(0, filled))
          size += filled
          filled = 0
          piece = new Uint8Array(partSize)
        }
        for await (const more of await host.boxGet(run, one))
          for (let from = 0; from < more.length;) {
            const part = more.subarray(from, from + partSize - filled)
            piece.set(part, filled)
            filled += part.length
            from += part.length
            if (size + filled > one.size) throw new Failed(`${at} grew while it was kept`)
            if (filled === partSize) await put()
          }
        await put()
        if (size !== one.size) throw new Failed(`${at} could not be read whole`)
        await files.replace(aside, at)
      } catch (error) {
        await files.remove(aside).catch(() => undefined)
        const { code } = error as { code?: string }
        if (code === "EISDIR") throw new Failed(`${at} is a folder in ${home}`)
        if (code === "ENOTDIR" || code === "EINVAL") throw new Failed(`${at} can't be kept`)
        throw error
      }
    }
  }

  /**
   * A part of a run ended: its container goes, and the run may have another later, or with `whole` it is
   * over. By the guard's books: this machine may be another than the one that began it.
   */
  async over(run: string, whole: boolean): Promise<void> {
    const { host } = this.deps
    this.hearing.end(run)
    this.told.delete(run)
    await host.boxEnd(run, whole)
    // And what was just beginning, before the next part of the run begins anything.
    if (this.turns.has(run))
      await this.inTurn(run, () => {
        this.hearing.end(run)
        return host.boxEnd(run, whole)
      })
  }
  /** What a machine that fell had not kept whole. */
  async tidy(): Promise<void> {
    await this.deps.files.discardStaged()
  }
}

/** A text as a stream of bytes, which passes other isolates without being held there. */
const streamOf = (text: string): ReadableStream<Uint8Array> => new Response(text).body!
/** The files that the container's tool lists; it is anybody's word. */
async function filesIn(from: ReadableStream<Uint8Array>): Promise<BoxFile[]> {
  let all = ""
  const text = new TextDecoder()
  for await (const piece of from) {
    all += text.decode(piece, { stream: true })
    if (all.length > mostList) throw new Failed("it left more files than can be listed")
  }
  let said: unknown
  try {
    said = JSON.parse(all)
  } catch {
    throw new Error("the container did not say which files it has")
  }
  return Array.isArray(said)
    ? said.flatMap((one: unknown) => {
        const { path, size } = one as { path?: unknown; size?: unknown }
        return typeof path === "string" && Number.isSafeInteger(size) && (size as number) >= 0
          ? [{ path, size: size as number }]
          : []
      })
    : []
}
const count = (of: unknown): number =>
  typeof of === "number" && Number.isSafeInteger(of) && of >= 0 ? of : 0
const text = (of: unknown): of is string => typeof of === "string" && !of.includes("\0")

function asProgram(
  { argv, cwd, env, stdin }: Readonly<Record<string, unknown>>,
  given: Readonly<Record<string, string>>,
): Program {
  if (!Array.isArray(argv) || argv.length === 0 || !argv.every(text) || argv[0] === "")
    throw new Failed("a program is its name and its arguments, each of them text")
  const own =
    typeof env === "object" && env !== null ? Object.entries(env as Record<string, unknown>) : []
  const program: Program = {
    argv,
    cwd: posix.resolve(work, text(cwd) ? cwd : "."),
    env: Object.fromEntries(
      [...Object.entries(surroundings), ...Object.entries(given), ...own].filter(
        (one): one is [string, string] => text(one[1]) && one[0] !== "" && !/[=\0]/.test(one[0]),
      ),
    ),
    stdin: typeof stdin === "string" ? stdin : null,
  }
  if (JSON.stringify(program).length > mostAsked)
    throw new Failed(
      `what a program is asked with is at most ${mostAsked >> 20} MB: write it to a file in ${home}, and name that in files`,
    )
  return program
}
/** What each has, unless the job says otherwise: where its tools find the certificate of net.ts, above all. */
const bundle = "/etc/ssl/certs/ca-certificates.crt"
const surroundings: Readonly<Record<string, string>> = {
  PATH: "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
  HOME: "/root",
  LANG: "C.UTF-8",
  SSL_CERT_FILE: bundle,
  REQUESTS_CA_BUNDLE: bundle,
  CURL_CA_BUNDLE: bundle,
  PIP_CERT: bundle,
  GIT_SSL_CAINFO: bundle,
  NODE_EXTRA_CA_CERTS: bundle,
}

function paths(of: unknown, name: string): string[] {
  if (of === undefined || of === null) return []
  if (!Array.isArray(of) || !of.every(text)) throw new Failed(`${name} is a list of paths`)
  return of.map((one) => {
    const path = posix.normalize(one).replace(/(?<=.)\/$/, "")
    if (!path.startsWith(`${home}/`))
      throw new Failed(`${name}: a file that is brought or kept is in ${home}, and ${one} isn't`)
    return path
  })
}
function tooMuch(files: ReadonlyArray<{ readonly size: number }>, name: string): void {
  if (files.length > mostFiles) throw new Failed(`${name} are at most ${mostFiles} for one program`)
  if (files.reduce((sum, { size }) => sum + size, 0) > mostBytes)
    throw new Failed(`${name} are at most ${mostBytes >> 20} MB together for one program`)
}
