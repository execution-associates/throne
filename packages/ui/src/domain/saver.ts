// The appearance on its way to throne. A slider says a new one with every step, so of those that wait
// only the newest goes, and one after another: each says what it was before (`was`), and throne changes
// what differs. That is what throne last took from this page, never what the page shows, which may not
// have been saved.

export interface Taken<A> {
  readonly ok: true
  /** What throne has now: another screen may have chosen something meanwhile. */
  readonly now: A
}
export type Answer<A> = Taken<A> | { readonly ok: false; readonly reason: string }

interface Save<A, More> {
  readonly value: A
  readonly more: More
  readonly done: (answer: Answer<A> | undefined) => void
}

export class Saver<A, More = undefined> {
  private base: A | undefined
  /** What throne answered last, where the page may have taken it over since. */
  private offered: A | undefined
  private readonly waiting: Array<Save<A, More> | (() => Promise<void>)> = []
  private going = false

  constructor(
    private readonly send: (value: A, was: A, more: More) => Promise<Answer<A>>,
    private readonly same: (a: A, b: A) => boolean,
  ) {}

  /** The page was given this one: all that waited was of another. */
  read(value: A): void {
    this.base = value
    this.offered = undefined
    for (const one of this.waiting.splice(0)) if (typeof one !== "function") one.done(undefined)
  }

  /** Saves what the page shows now, which showed `from` before; undefined where a newer one went in its place. */
  save(value: A, from: A, more: More): Promise<Answer<A> | undefined> {
    this.base ??= from
    // It is a change of what throne answered, if the page had taken that over.
    if (this.offered !== undefined && this.same(from, this.offered)) this.base = this.offered
    this.offered = undefined
    return new Promise((done) => {
      const last = this.waiting.at(-1)
      if (last !== undefined && typeof last !== "function") {
        this.waiting.pop()
        last.done(undefined)
      }
      this.waiting.push({ value, more, done })
      void this.go()
    })
  }

  /** Something else that comes after all that was saved before it. */
  after<B>(work: () => Promise<B>): Promise<B> {
    return new Promise((done, failed) => {
      this.waiting.push(() => work().then(done, failed))
      void this.go()
    })
  }

  private async go(): Promise<void> {
    if (this.going) return
    this.going = true
    for (let one = this.waiting.shift(); one !== undefined; one = this.waiting.shift()) {
      if (typeof one === "function") {
        await one()
        continue
      }
      const base = this.base!
      const answer = await this.send(one.value, base, one.more).catch(() => ({
        ok: false as const,
        reason: "throne did not answer",
      }))
      // Unless the page was given another meanwhile.
      if (answer.ok && this.base === base) {
        this.base = one.value
        this.offered = answer.now
      }
      one.done(answer)
    }
    this.going = false
  }
}
