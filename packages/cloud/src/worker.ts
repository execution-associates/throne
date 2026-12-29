// The door to the cloud machines. Nothing here answers the internet: the site calls it, over a
// binding of Cloudflare's, at an address that names the account it has verified (`machineUrl`).
// A person's request handed on as it came names none, and is refused.
import { WorkerEntrypoint } from "cloudflare:workers"
import type { Env } from "./guard.ts"
import { machineOf } from "./address.ts"
export { Guard } from "./guard.ts"

export class Door extends WorkerEntrypoint<Env> {
  override fetch(request: Request): Response | Promise<Response> {
    const to = machineOf(request.url)
    if (!to) return new Response("not found", { status: 404 })
    return this.env.GUARDS.getByName(to.account).fetch(new Request(to.url, request))
  }
}

export default {
  fetch: () => new Response("not found", { status: 404 }),
}
