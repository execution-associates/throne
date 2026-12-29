// The door to the cloud machines. Nothing here answers the internet: the site calls it, over a
// binding of Cloudflare's, at an address that names the account it has verified (`machineUrl`), or
// the machine that a webhook or a page's frame is on (`openUrl`). A person's request handed on as it came names
// neither, and is refused.
import { WorkerEntrypoint } from "cloudflare:workers"
import { refuseCrossSite } from "../../server/src/guard.ts"
import type { Env } from "./guard.ts"
import { askerOf, machineOf, machineUrl, marked, type Open, openOf, pageFiles } from "./address.ts"
import { heldSocket, stream, streamed } from "./agents/pages.ts"
export { Guard } from "./guard.ts"
export { AgentHost } from "./agents/host.ts"
export { Host, Net } from "./jobs/host.ts"

const missing = () => new Response("not found", { status: 404 })

export class Door extends WorkerEntrypoint<Env> {
  override fetch(request: Request): Response | Promise<Response> {
    const open = openOf(request.url)
    if (open) return this.open(request, open)
    const to = machineOf(request.url)
    if (!to) return missing()
    // Before anything is answered here or by the guard, as the machine does for the rest (ask.ts).
    const url = new URL(to.url)
    const cross =
      !url.pathname.startsWith(pageFiles) && refuseCrossSite(request, new URL(this.env.SITE).host)
    if (cross) return cross
    const guard = this.env.GUARDS.getByName(to.account)
    // What goes to an open page is looked through by nobody, so it goes to the person's alone.
    if (askerOf(url) === "person") {
      const held = heldSocket(request, url)
      if (held) return held
      const live = streamed(request, url)
      if (live) return stream(live, guard)
    }
    return guard.fetch(new Request(to.url, request))
  }

  /** Ends all that the account's open pages hear, at once: for the site, as somebody signs out. */
  async endStreams(account: string): Promise<void> {
    // Refused where it is no account's id.
    machineUrl(account, "https://throne.internal/")
    await this.env.GUARDS.getByName(account).endStreams()
  }

  private async open(request: Request, to: Open): Promise<Response> {
    // Said here: no machine is woken to say it.
    if (!to.method.includes(request.method))
      return Response.json({ error: `${to.method.join(" or ")} only` }, { status: 405 })
    const { GUARDS, SEALING_KEY, FRAMES_LIMIT, HOOKS_LIMIT } = this.env
    if (!marked(SEALING_KEY, to)) return missing()
    const limit = to.frame ? FRAMES_LIMIT : HOOKS_LIMIT
    const from = request.headers.get("cf-connecting-ip") ?? ""
    if (limit && !(await limit.limit({ key: `${to.machine}:${from}` })).success)
      return new Response("too many requests", { status: 429, headers: { "retry-after": "60" } })
    let id
    try {
      id = GUARDS.idFromString(to.machine)
    } catch {
      return missing()
    }
    const asked = new Request(to.url, request)
    // Whoever is signed in to the site is nobody here.
    asked.headers.delete("cookie")
    return GUARDS.get(id).fetch(asked)
  }
}

export default { fetch: missing }
