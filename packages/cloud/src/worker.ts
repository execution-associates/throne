// The door to the cloud machines. Nothing here answers the internet: the site calls it, over a
// binding of Cloudflare's, at an address that names the account it has verified (`machineUrl`), or
// the machine that a webhook or a page's frame is on (`openUrl`). A person's request handed on as it came names
// neither, and is refused.
import { WorkerEntrypoint } from "cloudflare:workers"
import type { Env } from "./guard.ts"
import { machineOf, openOf } from "./address.ts"
export { Guard } from "./guard.ts"
export { Host, JobNet } from "./jobs/host.ts"

const missing = () => new Response("not found", { status: 404 })

export class Door extends WorkerEntrypoint<Env> {
  override fetch(request: Request): Response | Promise<Response> {
    const open = openOf(request.url)
    if (open) return this.open(request, open)
    const to = machineOf(request.url)
    if (!to) return missing()
    return this.env.GUARDS.getByName(to.account).fetch(new Request(to.url, request))
  }

  private open(request: Request, to: NonNullable<ReturnType<typeof openOf>>) {
    // Said here: no machine is woken to say it.
    if (!to.method.includes(request.method))
      return Response.json({ error: `${to.method.join(" or ")} only` }, { status: 405 })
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
