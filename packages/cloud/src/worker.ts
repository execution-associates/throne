// The door to the cloud machines. Nothing here answers the internet: the site calls it, over a
// binding of Cloudflare's, at an address that names the account it has verified (`machineUrl`), or
// the machine a job's webhook is on (`hookUrl`). A person's request handed on as it came names
// neither, and is refused.
import { WorkerEntrypoint } from "cloudflare:workers"
import type { Env } from "./guard.ts"
import { hookOf, machineOf, machineUrl } from "./address.ts"
import { heldSocket, stream, streamed } from "./agents/pages.ts"
export { Guard } from "./guard.ts"
export { AgentHost } from "./agents/host.ts"
export { Host, Net } from "./jobs/host.ts"

const missing = () => new Response("not found", { status: 404 })

export class Door extends WorkerEntrypoint<Env> {
  override fetch(request: Request): Response | Promise<Response> {
    const hook = hookOf(request.url)
    if (hook) return this.hook(request, hook)
    const to = machineOf(request.url)
    if (!to) return missing()
    const guard = this.env.GUARDS.getByName(to.account)
    const held = heldSocket(request, new URL(to.url))
    if (held) return held
    const live = streamed(request, new URL(to.url))
    if (live) return stream(live === "fleet" ? guard : undefined)
    return guard.fetch(new Request(to.url, request))
  }

  /** Ends all that the account's open pages hear, at once: for the site, as somebody signs out. */
  async endStreams(account: string): Promise<void> {
    // Refused where it is no account's id.
    machineUrl(account, "https://throne.internal/")
    await this.env.GUARDS.getByName(account).endStreams()
  }

  private hook(request: Request, to: { machine: string; url: string }) {
    // Said here: no machine is woken to say it.
    if (request.method !== "POST") return Response.json({ error: "POST only" }, { status: 405 })
    const { GUARDS } = this.env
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
