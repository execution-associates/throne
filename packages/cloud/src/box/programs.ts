// What a job's script asks for its programs (`Command`, jobs/part.ts), between the script and the run's
// container (box.ts): the files that a program needs are looked for before a container is begun, what
// it leaves is kept in the machine's files, and a run waits here for a place among those that have one.
import { posix } from "node:path"
import { type FileRow, type FileStore, home, limits, NoRoom, partSize } from "../files/store.ts"
import type { Host } from "../jobs/host.ts"
import type { Heard, Program } from "./box.ts"

/** The machine's own way to its containers, which it can name by a run alone. */
export type BoxHost = Pick<
  Host,
  "boxOpen" | "boxPut" | "boxStart" | "boxWait" | "boxKill" | "boxFiles" | "boxGet" | "boxEnd"
>
/** All the files that one program is given, or leaves, together. */
const mostBytes = 256 << 20
const mostFiles = 1000
/** All that it is asked by: its arguments, its variables and its input. */
const mostAsked = 4 << 20
/** How often it is asked whether there is a place now. */
const placeMs = 3000
/** The run's own folder in its container, where the job's files are. */
const work = "/work"
const id = /^[\w-]{1,64}$/

/** The pauses before it is asked again. */
const againMs = [300, 1000, 3000, 6000]
/**
 * What the container's object answers. It is begun anew now and then, as at each deploy, and what it was
 * asked then fails, while the container and its programs go on. All that is asked of it is the same when
 * it is asked twice, so it is asked again.
 */
async function sure<A>(ask: () => Promise<A>): Promise<A> {
  for (const pause of againMs)
    try {
      return await ask()
    } catch {
      await new Promise((done) => setTimeout(done, pause))
    }
  return ask()
}

/** Said to the script as the program's own failure, and not as throne's. */
class Failed extends Error {}

export interface ProgramsDeps {
  readonly host: BoxHost
  readonly files: FileStore
  /** The files that a run's job is written in, by their names. */
  readonly jobFiles: (run: string) => Promise<Readonly<Record<string, string>>>
}

export class Programs {
  /** The runs that had a container since this machine began: of others there is nothing to end. */
  private readonly had = new Set<string>()
  /** Begun one after the other for each run, or two programs would each begin its container. */
  private readonly beginning = new Map<string, Promise<void>>()
  constructor(private readonly deps: ProgramsDeps) {}

  /** One call of a script's; what it answers is JSON. `given`: the variables that the run has. */
  async ask(
    run: string,
    op: string,
    body: Readonly<Record<string, unknown>>,
    given: Readonly<Record<string, string>>,
  ): Promise<unknown> {
    if (typeof body.id !== "string" || !id.test(body.id)) throw new Error("a program has an id")
    switch (op) {
      case "start":
        return this.failing(() => this.start(run, body.id as string, body, given))
      case "wait":
        return this.failing(() => this.wait(run, body.id as string, body))
      case "kill":
        await this.deps.host.boxKill(run, body.id)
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
    body: Readonly<Record<string, unknown>>,
    given: Readonly<Record<string, string>>,
  ): Promise<{ waits: true; why: string } | { begun: true }> {
    const program = asProgram(body, given)
    // Before a container is begun for it, which costs time and money.
    const files = await this.wanted(paths(body.files, "files"))
    paths(body.keep, "keep")
    let no = await this.opened(run)
    // Asked again here for a while, and by the script after: neither is counted as its own time.
    for (let n = 0; no?.soon && n < 8; n++) {
      await new Promise((done) => setTimeout(done, placeMs))
      no = await this.opened(run)
    }
    if (no) {
      if (no.soon) return { waits: true, why: no.why }
      throw new Failed(no.why)
    }
    const { host } = this.deps
    for (const file of files) await sure(() => host.boxPut(run, file.path, this.reading(file)))
    await sure(() => host.boxStart(run, name, program))
    return { begun: true }
  }
  private async opened(run: string) {
    // Whoever comes meanwhile waits until the job's files are there.
    for (let other; (other = this.beginning.get(run));) await other
    const done = Promise.withResolvers<void>()
    this.beginning.set(run, done.promise)
    try {
      this.had.add(run)
      const { no, isNew } = await this.deps.host.boxOpen(run)
      if (no || !isNew) return no
      try {
        for (const [path, text] of Object.entries(await this.deps.jobFiles(run)))
          await sure(() => this.deps.host.boxPut(run, posix.join(work, path), text))
      } catch (error) {
        await this.deps.host.boxEnd(run, true)
        throw error
      }
      return null
    } finally {
      this.beginning.delete(run)
      done.resolve()
    }
  }

  private async wait(
    run: string,
    name: string,
    { out, err, ms, keep }: Readonly<Record<string, unknown>>,
  ): Promise<Heard> {
    const { host } = this.deps
    const heard = await sure(() => host.boxWait(run, name, count(out), count(err), count(ms)))
    if (heard.over?.code !== 0 || heard.over.why !== undefined) return heard
    // Said to have ended once what it leaves is kept: cut off in between, it is kept again.
    for (const path of paths(keep, "keep")) await this.kept(run, path)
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
  /** Keeps what a program left at this path, a piece at a time, and only once it is all there. */
  private async kept(run: string, path: string): Promise<void> {
    const { files, host } = this.deps
    const left = await sure(() => host.boxFiles(run, path, mostFiles))
    if (left.length === 0) throw new Failed(`it left no ${path}`)
    tooMuch(left, "keep")
    for (const one of left) {
      // It is said from the container: nothing is kept that is not where it was asked for.
      const at = posix.normalize(one.path)
      if (at !== path && !at.startsWith(`${path}/`)) throw new Failed(`it left no ${path}`)
      if (one.size > limits.file)
        throw new NoRoom(`a file here is at most ${limits.file >> 20} MB: ${at}`)
      const aside = `${home}/.throne-keep/${crypto.randomUUID()}`
      try {
        await files.write(aside, new Uint8Array())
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

  /** A part of a run ended: its container goes, and with `waits` it may have another later. */
  async over(run: string, waits: boolean): Promise<void> {
    if (!this.had.has(run)) return
    this.had.delete(run)
    await this.deps.host.boxEnd(run, waits)
  }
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
