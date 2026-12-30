// The site's part of a request, for a test: it says whose it is, which the site does after a sign-in.
import { WorkerEntrypoint } from "cloudflare:workers"
import { connect } from "cloudflare:sockets"
import { machineUrl, openUrl } from "../src/address.ts"
import { times } from "../src/browser/browser.ts"
import { outside } from "../src/shell/relay.ts"
import type { Asked, Spent } from "../src/agents/model.ts"
import type { OwnTerms } from "../src/limits.ts"
import { Net as Real } from "../src/jobs/host.ts"
import { Guard as RealGuard } from "../src/guard.ts"
export { AgentHost, Browser, Door, Host, Measured } from "../src/worker.ts"
/** A guard that a test can have begun anew, as a deploy does. */
export class Guard extends RealGuard {
  crash(): void {
    this.ctx.abort("begun anew")
  }
}

// The shell's internet: three names, and one server behind each public address, the test's own.
outside.addresses = async (name) =>
  // As many public addresses as a test asks for: each is that server too.
  name.startsWith("n-")
    ? [`93.184.217.${name.split(/[-.]/)[1]}`]
    : ({
        "tides.example.org": ["93.184.216.34"],
        // The origin of agents' pages, in the shell's tests.
        "pages.example.org": ["93.184.216.34"],
        "inside.example.org": ["10.0.0.7"],
        "both.example.org": ["93.184.216.34", "127.0.0.1"],
        // A name that is an address, and nobody's.
        "93-184-216-34.nip.io": ["93.184.216.34"],
      }[name] ?? [])
let behind = 0
outside.dial = (address, port) => {
  if (!/^93\.184\.21[67]\./.test(address)) throw new Error(`a test dialled ${address}:${port}`)
  return connect(
    { hostname: "127.0.0.1", port: behind },
    { allowHalfOpen: true, secureTransport: "off" },
  ) as never
}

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
    if (!url.hostname.endsWith(".example"))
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
    network(account: string, on: boolean): Promise<void>
  }
  readonly GUARDS: { getByName(name: string): { crash(): Promise<void> } }
  readonly HOSTS: string
  readonly SITE: string
  readonly PAGES?: string
  /** Where the test itself answers, if it does (outside.ts). */
  readonly OUTSIDE?: string
  /** And for the shell, over TCP. */
  readonly TCP?: string
  /** Where its browsers are, and how long they last (browser.test.ts). */
  readonly CHROME?: string
  readonly TIMES?: string
}
/** What the site does with a whole machine. */
const does: Record<string, (door: Env["DOOR"], whose: string) => Promise<Response>> = {
  machine: async (door, whose) => new Response(await door.machine(whose)),
  everything: (door, whose) => door.everything(whose),
  rest: async (door, whose) => (await door.rest(whose, true), new Response("rests")),
  go: async (door, whose) => (await door.rest(whose, false), new Response("goes on")),
  forget: async (door, whose) => (await door.forget(whose), new Response("forgotten")),
  "net-off": async (door, whose) => (await door.network(whose, false), new Response("off")),
  "net-on": async (door, whose) => (await door.network(whose, true), new Response("on")),
}
export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    behind = Number(env.TCP)
    if (env.TIMES) Object.assign(times, JSON.parse(env.TIMES))
    // A browser says it by the cookie of its sign-in, as the site's own does.
    const cookie = /(?:^|; )account=([^;]+)/.exec(request.headers.get("cookie") ?? "")?.[1]
    const whose = request.headers.get("x-test-account") ?? cookie
    if (whose && request.headers.has("x-test-sign-out")) {
      await env.DOOR.endStreams(whose)
      return new Response("out")
    }
    if (whose && request.headers.get("x-test-does") === "crash") {
      await env.GUARDS.getByName(whose)
        .crash()
        .catch(() => undefined)
      return new Response("begun anew")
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
  async browser(of: object) {
    return (await this.tell("browser", of)) as unknown as OwnTerms | null
  }
  async browsed(of: object) {
    await this.tell("browsed", of)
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

/** Stands for Browser Run: each browser is a Chrome of the test's. */
export class TestBrowsers extends WorkerEntrypoint<Env> {
  private ask(what: string): Promise<Response> {
    return fetch(`${this.env.CHROME}/${what}`)
  }
  async acquire(): Promise<{ sessionId: string }> {
    const got = await this.ask("acquire")
    if (!got.ok) throw new Error("429: too many browsers")
    return (await got.json()) as { sessionId: string }
  }
  async closeSession(id: string): Promise<void> {
    if (!(await this.ask(`close/${id}`)).ok) throw new Error("Browser Run did not close it")
  }
  override async fetch(request: Request): Promise<Response> {
    const got = await this.ask(`where/${new URL(request.url).pathname.split("/").at(-1)}`)
    return got.ok ? fetch(await got.text(), request) : got
  }
}
