// What the programs of a run say (container/program, `follow`). It is heard in their own account's
// isolate, and passes the Worker that all accounts share as a stream that nobody there reads: whatever
// a container says, it takes memory of nobody else. Here it is held by the piece. The rest stays in the
// container until this was asked for, so that one that says much waits, and nothing piles up.
import type { Heard } from "./box.ts"

/** What a program may say, on each of its two ways, before it is ended for it. */
export const mostSaid = 2_000_000
/** How much of that is held, on each, until it is asked for. */
const mostHeld = 200_000
/** The largest piece that the container's tool sends. */
const mostPiece = 1 << 16
/** All that the programs of a run may say, whatever it is; and what each piece counts at least. */
const mostHeard = 256_000_000
const leastHeard = 64
/** How often one that doesn't answer is asked again, each time after a longer pause: a quarter of a minute in all. */
const mostTries = 6
const again = "The container that it ran in stopped answering, and was ended."
const tooMuch = "The programs of this run have said more to throne than they may, and were ended."

/** What is held of one way of a program's: from the character `from` on. Nobody asks for one before `want` any more. */
interface Way {
  text: string
  from: number
  want: number
}
/** One program that is listened to. */
export interface Listened {
  readonly out: Way
  readonly err: Way
  /** Who started it, or found it again. */
  turn: string
  over?: { readonly code: number; readonly why?: string }
  /** Woken as there is more, and as there is room for more. */
  more: ReturnType<typeof Promise.withResolvers<void>>
  room: ReturnType<typeof Promise.withResolvers<void>>
  /** Its end was told, and what it said is held no more: who asks again has it read again. */
  told?: true
  /** It is listened to no more. */
  left?: true
}
const listened = (turn: string): Listened => ({
  out: { text: "", from: 0, want: 0 },
  err: { text: "", from: 0, want: 0 },
  turn,
  more: Promise.withResolvers(),
  room: Promise.withResolvers(),
})
/** Holds no more of it than is still asked for. */
const drop = (way: Way): void => {
  const n = Math.min(way.want - way.from, way.text.length)
  if (n <= 0) return
  way.text = way.text.slice(n)
  way.from += n
}
const leave = (one: Listened): void => {
  one.left = true
  one.more.resolve()
  one.room.resolve()
}

export interface HearingDeps {
  /** What a program says from so many bytes of each way on. */
  readonly follow: (
    run: string,
    id: string,
    out: number,
    err: number,
  ) => Promise<ReadableStream<Uint8Array>>
  /** Why the run's container is over; null while it is there. */
  readonly why: (run: string) => Promise<string | null>
  /** Ends it, for this reason. */
  readonly fail: (run: string, why: string) => Promise<void>
}

export class Hearing {
  /** By the run and the program's id. */
  private readonly programs = new Map<string, Map<string, Listened>>()
  /** What a run's programs have said in all. */
  private readonly said = new Map<string, number>()
  constructor(private readonly deps: HearingDeps) {}

  one(run: string, id: string): Listened | undefined {
    return this.programs.get(run)?.get(id)
  }
  /** How many of a run's go on. */
  going(run: string): number {
    return [...(this.programs.get(run)?.values() ?? [])].filter((one) => !one.over).length
  }
  private put(run: string, id: string, one: Listened): Listened {
    const before = this.one(run, id)
    if (before) leave(before)
    if (!this.programs.has(run)) this.programs.set(run, new Map())
    this.programs.get(run)!.set(id, one)
    return one
  }
  /** It is there, and is listened to from its beginning. */
  began(run: string, id: string, turn: string): void {
    void this.listen(run, id, this.put(run, id, listened(turn)))
  }
  /** It is over before anything was heard of it. */
  failed(run: string, id: string, turn: string, over: NonNullable<Listened["over"]>): void {
    this.put(run, id, { ...listened(turn), over })
  }
  /** Nothing of this run is listened to any more. */
  end(run: string): void {
    for (const one of this.programs.get(run)?.values() ?? []) {
      one.over ??= { code: 137, why: "It was ended with its run." }
      leave(one)
    }
    this.programs.delete(run)
    this.said.delete(run)
  }

  private hears(run: string, bytes: number): void {
    const all = (this.said.get(run) ?? 0) + Math.max(bytes, leastHeard)
    this.said.set(run, all)
    if (all > mostHeard) throw new Failing(tooMuch)
  }
  private async listen(run: string, id: string, into: Listened): Promise<void> {
    const text = { out: new TextDecoder(), err: new TextDecoder() }
    const at = { out: 0, err: 0 }
    const goes = () => !into.left && !into.over
    let fails: string | undefined
    for (let tries = 0; tries < mostTries && goes() && fails === undefined; tries++) {
      try {
        const said = await this.deps.follow(run, id, at.out, at.err)
        for await (const { kind, what } of pieces(said, (n) => this.hears(run, n))) {
          tries = 0
          if (!goes()) return
          if (kind === "x") {
            const { code, why } = JSON.parse(new TextDecoder().decode(what)) as {
              code?: unknown
              why?: unknown
            }
            const how = typeof code === "number" ? code : 1
            // Killed with all of its container, as may be: then the reason is that one's.
            const because =
              typeof why === "string"
                ? why.slice(0, 1000)
                : how === 137
                  ? await this.deps.why(run).catch(() => null)
                  : null
            into.over ??= { code: how, ...(because === null ? {} : { why: because }) }
            into.more.resolve()
            return
          }
          if (kind !== "o" && kind !== "e") continue
          const way = kind === "o" ? "out" : "err"
          at[way] += what.length
          // Its own keeper stops at this; what is there is root, and may have put another in its place.
          if (at[way] > mostSaid + mostPiece) throw new Failing(tooMuch)
          into[way].text += text[way].decode(what, { stream: true })
          drop(into[way])
          into.more.resolve()
          while (into[way].text.length >= mostHeld && goes()) {
            into.room = Promise.withResolvers()
            await into.room.promise
          }
        }
      } catch (error) {
        if (error instanceof Failing) fails = error.message
        else console.error("a program was not heard:", String(error))
      }
      if (!goes()) return
      // It broke off as its container went, or there is one still, and it is heard on from here.
      const why = fails === undefined ? await this.deps.why(run).catch(() => null) : null
      if (why !== null) {
        into.over = { code: 137, why }
        into.more.resolve()
        return
      }
      if (fails === undefined)
        await new Promise((done) => setTimeout(done, Math.min(500 * 2 ** tries, 8000)))
    }
    if (!goes()) return
    // Nothing starts in it any more: too many processes, no memory, no disk. It is of no use.
    fails ??= again
    await this.deps
      .fail(run, fails)
      .catch((error: unknown) => console.error("a container was not ended:", String(error)))
    into.over ??= { code: 137, why: fails }
    into.more.resolve()
  }

  /** What it has said since so many characters of each: as soon as it is over or there is much, or after `ms`. */
  async wait(run: string, id: string, out: number, err: number, ms: number): Promise<Heard> {
    let one = this.one(run, id)
    if (one && !one.left && (one.told || out < one.out.from || err < one.err.from)) {
      const { turn } = one
      one = this.put(run, id, listened(turn))
      void this.listen(run, id, one)
    }
    if (!one)
      return {
        out: "",
        err: "",
        over: { code: 137, why: "The container that it ran in is gone, and it with it." },
      }
    one.out.want = Math.max(one.out.want, out)
    one.err.want = Math.max(one.err.want, err)
    drop(one.out)
    drop(one.err)
    one.room.resolve()
    const late = Date.now() + Math.min(Math.max(ms, 0), 50_000)
    while (
      !one.over &&
      !one.left &&
      one.out.text.length < mostHeld &&
      one.err.text.length < mostHeld &&
      Date.now() < late
    ) {
      one.more = Promise.withResolvers()
      let timer: ReturnType<typeof setTimeout> | undefined
      await Promise.race([
        one.more.promise,
        new Promise<void>((done) => void (timer = setTimeout(done, late - Date.now()))),
      ])
      clearTimeout(timer)
    }
    const answer: Heard = {
      out: one.out.text,
      err: one.err.text,
      ...(one.over ? { over: one.over } : {}),
    }
    if (one.over) {
      one.told = true
      for (const way of [one.out, one.err]) way.text = ""
    }
    return answer
  }
}
class Failing extends Error {}

/** What `program follow` says, piece by piece: a letter, four bytes of length, and so many bytes. */
export async function* pieces(
  from: AsyncIterable<Uint8Array>,
  /** Told of all that comes, also of pieces with nothing in them. */
  hears: (bytes: number) => void = () => {},
): AsyncGenerator<{ kind: string; what: Uint8Array }> {
  let left = new Uint8Array()
  for await (const more of from) {
    const all = new Uint8Array(left.length + more.length)
    all.set(left)
    all.set(more, left.length)
    let at = 0
    while (all.length - at >= 5) {
      const size = new DataView(all.buffer, at + 1).getUint32(0)
      if (size > mostPiece) throw new Error("the container answers nonsense")
      if (all.length - at - 5 < size) break
      hears(5 + size)
      yield {
        kind: String.fromCharCode(all[at]!),
        what: all.subarray(at + 5, at + 5 + size),
      }
      at += 5 + size
    }
    left = all.slice(at)
  }
}
