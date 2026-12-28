// A browser's way back after a lost connection. The passkey was shown once, and a phone loses its
// network every few minutes: within the limits that session had, the page that holds the ticket
// comes back without another tap. It is kept in that page's memory and nowhere else, is good for
// one use, and only with the same browser's key, so a copied profile has none.
import { idleMs, randomBytes, sessionMs, toBase64url, tokenHash } from "@throne/link"

/** A session's limits, which outlive a connection of it. */
export interface Span {
  readonly device: string
  /** When the passkey was shown. */
  readonly started: number
  active: number
}

export class Tickets {
  private readonly held = new Map<string, Span>()
  constructor(private readonly now: () => number) {}

  private fresh(span: Span) {
    return this.now() - span.started < sessionMs && this.now() - span.active < idleMs
  }

  issue(span: Span): string {
    for (const [key, one] of this.held) if (!this.fresh(one)) this.held.delete(key)
    const ticket = toBase64url(randomBytes(32))
    this.held.set(tokenHash(ticket), span)
    return ticket
  }

  /** The limits it stands for, once. Somebody else's is spent by showing it too. */
  take(ticket: string, device: string): Span | undefined {
    const key = tokenHash(ticket)
    const span = this.held.get(key)
    this.held.delete(key)
    return span && span.device === device && this.fresh(span) ? span : undefined
  }

  /** The session is over, and nothing brings it back. */
  drop(span: Span) {
    for (const [key, one] of this.held) if (one === span) this.held.delete(key)
  }
}
