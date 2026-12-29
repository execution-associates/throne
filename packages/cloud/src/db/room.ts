// How much a machine keeps (limits.ts, `storage_mb`), held where every write of its own passes: the
// database's size after a write or a transaction, against the size before. Whatever a path is
// called, one that makes the database larger than it may be is undone, and says why.
//
// What makes it no larger always goes through, or a full machine could never be emptied. So does a
// little beyond the limit: switching a job off, an answer, a word typed in a doc, and what the
// machine must write down of the work it has under way.
import { AsyncLocalStorage } from "node:async_hooks"
import { ActionError } from "../../../server/src/actions.ts"
import { speaker } from "../agents/who.ts"

/**
 * Who writes, where it is not somebody who asks for something: the machine itself, of a run or a
 * turn (`own`); the person, live in a doc (`person`); what a step answered, whose work is done and
 * can't be done again (`kept`). `plain` is what else is done in the course of those.
 */
export type Writer = "own" | "person" | "kept" | "plain"
const writes = new AsyncLocalStorage<Writer>()
export const writing = <A>(who: Writer, work: () => A): A => writes.run(who, work)

export class Full extends ActionError {
  constructor(why: string) {
    super(why, 507)
  }
}
export interface Room {
  /** In bytes. */
  readonly most: number
  /** Says that it is full, and answers why. */
  readonly full: () => string
}
/** What a row and its indexes take, at the most, where it holds only a few words. */
const little = 32 * 1024
/** How far beyond the limit the little goes. */
export const beyond = (most: number): number => Math.max(2 << 20, most / 20)

/** Throws where a write made the database larger than whoever wrote it may. */
export function fits(room: Room, before: number, after: number): void {
  const grew = after - before
  if (after <= room.most || grew <= 0) return
  const who = writes.getStore() ?? (speaker().by === "person" ? "person" : "plain")
  const more = beyond(room.most)
  if (who === "kept") return
  if (who === "own" && after <= room.most + 3 * more) return
  if (grew <= little && after <= room.most + 2 * more + (who === "person" ? room.most : 0)) return
  throw new Full(room.full())
}
