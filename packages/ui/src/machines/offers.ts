// What a machine says it can do (`GET /api/offers`). The page only shows less for it, and still a
// machine is held to a short list of short words, soon: one that says anything else offers nothing.

const most = { bytes: 256 * 1024, words: 2_000, length: 200, ms: 10_000 }

export const readOffers = async (
  ask: (signal: AbortSignal) => Promise<Response>,
  ms = most.ms,
): Promise<ReadonlyArray<string>> => {
  const late = new AbortController()
  const timer = setTimeout(() => late.abort(new Error("too slow")), ms)
  const slow = new Promise<never>((_, no) =>
    late.signal.addEventListener("abort", () => no(new Error("too slow")), { once: true }),
  )
  slow.catch(() => undefined)
  let from: ReadableStreamDefaultReader<Uint8Array> | undefined
  try {
    const answer = await Promise.race([ask(late.signal), slow])
    if (!answer.ok || !answer.body) return []
    from = answer.body.getReader()
    const text = new TextDecoder()
    let read = ""
    for (let bytes = 0; ;) {
      const { done, value } = await Promise.race([from.read(), slow])
      if (done) break
      bytes += value.byteLength
      if (bytes > most.bytes) return []
      read += text.decode(value, { stream: true })
    }
    const { offers } = JSON.parse(read) as { offers?: unknown }
    return Array.isArray(offers) &&
      offers.length <= most.words &&
      offers.every((one) => typeof one === "string" && one.length <= most.length)
      ? (offers as string[])
      : []
  } catch {
    return []
  } finally {
    clearTimeout(timer)
    void from?.cancel().catch(() => undefined)
  }
}
