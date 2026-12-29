// The door to the cloud machines. Nothing here answers the internet: the site calls it, over a
// binding of Cloudflare's, at an address that names the account it has verified (`machineUrl`), or
// the machine a job's webhook is on (`hookUrl`). A person's request handed on as it came names
// neither, and is refused.
import { WorkerEntrypoint } from "cloudflare:workers"
import type { Env } from "./guard.ts"
import { hookOf, isAccount, machineOf } from "./address.ts"
export { Guard } from "./guard.ts"
export { Host, Net } from "./jobs/host.ts"

const own = (account: string): string => {
  if (!isAccount(account)) throw new Error("not an account's id")
  return account
}
const missing = () => new Response("not found", { status: 404 })

export class Door extends WorkerEntrypoint<Env> {
  override fetch(request: Request): Response | Promise<Response> {
    const hook = hookOf(request.url)
    if (hook) return this.hook(request, hook)
    const to = machineOf(request.url)
    if (!to) return missing()
    return this.env.GUARDS.getByName(to.account).fetch(new Request(to.url, request))
  }

  // What the site does with a whole machine, by the account it has verified. A machine is made by the
  // first thing asked of it, so none of these is asked for an account that has none.

  /** The machine's id, by which a webhook's address names it (address.ts). It wakes nobody. */
  machine(account: string): string {
    return this.env.GUARDS.idFromName(own(account)).toString()
  }
  /** Stops all that it does, or lets it go on. */
  rest(account: string, on: boolean): Promise<void> {
    return this.env.GUARDS.getByName(own(account)).rest(on)
  }
  /** Everything it keeps, as a file for its person. */
  everything(account: string): Promise<Response> {
    return this.env.GUARDS.getByName(own(account)).everything()
  }
  /** Deletes everything of it. */
  forget(account: string): Promise<void> {
    return this.env.GUARDS.getByName(own(account)).forget()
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
