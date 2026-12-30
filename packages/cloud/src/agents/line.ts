// The line before the models. A machine asks a few things of them at a time; a provider takes so many
// of all the machines together, and turns away what is more with a word that it is busy. That is no
// answer: whoever was turned away waits, longer each time and by chance a little more or less, so that
// those who were turned away together don't come back together.
//
// Who comes first is what somebody waits for: an agent that the person wrote to, then one that goes on
// by itself, and last what nobody watches, a rule's question and the summing up of a conversation.

export type Rank = "person" | "alone" | "aside"
const order: Readonly<Record<Rank, number>> = { person: 0, alone: 1, aside: 2 }
/** In milliseconds: the first pause, the longest, and how long it is tried in all. */
const pauses: Readonly<Record<Rank, { first: number; most: number; all: number }>> = {
  person: { first: 1000, most: 15_000, all: 10 * 60_000 },
  alone: { first: 3000, most: 45_000, all: 30 * 60_000 },
  aside: { first: 5000, most: 60_000, all: 30 * 60_000 },
}
/** Answers under way at one time, and how many of them may be of what nobody watches. */
const most = { all: 6, aside: 2 }
/** Characters on their way at one time: past it the next one waits, as the 128 MB are shared. */
const mostUnderWay = 6_000_000

/** The provider has no room now. */
export const isBusy = (status: number): boolean =>
  status === 429 || status === 503 || status === 529
export const busyWords =
  "The models are busy, and there was no answer after trying for a while. Nothing is lost: write again to go on."

export interface Place {
  /** It is sent: only its answer is still to come. */
  light(): void
  leave(): void
}
/** How often, and since when, one request was turned away. */
export interface Turned {
  times: number
  since: number
}

const until = (stop: AbortSignal | undefined, work: Promise<unknown>): Promise<boolean> => {
  if (stop?.aborted) return Promise.resolve(false)
  const { promise, resolve } = Promise.withResolvers<boolean>()
  const quit = () => resolve(false)
  stop?.addEventListener("abort", quit)
  void work.then(() => resolve(true))
  return promise.finally(() => stop?.removeEventListener("abort", quit))
}

export class Line {
  private readonly under = { person: 0, alone: 0, aside: 0 }
  /** Those in line, and those that pause: who comes after them holds back meanwhile. */
  private readonly before: Array<{ rank: Rank }> = []
  private size = 0
  private queue: Array<() => void> = []
  /** At most so many at a time just now: fewer as the provider turns some away, more as it answers. */
  private room = most.all

  constructor(
    private readonly now: () => number = Date.now,
    private readonly chance: () => number = Math.random,
  ) {}

  private get asking(): number {
    return this.under.person + this.under.alone + this.under.aside
  }
  private mayGo(one: { rank: Rank }, size: number): boolean {
    if (this.asking >= Math.floor(this.room)) return false
    if (one.rank === "aside" && this.under.aside >= most.aside) return false
    if (this.size > 0 && this.size + size > mostUnderWay) return false
    return !this.before.some((other) => order[other.rank] < order[one.rank])
  }
  private wake(): void {
    const waiting = this.queue
    this.queue = []
    for (const go of waiting) go()
  }
  private out(one: { rank: Rank }): void {
    this.before.splice(this.before.indexOf(one), 1)
    this.wake()
  }

  /** A place for a request of so many characters; none once it is stopped. */
  async place(rank: Rank, size: number, stop?: AbortSignal): Promise<Place | undefined> {
    const one = { rank }
    this.before.push(one)
    try {
      while (!this.mayGo(one, size))
        if (!(await until(stop, new Promise<void>((go) => this.queue.push(go))))) return undefined
      if (stop?.aborted) return undefined
      this.under[rank]++
      this.size += size
    } finally {
      this.out(one)
    }
    let weighs = size
    let left = false
    const light = () => {
      this.size -= weighs
      weighs = 0
      this.wake()
    }
    return {
      light,
      leave: () => {
        if (left) return
        left = true
        this.under[rank]--
        light()
      },
    }
  }

  /** It was answered: there is room again. */
  answered(): void {
    this.room = Math.min(most.all, this.room + 0.5)
    this.wake()
  }

  /** It was turned away: waits until it may be tried again, and answers false once it no longer may. */
  async pause(rank: Rank, turned: Turned, after?: number, stop?: AbortSignal): Promise<boolean> {
    const { first, most: longest, all } = pauses[rank]
    this.room = Math.max(1, Math.min(this.room, this.asking + 1) / 2)
    const about = Math.min(longest, first * 2 ** turned.times++)
    const ms = Math.round((after ?? 0) * 1000 + about * (0.5 + this.chance()))
    if (this.now() + ms - turned.since > all) return false
    const one = { rank }
    this.before.push(one)
    try {
      return await until(stop, new Promise((done) => setTimeout(done, ms)))
    } finally {
      this.out(one)
    }
  }
}
