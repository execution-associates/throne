/**
 * Looks until it is so, for what goes on by itself after what began it was answered: on a busy machine
 * that takes as long as it takes. What it looks at is asserted after, so a failure says what there was.
 */
export async function until(so: () => unknown, ms = 20_000): Promise<void> {
  for (const over = Date.now() + ms; Date.now() < over; await Bun.sleep(5)) if (await so()) return
}
