// The site's part of a request, for a test: it says whose it is, which the site does after a sign-in.
import { WorkerEntrypoint } from "cloudflare:workers"
import { guestUrl, machineUrl, openUrl } from "../src/address.ts"
import type { Asked, Spent } from "../src/agents/model.ts"
import { Net as Real } from "../src/jobs/host.ts"
export { AgentHost, Door, Guard, Host, Measured } from "../src/worker.ts"

/**
 * The internet, for a test, where nobody else is: names under .example are the test's own servers
 * (running.ts), and those under .example.org what its agents reach (outside.ts).
 */
export class Net extends Real {
  protected override out(url: URL, init: RequestInit): Promise<Response> {
    const { HOSTS, OUTSIDE } = this.env as unknown as Env
    const path = url.pathname + url.search
    if (OUTSIDE && url.hostname.endsWith(".example.org"))
      return fetch(`${OUTSIDE}/web/${url.hostname}${path}`, init)
    // The two that a bot's channels are at are the test's own as well.
    if (
      !url.hostname.endsWith(".example") &&
      !/^(api\.telegram\.org|slack\.com)$/.test(url.hostname)
    )
      return Promise.resolve(new Response("a test asks nobody outside", { status: 599 }))
    const headers = new Headers(init.headers)
    headers.set("x-test-host", url.host)
    return fetch(HOSTS + path, { ...init, headers })
  }
}

interface Env {
  readonly DOOR: {
    fetch(request: Request): Promise<Response>
    endStreams(account: string): Promise<void>
    machine(account: string): Promise<string>
    rest(account: string, on: boolean): Promise<void>
    everything(account: string): Promise<Response>
    forget(account: string): Promise<void>
  }
  readonly HOSTS: string
  readonly SITE: string
  readonly PAGES?: string
  /** Where the test itself answers, if it does (outside.ts). */
  readonly OUTSIDE?: string
}
/** What the site does with a whole machine. */
const does: Record<string, (door: Env["DOOR"], whose: string) => Promise<Response>> = {
  machine: async (door, whose) => new Response(await door.machine(whose)),
  everything: (door, whose) => door.everything(whose),
  rest: async (door, whose) => (await door.rest(whose, true), new Response("rests")),
  go: async (door, whose) => (await door.rest(whose, false), new Response("goes on")),
  forget: async (door, whose) => (await door.forget(whose), new Response("forgotten")),
}
export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    // A browser says it by the cookie of its sign-in, as the site's own does.
    const cookie = /(?:^|; )account=([^;]+)/.exec(request.headers.get("cookie") ?? "")?.[1]
    const whose = request.headers.get("x-test-account") ?? cookie
    if (whose && request.headers.has("x-test-sign-out")) {
      await env.DOOR.endStreams(whose)
      return new Response("out")
    }
    const what = does[request.headers.get("x-test-does") ?? ""]
    if (whose && what) return what(env.DOOR, whose)
    if (new URL(request.url).pathname === "/")
      return new Response("<!doctype html><title>throne</title>", {
        headers: { "content-type": "text/html" },
      })
    // A webhook's caller, or a page's frame, is nobody the site knows. All else goes as it came, which the door refuses.
    // Which of its origins it was asked at, where a test has more than one in front of it.
    const { pathname, search } = new URL(request.url)
    const at =
      (request.headers.get("x-test-origin") ?? new URL(request.url).origin) + pathname + search
    // The site knows a guest by a sign-in of their own.
    const guest = request.headers.get("x-test-guest")
    if (guest) {
      const [machine = "", bot = "", email = ""] = guest.split(" ")
      return env.DOOR.fetch(new Request(guestUrl({ machine, bot, email }, request.url), request))
    }
    if (!whose)
      return env.DOOR.fetch(
        new Request(openUrl(at, { site: env.SITE, pages: env.PAGES }) ?? request.url, request),
      )
    // As its sign-in's cookie says, and a token does not.
    const person = request.headers.has("x-test-person") || cookie !== undefined
    return env.DOOR.fetch(new Request(machineUrl(whose, request.url, { person }), request))
  },
}

/** Who counts what is spent: the test. */
export class TestMeter extends WorkerEntrypoint<Env> {
  private async tell(what: string, body: unknown): Promise<string | null> {
    const got = await fetch(`${this.env.OUTSIDE}/meter/${what}`, {
      method: "POST",
      body: JSON.stringify(body),
    })
    if (!got.ok) throw new Error("the meter is down")
    return (await got.json()) as string | null
  }
  may(asked: Asked) {
    return this.tell("may", asked)
  }
  async spent(spent: Spent) {
    await this.tell("spent", spent)
  }
  async limited(of: object) {
    await this.tell("limited", of)
  }
}
/** One from before there were limits to report. */
export class PlainMeter extends WorkerEntrypoint<Env> {
  may() {
    return null
  }
  spent() {}
}
