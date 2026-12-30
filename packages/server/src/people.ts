// Who uses this throne. It has one owner, and whoever they let in uses it as they do.
//
// People are let in to a machine of one's own; a cloud machine has its one person, and nothing there
// says any other.
//
// Who asks is said by the door that let a request in (the listener, the link) and by
// nothing in the request: no header, argument or tool names a person. Whatever nobody says is the
// owner's, so with nobody else let in all is as it is for one. What works for somebody, an agent, a job
// or a bot, is written down as they start it (`works_for`), and acts as them from then on.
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

const asking = new AsyncLocalStorage<Person>()
/** Whom what runs now is done for. */
export const whoAsks = (): Person => asking.getStore() ?? nobodyElse
/** Runs what somebody asked for. For doors, and for what works for somebody (`whom`): never with a word of a request. */
export const asPerson = <A>(who: Person, work: () => A): A => asking.run(who, work)

/** What can work for somebody. */
export type Worker = "agent" | "job" | "bot"

const plainName = (given: string) =>
  given
    .normalize("NFKC")
    .replaceAll(/\s+/g, " ")
    .replaceAll(/[^\p{L}\p{M}\p{N} .,'()_-]/gu, "")
    .trim()
    .slice(0, 60) || "Somebody"

export class People {
  private readonly here = new Map<string, Person>()
  /** Those who are not let in any more, by whose names what they did is still told. */
  private readonly gone = new Map<string, Person>()
  private readonly works = new Map<string, string>()
  private self = nobodyElse
  private written: Promise<unknown> = Promise.resolve()

  private constructor(private readonly db: Db) {}

  static async open(db: Db): Promise<People> {
    const people = new People(db)
    await people.read()
    return people
  }

  private async read(): Promise<void> {
    const rows = await this.db.all<{ id: string; name: string; gone_at: number | null }>(
      "SELECT id, name, gone_at FROM people",
    )
    for (const { id, name, gone_at } of rows)
      if (id === ownerId) this.self = { ...nobodyElse, name }
      else (gone_at === null ? this.here : this.gone).set(id, { id, name, owner: false })
    const works = await this.db.all<{ kind: string; ref: string; person: string }>(
      "SELECT kind, ref, person FROM works_for",
    )
    for (const { kind, ref, person } of works) this.works.set(`${kind} ${ref}`, person)
  }

  /** The owner, by name where there is somebody else. */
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
  set(
    others: ReadonlyArray<{ readonly id: string; readonly name: string }>,
    owner = "",
  ): Promise<void> {
    if (others.some(({ id }) => !personRule.test(id)))
      return Promise.reject(new Error("that is nobody's id"))
    const now = Date.now()
    const named = owner !== "" || this.self.name !== ""
    if (named) this.self = { ...nobodyElse, name: owner === "" ? "" : plainName(owner) }
    const stay = new Set([ownerId, ...others.map(({ id }) => id)])
    for (const [id, was] of this.here) if (!stay.has(id)) this.gone.set(id, was)
    this.here.clear()
    for (const { id, name } of others) {
      this.gone.delete(id)
      this.here.set(id, { id, name: plainName(name), owner: false })
    }
    for (const [key, person] of this.works) if (!stay.has(person)) this.works.delete(key)
    const self = this.self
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
        if (named) await keep(ownerId, self.name)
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
    return written
  }

  /** Whom an agent, a job or a bot works for: the owner, unless somebody who is let in started it. */
  whom(kind: Worker, ref: string): Person {
    const id = this.works.get(`${kind} ${ref}`)
    return (id === undefined ? undefined : this.find(id)) ?? this.self
  }
  /** It works for whoever asks now. An address may have been another's before, so the owner is said too. */
  async worksFor(kind: Worker, ref: string, who: Person = whoAsks()): Promise<void> {
    const key = `${kind} ${ref}`
    if (who.owner || !this.here.has(who.id)) {
      if (!this.works.delete(key)) return
      await this.db.run("DELETE FROM works_for WHERE kind = ? AND ref = ?", kind, ref)
      return
    }
    if (this.works.get(key) === who.id) return
    this.works.set(key, who.id)
    await this.db.run(
      `INSERT INTO works_for(kind, ref, person, since) VALUES(?, ?, ?, ?)
       ON CONFLICT(kind, ref) DO UPDATE SET person = excluded.person, since = excluded.since`,
      kind,
      ref,
      who.id,
      Date.now(),
    )
  }
}
