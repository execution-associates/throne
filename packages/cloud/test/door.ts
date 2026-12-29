// The site's part of a request, for a test: it says whose it is, which the site does after a sign-in.
import { machineUrl, openUrl } from "../src/address.ts"
import { Net as Real } from "../src/jobs/host.ts"
export { Door, Guard, Host } from "../src/worker.ts"

/** The internet, for a test: names under .example are the test's own (running.ts), and nobody else is there. */
export class Net extends Real {
  protected override out(url: URL, init: RequestInit): Promise<Response> {
    const { OUTSIDE } = this.env as unknown as { OUTSIDE: string }
    if (!url.hostname.endsWith(".example"))
      return Promise.resolve(new Response("a test asks nobody outside", { status: 599 }))
    const headers = new Headers(init.headers)
    headers.set("x-test-host", url.host)
    return fetch(OUTSIDE + url.pathname + url.search, { ...init, headers })
  }
}

interface Env {
  readonly DOOR: { fetch(request: Request): Promise<Response> }
}
export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    // A browser says it by the cookie of its sign-in, as the site's own does.
    const cookie = /(?:^|; )account=([^;]+)/.exec(request.headers.get("cookie") ?? "")?.[1]
    if (new URL(request.url).pathname === "/")
      return new Response("<!doctype html><title>throne</title>", {
        headers: { "content-type": "text/html" },
      })
    const whose = request.headers.get("x-test-account") ?? cookie
    // A webhook's caller, or a page's frame, is nobody the site knows. All else goes as it came, which the door refuses.
    if (!whose) return env.DOOR.fetch(new Request(openUrl(request.url) ?? request.url, request))
    // As its sign-in's cookie says, and a token does not.
    const person = request.headers.has("x-test-person") || cookie !== undefined
    return env.DOOR.fetch(new Request(machineUrl(whose, request.url, { person }), request))
  },
}
