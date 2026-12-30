// What the page reads every so often. A throne on a machine is asked each time the clock says. One
// that sleeps while nobody uses it says in its fleet that there is news (`Fleet.news`), and is asked
// once for each: a page that is only open asks nothing.

import { type Duration, Stream } from "effect"

let latest: number | undefined
/** The fleet's news, as it comes: for the pages that keep a clock of their own. */
export const heardNews = (news: number | undefined) => void (latest = news)
/** A clock of a page's own that reads throne: each time it says, or once for each news. */
export const clockOfNews = (every: Duration.Input) => {
  // What there was as the page opened, it reads as it opens.
  let read = latest
  return Stream.tick(every).pipe(
    Stream.drop(1),
    Stream.filter(() => {
      if (latest !== undefined && latest === read) return false
      read = latest
      return true
    }),
  )
}

/** The clock's messages that ask throne something, and whether it is of what is on screen. */
const reads: Readonly<Record<string, "all" | "shown">> = {
  TickedReads: "all",
  TickedJobRuns: "all",
  TickedUiState: "all",
  TickedRemotes: "all",
  TickedRemote: "shown",
  TickedTranscript: "shown",
  TickedSdkStream: "shown",
  TickedPeekTranscript: "shown",
  TickedPeekStream: "shown",
}

/** What was read of which news, by what was read. */
export type ReadAt = Readonly<Record<string, number>>

/**
 * Whether a tick of the clock's reads now: undefined when nothing has changed since it last did,
 * else what has been read once it has. `shown` names what is on screen.
 */
export function readNow(
  tag: string,
  news: number | undefined,
  readAt: ReadAt,
  shown: string,
): ReadAt | undefined {
  const of = reads[tag]
  if (of === undefined || news === undefined) return readAt
  const key = of === "all" ? tag : `${tag} ${shown}`
  if (readAt[key] === news) return undefined
  // Of what was on screen before, nothing need be known.
  const kept = Object.entries(readAt).filter(([one]) => !one.startsWith(`${tag} `))
  return { ...Object.fromEntries(kept), [key]: news }
}
