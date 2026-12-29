/**
 * How long to wait before something is told that keeps changing: not at all the first time, and twice
 * as long each time while it goes on, up to `most`. Once it was still for as long as that and `still`
 * more, the next change is a first one again.
 */
export class Pace {
  private wait = 0
  private last = -Infinity
  constructor(
    private readonly first: number,
    private readonly most: number,
    private readonly still: number,
  ) {}
  /** When a change that is seen `now` is to be told. */
  due(now: number): number {
    if (now - this.last > this.wait + this.still) this.wait = 0
    return Math.max(now, this.last + this.wait)
  }
  told(now: number): void {
    if (now - this.last > this.wait + this.still) this.wait = 0
    this.last = now
    this.wait = Math.min(this.most, this.wait === 0 ? this.first : this.wait * 2)
  }
}
