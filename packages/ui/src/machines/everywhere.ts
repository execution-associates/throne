// The same list of every machine, for the pages that show them as one (the Library, Jobs). A thing
// of a machine that isn't in front is named with it (machineId.ts), so that opening or changing it
// is asked of that machine and of no other.
import { offMachine } from "../domain/machineId.ts"
import { machines } from "./machines.ts"
import { mainName, nameOfMachine } from "./whose.ts"

/** A machine slower than this doesn't hold the list up: what it said last stands in for it. */
const slowMs = 4_000
const last = new Map<string, unknown>()
/** What a machine that is closed now has said. */
export const forgetLists = (machine: string): void => {
  for (const key of last.keys()) if (key.startsWith(`${machine} `)) last.delete(key)
}

/** What each reachable machine beside the one in front answers at `path`, as `take` reads it. */
export const elsewhere = async <A>(
  path: string,
  take: (body: unknown, machine: string) => ReadonlyArray<A>,
): Promise<ReadonlyArray<A>> => {
  const all = machines()
  if (!all) return []
  const each = await Promise.all(
    all
      .others()
      .filter((one) => one.reach.at === "open")
      .map(async (one): Promise<ReadonlyArray<A>> => {
        const key = `${one.id} ${path}`
        const before = (last.get(key) as ReadonlyArray<A> | undefined) ?? []
        const asked = (async () => {
          const answer = await all.ask(one.id, path)
          // One without this list, an older throne, has nothing in it.
          if (!answer.ok) return answer.status === 404 ? [] : before
          const got = take(await answer.json(), one.id)
          last.set(key, got)
          // Not every search that was ever typed.
          if (last.size > 60) last.delete(last.keys().next().value!)
          return got
        })().catch(() => before)
        return Promise.race([
          asked,
          new Promise<ReadonlyArray<A>>((done) => setTimeout(() => done(before), slowMs)),
        ])
      }),
  )
  return each.flat()
}

const whyWords = {
  opening: "connecting",
  locked: "locked",
  offline: "offline",
  refused: "closed to this browser",
} as const

/** Said over a list that a machine's things are missing from; nothing while all of them are in it. */
export const missingWords = (): string | undefined => {
  const away = (machines()?.others() ?? []).flatMap((one) =>
    one.reach.at === "open" ? [] : [`${one.name} (${whyWords[one.reach.at]})`],
  )
  return away.length === 0 ? undefined : `Not in this list: ${away.join(", ")}.`
}

/** The machine a thing is on, to say beside it; none for the main one's, or where there is one machine. */
export const placeOfThing = (id: string): string | undefined => {
  const all = machines()
  if (!all || all.others().length === 0) return undefined
  const machine = offMachine(id).machine ?? all.front()?.id
  return machine === undefined || machine === mainName() ? undefined : nameOfMachine(machine)
}
