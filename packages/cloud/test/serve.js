// Bun.serve as throne's tests use it for the other end of a call: no port is opened, and a fetch to
// its address in this object is answered by its handler.
const served = new Map()
let next = 40000
const outside = globalThis.fetch
globalThis.fetch = (input, init) =>
  here(input, init).catch((error) => {
    if (error instanceof TypeError && !error.code)
      console.log("FETCH", String(error.stack).slice(0, 400))
    throw error
  })
const here = async (input, init) => {
  // A signal is this fetch's alone here: the request that arrives has its own.
  const { signal, ...rest } = init ?? {}
  const request = new Request(input, rest)
  const url = new URL(request.url)
  const server = ["127.0.0.1", "localhost"].includes(url.hostname) && served.get(Number(url.port))
  if (!server) {
    if (["127.0.0.1", "localhost"].includes(url.hostname))
      throw Object.assign(new TypeError("Unable to connect"), { code: "ConnectionRefused" })
    return outside(input, init)
  }
  signal?.throwIfAborted()
  const given = server.options.routes?.[url.pathname]
  const answer = async () => {
    const handler = given?.[request.method] ?? given ?? server.options.fetch
    return handler instanceof Response ? handler.clone() : handler.call(server, request, server)
  }
  const stopped = new Promise((_, no) => signal?.addEventListener("abort", () => no(signal.reason)))
  return Promise.race([
    answer().catch(
      (error) => server.options.error?.(error) ?? new Response(String(error), { status: 500 }),
    ),
    stopped,
  ])
}
globalThis.serveHere = (options) => {
  const port = options.port || next++
  const server = {
    options,
    port,
    hostname: "127.0.0.1",
    url: new URL(`http://127.0.0.1:${port}/`),
    timeout() {},
    requestIP: () => ({ address: "127.0.0.1", port: 1, family: "IPv4" }),
    reload: (more) => Object.assign(server.options, more),
    stop: async () => void served.delete(port),
  }
  served.set(port, server)
  return server
}
