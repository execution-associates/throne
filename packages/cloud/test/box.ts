// A container's stand-in, for the tests that run where there is no Docker: what Cloudflare gives an
// object of its container, over a folder in memory, in which a few programs of the test's own do what
// their names say. It answers the calls of the image's own tool (container/program) as that does.
// A real one, with the image that is deployed, is container.test.ts.
import { Box as Real } from "../src/box/box.ts"
import { BoxNet as RealNet } from "../src/box/net.ts"
import { reached } from "./reached.ts"

type Program = { out: string; err: string; over?: { code: number; why?: string }; end: () => void }
interface Asked {
  argv: string[]
  cwd: string
  env: Record<string, string>
  stdin: string | null
  most: number
}
const text = new TextDecoder()
const bytes = new TextEncoder()
const wait = (ms: number) => new Promise<void>((done) => setTimeout(done, ms))
const read = (from: ReadableStream<Uint8Array> | undefined) =>
  from ? new Response(from).arrayBuffer().then((all) => new Uint8Array(all)) : new Uint8Array()

/** What a test has them do: how long one takes to begin, how often ending one fails, and one that is gone without a word. */
export const how = {
  beginMs: 0,
  loseOpenReply: false,
  failsToEnd: 0,
  vanish: false,
  hollow: false,
  begun: 0,
  replacement: 0,
}

class Stand implements Container {
  private there = false
  get running(): boolean {
    if (how.vanish) this.there = false
    return this.there
  }
  readonly images = { box: "an-image" }
  private files = new Map<string, Uint8Array>()
  private programs = new Map<string, Program>()
  private ends = Promise.withResolvers<void>()
  private net: { fetch(request: Request): Promise<Response> } | undefined
  /** How it was started, for a program that says it. */
  private how: object = {}

  start(options: Parameters<Container["start"]>[0]): void {
    if (this.running) throw new Error("it runs already")
    this.there = true
    how.begun++
    this.how = options
    this.files = new Map()
    this.programs = new Map()
    this.ends = Promise.withResolvers()
  }
  monitor(): Promise<void> {
    return this.ends.promise
  }
  async destroy(): Promise<void> {
    if (how.failsToEnd > 0) {
      how.failsToEnd--
      throw new Error("the test had it stay")
    }
    this.there = false
    for (const one of this.programs.values()) one.end()
    this.ends.resolve()
  }
  async setInactivityTimeout(): Promise<void> {}
  async interceptAllOutboundHttp(by: unknown): Promise<void> {
    this.net = by as typeof this.net
  }
  async interceptOutboundHttps(): Promise<void> {}

  async exec(argv: string[], { stdin }: Parameters<Container["exec"]>[1]): Promise<ExecProcess> {
    if (!this.running) throw new Error("exec() requires a running container.")
    const [, op, ...given] = argv as [string, string, ...string[]]
    if (op === "follow") return this.follow(given[0]!, Number(given[1]), Number(given[2]))
    if (op === "files" && given[0] === "/work") await wait(how.beginMs)
    let code = 0
    let out: Uint8Array = new Uint8Array()
    let err = ""
    try {
      out = (await this.tool(op, given, await read(stdin))) ?? out
    } catch (error) {
      code = 1
      err = String(error)
    }
    return {
      stdout: new Response(out as Uint8Array<ArrayBuffer>).body!,
      stderr: new Response(err).body!,
      exitCode: Promise.resolve(code),
    }
  }
  private async tool(op: string, given: string[], input: Uint8Array): Promise<Uint8Array | void> {
    const [name = "", more = ""] = given
    if (op === "put") return void this.files.set(name, input)
    if (op === "get") {
      const file = this.files.get(name)
      if (!file) throw new Error("no such file")
      return file.slice(0, Number(more))
    }
    if (op === "files")
      return bytes.encode(
        JSON.stringify(
          [...this.files]
            .filter(([path]) => path === name || path.startsWith(`${name}/`))
            .map(([path, { length }]) => ({ path, size: length }))
            .slice(0, Number(more) + 1),
        ),
      )
    if (op === "kill") return this.programs.get(name)?.end()
    if (op === "forget") return void this.programs.delete(name)
    if (op !== "start") throw new Error(`no such call: ${op}`)
    if (this.programs.has(name)) return
    const asked = JSON.parse(text.decode(input)) as Asked
    const one: Program = { out: "", err: "", end: () => (one.over ??= { code: 137 }) }
    this.programs.set(name, one)
    void this.does(asked, one)
      .then((code) => (one.over ??= { code }))
      .catch((error: unknown) => (one.over ??= { code: 127, why: String(error) }))
  }
  private follow(name: string, out: number, err: number): ExecProcess {
    const one = this.programs.get(name)!
    const at = { out, err }
    const piece = (kind: string, what: Uint8Array) => {
      const all = new Uint8Array(5 + what.length)
      all[0] = kind.charCodeAt(0)
      new DataView(all.buffer).setUint32(1, what.length)
      all.set(what, 5)
      return all
    }
    const stdout = new ReadableStream<Uint8Array>({
      pull: async (into) => {
        // Its tool was put aside for one that says nothing, without end.
        if (how.hollow) {
          const none = new Uint8Array(5 * 13_000)
          for (let n = 0; n < none.length; n += 5) none[n] = 46
          return into.enqueue(none)
        }
        for (;;) {
          const over = one.over
          let more = false
          for (const [way, kind] of [
            ["out", "o"],
            ["err", "e"],
          ] as const) {
            const said = bytes.encode(one[way]).subarray(at[way], at[way] + 65_536)
            if (said.length === 0) continue
            at[way] += said.length
            // In two pieces that part where it may be in the middle of a letter.
            const all = piece(kind, said)
            into.enqueue(all.slice(0, 7))
            into.enqueue(all.slice(7))
            more = true
          }
          if (more) return
          if (over) {
            into.enqueue(piece("x", bytes.encode(JSON.stringify(over))))
            return into.close()
          }
          await wait(20)
        }
      },
    })
    return { stdout, stderr: new Response("").body!, exitCode: Promise.resolve(0) }
  }

  /** The programs that there are. */
  private async does({ argv, cwd, env, stdin, most }: Asked, to: Program): Promise<number> {
    const [name, first = "", second = "", third = ""] = argv
    const at = (path: string) => (path.startsWith("/") ? path : `${cwd}/${path}`)
    switch (name) {
      case "echo":
        to.out += `${argv.slice(1).join(" ")}\n`
        return 0
      case "cat": {
        if (first === "") return ((to.out += stdin ?? ""), 0)
        const file = this.files.get(at(first))
        if (!file) return ((to.err += `cat: ${first}: No such file\n`), 1)
        to.out += text.decode(file)
        return 0
      }
      case "write":
        this.files.set(at(first), bytes.encode(second))
        return 0
      case "lots":
        for (let i = 0; i < Number(second); i++) this.files.set(`${first}/${i}`, new Uint8Array())
        return 0
      case "big":
        this.files.set(at(first), new Uint8Array(Number(second)).fill(7))
        return 0
      case "env":
        to.out += JSON.stringify(first === "" ? env : (env[first] ?? null))
        return 0
      case "how":
        to.out += JSON.stringify({ ...this.how, cwd })
        return 0
      case "fail":
        to.err += second
        return Number(first)
      case "count": {
        // Says how often it was begun in this container.
        const n = Number(text.decode(this.files.get("/count") ?? bytes.encode("0"))) + 1
        this.files.set("/count", bytes.encode(String(n)))
        if (second && n === 1) return 1
        if (second) this.files.set(second, bytes.encode("edited"))
        to.out += `begun ${n}\n`
        await wait(Number(first))
        to.out += "done\n"
        return 0
      }
      case "say":
        // So many characters, by the number of the line that each is on.
        for (let n = 0; to.out.length < Number(first); n++) to.out += `${n} low tide ⚓\n`
        return 0
      case "add": {
        const had = this.files.get(at(first))
        this.files.set(at(first), bytes.encode(`${had ? text.decode(had) : ""}x`))
        await wait(Number(second))
        return 0
      }
      case "ask": {
        // Asks for it so many times, whatever it is answered.
        let last = 0
        for (let n = 0; n < Number(second) && this.running; n++) {
          const got = await this.net!.fetch(new Request(first))
          // Read to its end: what nobody takes may be given back, and then it was not carried.
          await got.arrayBuffer().catch(() => undefined)
          last = got.status
        }
        to.out += last
        await wait(20_000)
        return 0
      }
      case "many": {
        // Asks for so many at once, and says how much came of all of them, byte by byte.
        const each = await Promise.all(
          Array.from({ length: Number(second) }, async () => {
            const got = await this.net!.fetch(new Request(first))
            const all = new Uint8Array(await got.arrayBuffer())
            return all.every((byte) => byte === 7) ? all.length : -1
          }),
        )
        to.out += each.reduce((sum, one) => sum + one, 0)
        return 0
      }
      case "flood-web": {
        // Asks for so many at once, gives each up after so long where that is said, and says what became of them.
        const became = await Promise.all(
          Array.from({ length: Number(second) }, async () => {
            try {
              const got = await this.net!.fetch(
                new Request(first, third ? { signal: AbortSignal.timeout(Number(third)) } : {}),
              )
              await got.arrayBuffer()
              return String(got.status)
            } catch {
              return "broke"
            }
          }),
        )
        const tally: Record<string, number> = {}
        for (const one of became) tally[one] = (tally[one] ?? 0) + 1
        to.out += JSON.stringify(tally)
        return 0
      }
      case "break": {
        // Asks for something large, and leaves after the first of it.
        const from = (await this.net!.fetch(new Request(first))).body!.getReader()
        await from.read()
        await from.cancel().catch(() => undefined)
        return 0
      }
      case "flood":
        while (this.running && !to.over && to.out.length < most) to.out += "x".repeat(65_536)
        to.over = { code: 137, why: "it said more than 2 MB: have it write that to a file" }
        return 137
      case "crash":
        this.there = false
        this.ends.reject(new Error("exit code 137"))
        return 137
      case "fetch": {
        const got = await this.net!.fetch(
          new Request(first, second === "" ? {} : { method: "POST", body: second }),
        )
        to.out += `${got.status} ${got.headers.get("location") ?? (await got.text()).slice(0, 400)}`
        return 0
      }
      default:
        throw new Error(`${name}: No such file or directory`)
    }
  }
}

/** By the objects' ids: a container goes on when its object is begun anew. */
const stands = new Map<string, Stand>()
export class StandBox extends Real {
  override async open(...args: Parameters<Real["open"]>) {
    const result = await super.open(...args)
    if (how.loseOpenReply) {
      how.loseOpenReply = false
      throw new Error("the reply was lost after startup")
    }
    return result
  }
  override async start(...args: Parameters<Real["start"]>) {
    if (!how.replacement) return super.start(...args)
    // The transport delivers a replacement but drops its first reply.
    args[2] = true
    const result = await super.start(...args)
    if (--how.replacement) throw new Error("lost start reply")
    return result
  }
  fall(): void {
    this.ctx.abort("the test had it fall")
  }
  protected override get container(): Container {
    const id = this.ctx.id.toString()
    if (!stands.has(id)) stands.set(id, new Stand())
    return stands.get(id)!
  }
}
export class BoxNet extends RealNet {
  protected override async addresses(host: string): Promise<string[]> {
    return (
      {
        "inside.example": ["10.0.0.7"],
        "both.example": ["93.184.216.34", "fd00::11"],
        "nowhere.example": [],
      }[host] ?? ["93.184.216.34", "2606:2800:220:1::1"]
    )
  }
  protected override out(url: URL, init: RequestInit): Promise<Response> {
    return reached(url, init, this.env as never)
  }
}
