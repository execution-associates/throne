// A port for wrangler to serve at. Not one that the kernel gives: it is let go before wrangler takes
// it, and the kernel may give it meanwhile to another run beside this one, whose own proxy then
// answers "Forbidden" here. The kernel gives none below 32768.
export function freePort(): number {
  for (;;) {
    const port = 10_000 + Math.floor(Math.random() * 22_000)
    try {
      void Bun.serve({ hostname: "127.0.0.1", port, fetch: () => new Response() }).stop(true)
      return port
    } catch {
      // Somebody's already.
    }
  }
}
