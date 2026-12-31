// Who uses this throne. It has one owner, and whoever they let in uses it as they do.
//
// People are let in to a machine of one's own; a cloud machine has its one person, and nothing there
// says any other.
//
// Two things are told apart. **Who is at the door** says what may be done: it is said by the link alone
// (`fromDoor`), and nothing in a request (no header, argument or tool) names a person. **Whom it is for**
// says whose a thing is by name and who is told of it: the door's person, or whoever an agent, a job or a
// bot works for (`works_for`, `asWorker`). That never takes anything away: an agent of the owner's that
// somebody wrote to may still do all it did.
//
// Background work (a loop, a job, a turn) asks `whom()`, never `whoAsks()`: it may have been started
// in the middle of somebody's request, and would be theirs for good. test/people-rule.test.ts holds it.
import { AsyncLocalStorage } from "node:async_hooks"
import type { Db } from "@throne/chat-server/pg"

export interface Person {
  readonly id: string
  /** As the others read it; "" for an owner who has nobody to tell apart from. */
  readonly name: string
  readonly owner: boolean
}
export const ownerId = "owner"
const nobodyElse: Person = { id: ownerId, name: "", owner: true }
/** What names somebody else: made by whoever lets them in, of nothing that says who they are. */
export const personRule = /^[0-9a-f]{20}$/

interface Asking {
  /** Whom this is for. */
  readonly by: Person
  /** Who was let in at a door for it, which limits what may be done. */
  readonly door?: Person
  /** A person's own word: from the link, Access or throne's page, and not a program's. */
  readonly hand?: true
  /** Who they are was proved: a sign-in that no program on this machine can make up. */
  readonly proved?: true
}
const asking = new AsyncLocalStorage<Asking>()
/** Whom what runs now is done for. */
export const whoAsks = (): Person => asking.getStore()?.by ?? nobodyElse
/** Who is at the door: the owner where nobody else was let in for this. */
export const atTheDoor = (): Person => asking.getStore()?.door ?? nobodyElse
/** Whether what runs now is a person's own word. */
export const byHand = (): boolean => asking.getStore()?.hand === true
/**
 * Whether whoever asks now may change who has access to this machine. With the owner alone, as ever.
 * With somebody else let in, only by a proved sign-in of the owner's: a request at the machine's own
 * listener can be made by any program here, an agent of a guest's and a bot told to by one among them.
 */
export const mayChangeAccess = (): boolean => {
  const now = asking.getStore()
  return !shared() || (now?.proved === true && now.by.owner)
}
/** Runs what somebody asked for over the link. For the link alone: never with a word of a request. */
export const fromDoor = <A>(who: Person, work: () => A): A =>
  asking.run({ by: who, door: who, hand: true }, work)
/** Runs what a person asked for at the machine's own page or through Access. */
export const fromHand = <A>(who: Person, work: () => A): A =>
  asking.run({ by: who, hand: true }, work)
/** The same, where Access has proved who they are. */
export const fromProof = <A>(who: Person, work: () => A): A =>
  asking.run({ by: who, hand: true, proved: true }, work)
/** Whether anybody else than the owner is let in to this throne (`People` says it). */
let shared = () => false
/** Runs what works for somebody (`whom`): an agent's, a job's or a bot's doing, or a program's asking. */
export const asWorker = <A>(who: Person, work: () => A): A => asking.run({ by: who }, work)
/** What runs now, to run something else in the same later: a router runs a handler in a turn of its own. */
export const sameAsNow = (): (<A>(work: () => A) => A) => {
  const now = asking.getStore() ?? { by: nobodyElse }
  return (work) => asking.run(now, work)
}

/**
 * The key that one person's own is kept under: the owner's is `base` itself, as with one person, and
 * another's stands beside it. Of whoever is at the door, so an agent's doing is the owner's.
 */
export const ownKey = (base: string, who: Person = atTheDoor()): string =>
  who.owner ? base : `${base}:${who.id}`

/** What can work for somebody. */
export type Worker = "agent" | "job" | "bot"
interface Work {
  readonly person: string
  readonly since: number
  /** An agent's terminal was made then: its address is another's should it be given out again. */
  born: number | null
}
/** How much later than its row a terminal of this machine's may seem to be made, and be that row's. */
const clockSlack = 60_000

const plainName = (given: string) =>
  given
    .normalize("NFKC")
    .replaceAll(/\p{Default_Ignorable_Code_Point}/gu, "")
    .replaceAll(/\s+/g, " ")
    .replaceAll(/[^\p{L}\p{M}\p{N} .,'()_-]/gu, "")
    .trim()
    .slice(0, 60)
    // Cut before trimmed, or a long one would end in a space, which the chat takes for no name.
    .trim() || "Somebody"
/** Letters of other alphabets that read as these. */
const alike: Readonly<Record<string, string>> = {
  а: "a",
  е: "e",
  о: "o",
  р: "p",
  с: "c",
  х: "x",
  у: "y",
  і: "i",
  ѕ: "s",
  ԝ: "w",
  ո: "n",
  г: "r",
  ο: "o",
  ν: "v",
  ρ: "p",
  α: "a",
  ε: "e",
  ι: "i",
  "0": "o",
}
/** What two names that read as one have the same: no case, space, mark or look-alike tells them apart. */
export const readsAs = (name: string): string =>
  [
    ...name
      .normalize("NFKD")
      .toLowerCase()
      .replaceAll(/[^\p{L}\p{N}]/gu, ""),
  ]
    .map((letter) => alike[letter] ?? letter)
    .join("")
/** The name an owner goes by who has given none, and nobody else may. */
const theOwner = "Owner"
/** The slash commands every session of Claude Code takes. */
const usualCommands = new Set(
  `add-dir agents bashes bug clear compact config context cost doctor effort exit export fast feedback
  help hooks ide init login logout mcp memory model output-style permissions plugin pr-comments
  release-notes resume review rewind security-review status statusline tasks terminal-setup theme
  todos upgrade usage vim`.split(/\s+/),
)
const lineBreaks = /\r\n|[\n\r\v\f\u0085\u2028\u2029]/

export class People {
  private readonly here = new Map<string, Person>()
  /** Those who are not let in any more, by whose names what they did is still told. */
  private readonly gone = new Map<string, Person>()
  private readonly works = new Map<string, Work>()
  /** When the terminal at an address was made, as the fleet has it now; undefined where it has none. */
  born: (address: string) => number | undefined = () => undefined
  /** The owner's first name, as Settings has it now; "" where they gave none. */
  ownerName: () => string = () => ""
  private written: Promise<unknown> = Promise.resolve()
  /** Ends what somebody who is not let in any more has here. Told again each time: it does no harm twice. */
  removed: (ids: ReadonlyArray<string>) => Promise<void> = async () => {}

  private constructor(private readonly db: Db) {}

  static async open(db: Db): Promise<People> {
    const people = new People(db)
    shared = () => people.several
    await people.read()
    return people
  }

  private async read(): Promise<void> {
    const rows = await this.db.all<{ id: string; name: string; gone_at: number | null }>(
      "SELECT id, name, gone_at FROM people",
    )
    for (const { id, name, gone_at } of rows)
      (gone_at === null ? this.here : this.gone).set(id, { id, name, owner: false })
    const works = await this.db.all<Work & { kind: string; ref: string }>(
      "SELECT kind, ref, person, since, born FROM works_for",
    )
    for (const { kind, ref, person, since, born } of works)
      this.works.set(`${kind} ${ref}`, {
        person,
        since: Number(since),
        born: born === null ? null : Number(born),
      })
  }

  private get self(): Person {
    const name = this.ownerName().trim()
    return name === "" ? nobodyElse : { ...nobodyElse, name: plainName(name) }
  }
  /** The owner. */
  get owner(): Person {
    return this.self
  }
  /** Whether anybody but the owner is let in: until then nothing says whose anything is. */
  get several(): boolean {
    return this.here.size > 0
  }
  /** All who are let in, the owner first. */
  all(): ReadonlyArray<Person> {
    return [this.self, ...this.here.values()]
  }
  /** Who that is, if they are let in now. Undefined is nobody, and never the owner. */
  find(id: string): Person | undefined {
    return id === ownerId ? this.self : this.here.get(id)
  }
  /** The same for what was done here: also of who was let in once. */
  known(id: string): Person | undefined {
    return this.find(id) ?? this.gone.get(id)
  }

  /**
   * All who are let in from now on, beside the owner: the door's own list, whole. What works for
   * somebody who is on it no more works for the owner from then on, also should they come back.
   *
   * Who is let in is so as this returns, before it is written down: a door may serve somebody in the
   * same turn, and what they start by then must be theirs. Answers once it is written.
   */
  set(others: ReadonlyArray<{ readonly id: string; readonly name: string }>): Promise<void> {
    if (others.some(({ id }) => !personRule.test(id)))
      return Promise.reject(new Error("that is nobody's id"))
    const now = Date.now()
    const stay = new Set([ownerId, ...others.map(({ id }) => id)])
    for (const [id, was] of this.here) if (!stay.has(id)) this.gone.set(id, was)
    const before = new Map(this.here)
    this.here.clear()
    for (const { id } of others) this.gone.delete(id)
    // Names are one each. Whoever has one keeps it; the others are given theirs after.
    const taken = new Set(
      [theOwner, this.self.name, ...[...this.gone.values()].map((one) => one.name)].map(readsAs),
    )
    for (const { id, name } of others.toSorted(
      (a, b) => Number(before.has(b.id)) - Number(before.has(a.id)),
    )) {
      const asked = plainName(name)
      let own = asked
      for (let n = 2; taken.has(readsAs(own)); n++) own = `${asked} ${n}`
      taken.add(readsAs(own))
      this.here.set(id, { id, name: own, owner: false })
    }
    for (const [key, { person }] of this.works) if (!stay.has(person)) this.works.delete(key)
    const here = [...this.here.values()]
    // One list after another, in the order they were said.
    const written = this.written.then(() =>
      this.db.tx(async () => {
        const keep = async (id: string, name: string) =>
          this.db.run(
            `INSERT INTO people(id, name, added_at, gone_at) VALUES(?, ?, ?, NULL)
             ON CONFLICT(id) DO UPDATE SET name = excluded.name, gone_at = NULL`,
            id,
            name,
            now,
          )
        for (const { id, name } of here) await keep(id, name)
        const marks = [...stay].map(() => "?").join(", ")
        await this.db.run(
          `UPDATE people SET gone_at = ? WHERE gone_at IS NULL AND id NOT IN (${marks})`,
          now,
          ...stay,
        )
        await this.db.run(`DELETE FROM works_for WHERE person NOT IN (${marks})`, ...stay)
      }),
    )
    this.written = written.catch(() => undefined)
    const left = [...this.gone.keys()]
    return left.length === 0 ? written : written.then(() => this.removed(left))
  }

  /** Whom an agent, a job or a bot works for: the owner, unless somebody who is let in started it. */
  whom(kind: Worker, ref: string): Person {
    const work = this.works.get(`${kind} ${ref}`)
    if (!work || (kind === "agent" && !this.still(ref, work))) return this.self
    return this.find(work.person) ?? this.self
  }
  /** Whether the terminal at an agent's address is the one the row was written of. */
  private still(address: string, work: Work): boolean {
    const born = this.born(address)
    if (born === undefined || born === work.born) return true
    // Another machine's clock says nothing of ours.
    const later = !address.includes("/") && born > work.since + clockSlack
    if (work.born !== null || later) {
      this.forget("agent", address)
      return false
    }
    work.born = born
    this.later("UPDATE works_for SET born = ? WHERE kind = 'agent' AND ref = ?", born, address)
    return true
  }
  /** Looks at each agent's row against the fleet, as it changes: what no terminal has said yet is learned. */
  look(): void {
    for (const [key, work] of this.works)
      if (key.startsWith("agent ")) this.still(key.slice("agent ".length), work)
  }
  private forget(kind: Worker, ref: string) {
    if (this.works.delete(`${kind} ${ref}`))
      this.later("DELETE FROM works_for WHERE kind = ? AND ref = ?", kind, ref)
  }
  /** Written after what was written before; memory has it already. */
  private later(sql: string, ...values: Array<string | number>) {
    this.written = this.written
      .then(() => this.db.run(sql, ...values))
      .catch((error: unknown) => console.error(`throne: who works for whom: ${String(error)}`))
  }
  /** Once all that was to be written is. */
  async settled(): Promise<void> {
    await this.written
  }
  /** It works for whoever asks now. An address may have been another's before, so the owner is said too. */
  async worksFor(kind: Worker, ref: string, who: Person = whoAsks()): Promise<void> {
    const key = `${kind} ${ref}`
    if (who.owner || !this.here.has(who.id))
      return (this.forget(kind, ref), this.written.then(() => {}))
    const born = kind === "agent" ? (this.born(ref) ?? null) : null
    const was = this.works.get(key)
    if (was?.person === who.id && was.born === born) return
    const since = Date.now()
    this.works.set(key, { person: who.id, since, born })
    this.later(
      `INSERT INTO works_for(kind, ref, person, since, born) VALUES(?, ?, ?, ?, ${born === null ? "NULL" : "?"})
       ON CONFLICT(kind, ref) DO UPDATE SET person = excluded.person, since = excluded.since, born = excluded.born`,
      kind,
      ref,
      who.id,
      since,
      ...(born === null ? [] : [born]),
    )
    await this.written
  }
  // ---- names, shown only where there is somebody to tell from ----------------------------------

  private nameOf(who: Person): string {
    return who.owner ? this.self.name || theOwner : who.name || "Somebody"
  }
  /** The name a person's own word goes by; undefined with one person, and for what a program says. */
  signature(): string | undefined {
    return this.several && byHand() ? this.nameOf(whoAsks()) : undefined
  }
  /**
   * What a person says to an agent, with their name before each of its lines, so that no line of it
   * reads as anybody else's. One line that is a command of the session's (`commands`) stays as it is.
   */
  sign(text: string, commands: ReadonlySet<string> = new Set()): string {
    const name = this.signature()
    if (name === undefined || text.trim() === "") return text
    const command = /^\/([\w:-]+)(?:[ \t]|$)/.exec(text)?.[1]
    if (command && !lineBreaks.test(text) && (usualCommands.has(command) || commands.has(command)))
      return text
    const lines = text
      // What is no letter could move about on the screen that it is typed into.
      // oxlint-disable-next-line no-control-regex
      .replaceAll(/[\u0000-\u0008\u000e-\u001f\u007f]/g, "")
      .split(lineBreaks)
    // Signed already, as a queued message that was taken back is: every line of it has the name.
    if (lines.every((line) => line === `${name}:` || line.startsWith(`${name}: `))) return text
    return lines.map((line) => `${name}: ${line}`.trimEnd()).join("\n")
  }
  /** Who a message is from, by the sender's own word: never a person's name that is not signed. */
  sender(from: string | undefined): string | undefined {
    if (!this.several) return from
    if (this.signature() !== undefined || from === undefined) return undefined
    const said = from.split(lineBreaks).join(" ").trim()
    const names = new Set([theOwner, ...this.all().map((one) => one.name)].map(readsAs))
    return names.has(readsAs(said)) ? "a program" : said
  }
  /** Somebody else than the owner, saying something themselves. */
  guest(): string | undefined {
    const who = whoAsks()
    return byHand() && !who.owner ? who.id : undefined
  }
  /**
   * Whom a program's asking is for, by a bot's token or an agent's terminal. With one person nothing
   * is looked up.
   */
  async asker(
    by: { readonly token?: string | undefined; readonly terminal?: string | undefined },
    botOf: (token: string) => Promise<string | undefined>,
  ): Promise<Person> {
    if (!this.several) return this.self
    const bot = by.token ? await botOf(by.token) : undefined
    if (bot !== undefined) return this.whom("bot", bot)
    return by.terminal ? this.whom("agent", by.terminal) : this.self
  }
  /** Who is written down as having done something: `caller` as it was, for the owner. */
  writer(caller: string): string {
    const who = whoAsks()
    return who.owner ? caller : `person:${who.id}`
  }
  /** What `writer` kept, as the others read it; also of somebody who is not let in any more. */
  named(by: string): string {
    const [first = "", ...rest] = by.split("/")
    const who = first.startsWith("person:")
      ? this.known(first.slice(7))
      : first === ownerId && this.several
        ? this.self
        : undefined
    const name = who ? this.nameOf(who) : first.startsWith("person:") ? "Somebody" : first
    return [name, ...rest].join("/")
  }

  /** A person wrote to an agent: from now on it works for them. A program's word moves nobody. */
  async wrote(address: string): Promise<void> {
    if (byHand()) await this.worksFor("agent", address)
  }
}
