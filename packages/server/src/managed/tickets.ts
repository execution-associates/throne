// Coming back without the passkey. It was shown once, and its person goes on for as long as this
// machine's times allow (talk.ts), through lost connections, a page that is loaded anew and a
// restart of throne. For that the browser holds tickets, each good for once and only with that
// browser's own key. The machine keeps their hashes, and when its person was last there.
//
// A ticket that is shown twice was copied, or its answer was lost: what it opened ends either way.
import { randomBytes, type Times, toBase64url, tokenHash } from "@throne/link"
import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { dirname } from "node:path"

/** One unlock, which outlives its connections. */
export interface Span {
  readonly device: string
  /** When the passkey was shown. */
  readonly started: number
  active: number
}

interface Kept extends Span {
  readonly tickets: ReadonlyArray<string>
  readonly used: ReadonlyArray<string>
}
/** Tickets one unlock may have out: a browser's tabs, and some that were lost. */
const mostTickets = 32
const mostUsed = 64
/** When its person was last there is written this often. */
const saveMs = 60_000

export class Tickets {
  private readonly spans = new Map<Span, { tickets: Set<string>; used: Set<string> }>()
  private saving: ReturnType<typeof setTimeout> | undefined

  constructor(
    private readonly now: () => number,
    private readonly times: () => Times,
    private readonly file?: string,
  ) {
    if (!file) return
    try {
      for (const { tickets, used, ...span } of JSON.parse(readFileSync(file, "utf8")) as Kept[])
        this.spans.set(span, { tickets: new Set(tickets), used: new Set(used) })
    } catch {
      // None, or none that can be read: the passkey it is.
    }
  }

  private fresh(span: Span) {
    const { idle, longest } = this.times()
    return this.now() - span.started < longest && this.now() - span.active < idle
  }

  issue(span: Span): string {
    for (const one of this.spans.keys()) if (!this.fresh(one)) this.spans.delete(one)
    const held = this.spans.get(span) ?? { tickets: new Set<string>(), used: new Set<string>() }
    this.spans.set(span, held)
    const ticket = toBase64url(randomBytes(32))
    held.tickets.add(tokenHash(ticket))
    for (const old of held.tickets) if (held.tickets.size > mostTickets) held.tickets.delete(old)
    this.save()
    return ticket
  }

  /** What it stands for; `again` when it was used before. Another browser's is nothing here. */
  take(ticket: string, device: string): { span: Span; again: boolean } | undefined {
    const hash = tokenHash(ticket)
    for (const [span, held] of this.spans) {
      if (span.device !== device || !this.fresh(span)) continue
      if (held.used.has(hash)) return { span, again: true }
      if (!held.tickets.delete(hash)) continue
      held.used.add(hash)
      for (const old of held.used) if (held.used.size > mostUsed) held.used.delete(old)
      this.save()
      return { span, again: false }
    }
    return undefined
  }

  /** It is over, and nothing brings it back. */
  drop(span: Span) {
    if (this.spans.delete(span)) this.save()
  }

  /** Its person was there: written soon, not each time. */
  touched() {
    this.saving ??= setTimeout(() => this.save(), saveMs)
    this.saving.unref?.()
  }

  /** Those of apps that were taken away go with them. */
  keep(devices: ReadonlySet<string>) {
    for (const span of this.spans.keys()) if (!devices.has(span.device)) this.drop(span)
  }

  private save() {
    clearTimeout(this.saving)
    this.saving = undefined
    if (!this.file) return
    const kept: Kept[] = [...this.spans].map(([span, { tickets, used }]) => ({
      ...span,
      tickets: [...tickets],
      used: [...used],
    }))
    try {
      mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 })
      writeFileSync(`${this.file}.new`, JSON.stringify(kept), { mode: 0o600 })
      chmodSync(`${this.file}.new`, 0o600)
      renameSync(`${this.file}.new`, this.file)
    } catch {}
  }

  stop() {
    if (this.saving) this.save()
  }
}
