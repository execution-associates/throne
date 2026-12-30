// The door to the cloud machines. Nothing here answers the internet: the site calls it, over a
// binding of Cloudflare's, at an address that names the account it has verified (`machineUrl`), or
// the machine that a webhook or a page's frame is on (`openUrl`). A person's request handed on as it came names
// neither, and is refused.
import { DurableObject, WorkerEntrypoint } from "cloudflare:workers"
import { refuseCrossSite } from "../../server/src/guard.ts"
import type { Env, PeopleHere } from "./guard.ts"
import {
  accountOf,
  askerOf,
  caller,
  machineOf,
  marked,
  type Open,
  openOf,
  pageFiles,
  personOf,
} from "./address.ts"
import { relay } from "./shell/relay.ts"
import { heldSocket, stream, streamed } from "./agents/pages.ts"
export { Guard } from "./guard.ts"
export { Browser } from "./browser/browser.ts"
export { AgentHost } from "./agents/host.ts"
export { Host, Measured, Net } from "./jobs/host.ts"

const missing = () => new Response("not found", { status: 404 })

/**
 * Nothing yet: the class of a later release, by its name, for the containers that jobs' programs run in.
 * Cloudflare takes no Worker without a class that objects of its were made of, so with it one can go
 * back from such a release to this one.
 */
export class Box extends DurableObject<Env> {}

export class Door extends WorkerEntrypoint<Env> {
  override async fetch(request: Request): Promise<Response> {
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
    // A machine's page asks for all its streams over one socket (live-socket.ts); here each is its own.
    if (url.pathname === "/ws/live") return missing()
    // What goes to an open page is looked through by nobody, so it goes to the person's alone.
    if (askerOf(url) === "person") {
      // What is answered here is answered to those who are let in, as the guard does for the rest.
      const no = personOf(url) === undefined ? null : await guard.stranger(url.href)
      if (no) return no
      const held = heldSocket(request, url)
      if (held) return held
      const live = streamed(request, url)
      if (live) return stream(live, guard, url)
      if (url.pathname === "/ws/net/") return relay(request, guard, this.env)
      if (url.pathname === "/ws/browser") return this.look(request, to.account)
    }
    return guard.fetch(new Request(to.url, request))
  }

  /** The person looks at their agents' browser: its pictures pass by nobody else (browser/browser.ts). */
  private async look(request: Request, account: string): Promise<Response> {
    if (request.headers.get("upgrade")?.toLowerCase() !== "websocket")
      return new Response("expected a websocket", { status: 400 })
    const no = await this.env.GUARDS.getByName(account).looks()
    if (no) return no
    return this.env.BROWSERS!.getByName(this.machine(account)).fetch(request)
  }

  /** Ends all that the account's open pages hear, at once: for the site, as somebody signs out. */
  async endStreams(account: string): Promise<void> {
    await this.env.GUARDS.getByName(accountOf(account)).endStreams()
  }

  /**
   * Who may use this machine beside its owner, from now on: all of them, each by an id that says nothing
   * of who they are, which `machineUrl` then names them by; and what the others read as the owner's name.
   * Asked again until it doesn't fail.
   */
  people(account: string, people: PeopleHere): Promise<void> {
    return this.env.GUARDS.getByName(accountOf(account)).people(people)
  }

  // What the site does with a whole machine, by the account it has verified. A machine is made by the
  // first thing asked of it, so none of these is asked for an account that has none.

  /** The machine's id, by which the meter and its own addresses name it. It wakes nobody. */
  machine(account: string): string {
    return this.env.GUARDS.idFromName(accountOf(account)).toString()
  }
  /** Stops all that it does, or lets it go on. */
  rest(account: string, on: boolean): Promise<void> {
    return this.env.GUARDS.getByName(accountOf(account)).rest(on)
  }
  /** Everything it keeps, as a file for its person. */
  everything(account: string): Promise<Response> {
    return this.env.GUARDS.getByName(accountOf(account)).everything()
  }
  /** Deletes everything of it. Asked again until it doesn't fail. */
  forget(account: string): Promise<void> {
    return this.env.GUARDS.getByName(accountOf(account)).forget()
  }

  private async open(request: Request, to: Open): Promise<Response> {
    // Said here: no machine is woken to say it.
    if (!to.method.includes(request.method))
      return Response.json(
        { error: `${to.frame ? to.method.join(" or ") : "POST"} only` },
        { status: 405 },
      )
    const { GUARDS, SEALING_KEY, FRAMES_LIMIT, HOOKS_LIMIT } = this.env
    if (!marked(SEALING_KEY, to)) return missing()
    const limit = to.frame ? FRAMES_LIMIT : HOOKS_LIMIT
    const from = request.headers.get(caller) ?? ""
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
    // Throne's own limit at a push's hook reads it where Cloudflare puts it for one that is reached itself.
    asked.headers.set("cf-connecting-ip", from)
    return GUARDS.get(id).fetch(asked)
  }
}

export default { fetch: missing }
