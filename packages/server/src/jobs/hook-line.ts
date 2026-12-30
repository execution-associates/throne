// Whose turn it is at a webhook that has its job's own check (hook.ts). A check runs for whoever calls, and
// what is scarce is the time that it computes. So there is one rule, and no count of requests: what checks
// come to that begin no run may take a tenth of the time, and the turn goes to the network whose own have
// cost least. A service that was never refused is before everybody who was, however many they are, and one
// that is let in has its time back. Who was let in lately waits for nobody's time to come back: that was
// used up by others. Refused, or sent twice as services do, they wait like everybody until as much time has
// passed as failed checks need for that.

/** What failed checks of one webhook may take: `perSecond` of each second's milliseconds, `burst` at once. */
const share = { perSecond: 100, burst: 2000 } as const
/** How long somebody waits for their turn: a service gives up after a few seconds, too. */
export const patienceMs = 5000
/** How many may wait at one webhook, and of them from one network. Each may hold a body of 1 MiB. */
const places = { all: 50, network: 10 } as const
/** How long what a network's checks cost is remembered after the last. */
const rememberMs = 10 * 60_000
/** One that takes longer than this to send its body gives way to a newcomer. */
const slowMs = 1000

interface Waiting {
  readonly network: string
  readonly since: number
  /** Undefined while its body is still coming. */
  turn?: (mine: boolean) => void
  readonly gone: () => void
}
export interface Place {
  /** Comes when the place was given to somebody else. */
  readonly gone: Promise<void>
  /** Waits for its turn; false when none came in time. */
  readonly turn: () => Promise<boolean>
  /** Its check took so long. Answers what gives that back, once a run was begun for it. */
  readonly ran: (ms: number) => () => void
  /** It goes, whatever it came to. Said twice it is nothing. */
  readonly leave: () => void
}

export class Line {
  private left: number = share.burst
  private at: number
  private readonly here = new Set<Waiting>()
  /** What each network's failed checks have cost. Below nothing: somebody was let in from there. */
  private readonly owes = new Map<string, { ms: number; at: number }>()
  private busy = false
  private timer: ReturnType<typeof setTimeout> | undefined

  constructor(private readonly now: () => number = Date.now) {
    this.at = now()
  }

  /** `known`: somebody was let in from there lately. Undefined: there is no room. */
  enter(network: string, known: boolean): Place | undefined {
    if (known && this.paid(network)) this.owes.set(network, { ms: -1, at: this.now() })
    const own = [...this.here].filter((one) => one.network === network)
    // Nobody says from where they are: they are not one caller.
    if (network !== "" && own.length >= places.network) return undefined
    if (this.here.size >= places.all && !this.giveWay(network)) return undefined
    const gone = Promise.withResolvers<void>()
    const mine: Waiting = { network, since: this.now(), gone: gone.resolve }
    this.here.add(mine)
    let running = false
    const leave = () => {
      this.here.delete(mine)
      if (!running) return
      running = false
      this.busy = false
      this.next()
    }
    return {
      gone: gone.promise,
      leave,
      turn: () =>
        new Promise<boolean>((done) => {
          if (!this.here.has(mine)) return done(false)
          const late = setTimeout(() => {
            this.here.delete(mine)
            done(false)
          }, patienceMs)
          mine.turn = (got) => {
            clearTimeout(late)
            running = got
            done(got)
          }
          this.next()
        }),
      ran: (ms) => {
        this.left -= ms
        this.owes.delete(network)
        this.owes.set(network, { ms: Math.max(0, this.cost(network)) + ms, at: this.now() })
        if (this.owes.size > 5000) this.owes.delete(this.owes.keys().next().value!)
        leave()
        return () => {
          this.left = Math.min(share.burst, this.left + ms)
          this.owes.set(network, { ms: -1, at: this.now() })
          this.next()
        }
      },
    }
  }

  /** Whether time enough has passed for what a network's checks cost. Only of one that is known: strangers are many. */
  private paid(network: string): boolean {
    const one = this.owes.get(network)
    return !one || one.ms <= ((this.now() - one.at) / 1000) * share.perSecond
  }
  private cost(network: string): number {
    const one = this.owes.get(network)
    if (!one) return 0
    if (this.now() - one.at < rememberMs) return one.ms
    this.owes.delete(network)
    return 0
  }
  /** Makes room for somebody from `network`: whoever's checks have cost most goes, or who is slow to send. */
  private giveWay(network: string): boolean {
    const mine = this.cost(network)
    let last: Waiting | undefined
    for (const one of this.here)
      if (this.cost(one.network) > Math.max(mine, last ? this.cost(last.network) : -Infinity))
        last = one
    last ??= [...this.here].find((one) => !one.turn && this.now() - one.since > slowMs)
    if (!last) return false
    this.here.delete(last)
    last.turn?.(false)
    last.gone()
    return true
  }
  private next(): void {
    if (this.busy) return
    const now = this.now()
    this.left = Math.min(share.burst, this.left + ((now - this.at) / 1000) * share.perSecond)
    this.at = now
    let first: Waiting | undefined
    for (const one of this.here)
      if (one.turn && (!first || this.cost(one.network) < this.cost(first.network))) first = one
    if (!first) return
    if (this.left <= 0 && this.cost(first.network) >= 0) {
      clearTimeout(this.timer)
      this.timer = setTimeout(() => this.next(), (-this.left / share.perSecond) * 1000 + 10)
      return
    }
    this.busy = true
    this.here.delete(first)
    first.turn!(true)
  }
}
