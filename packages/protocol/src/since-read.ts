// What somebody changed on a page, done to what is there now. A page sends the whole of what it
// shows, as it always did, and beside it what it had read (`was`). The difference is what the person
// did, and only that is done here: what changed elsewhere while the page was open stays.

type Named = Readonly<Record<string, unknown>>

const named = (value: unknown): value is Named =>
  typeof value === "object" && value !== null && !Array.isArray(value)
/** Whether two plain values say the same. What is undefined isn't there. */
export const same = (a: unknown, b: unknown): boolean =>
  a === b ||
  (Array.isArray(a) && Array.isArray(b)
    ? a.length === b.length && a.every((one, n) => same(one, b[n]))
    : named(a) &&
      named(b) &&
      [...new Set([...Object.keys(a), ...Object.keys(b)])].every((name) => same(a[name], b[name])))

/** The same thing was changed in both places, to something else in each. */
export type Clash = (path: ReadonlyArray<string>, was: unknown, now: unknown) => void

/**
 * `now` with what differs between `was` and `sent`. What has names is gone into; a list, whose order
 * means something, is one thing. Where both changed one thing `clash` may throw; if it doesn't, what
 * was sent holds.
 */
export function changed(
  was: unknown,
  sent: unknown,
  now: unknown,
  clash: Clash = () => {},
  path: ReadonlyArray<string> = [],
): unknown {
  if (same(was, sent) || same(sent, now)) return now
  if (same(was, now)) return sent
  if (!named(sent) || !named(now) || (was !== undefined && !named(was))) {
    clash(path, was, now)
    return sent
  }
  const before = was ?? {}
  // In the order there is now, and what is new after it.
  const names = new Set([...Object.keys(now), ...Object.keys(sent)])
  return Object.fromEntries(
    [...names].flatMap((name) => {
      const one = changed(before[name], sent[name], now[name], clash, [...path, name])
      return one === undefined ? [] : [[name, one]]
    }),
  )
}

/** A list whose parts have a name of their own, by it. */
export const byName = <A>(list: ReadonlyArray<A>, nameOf: (one: A) => string) =>
  Object.fromEntries(list.map((one) => [nameOf(one), one]))
