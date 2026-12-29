// Nothing outside is waited for without end.
export class Late extends Error {}

/** What comes of `work`, or an error once it has taken too long or is stopped. */
export const inTime = <A>(work: Promise<A>, ms: number, stop?: AbortSignal): Promise<A> => {
  work.catch(() => undefined)
  const other = Promise.withResolvers<never>()
  const timer = setTimeout(() => other.reject(new Late("it did not answer in time")), ms)
  const quit = () => other.reject(new Error("it was stopped"))
  if (stop?.aborted) quit()
  stop?.addEventListener("abort", quit)
  return Promise.race([work, other.promise]).finally(() => {
    clearTimeout(timer)
    stop?.removeEventListener("abort", quit)
  })
}
