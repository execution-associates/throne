// The site's part of a request, for a test: it says whose it is, which the site does after a sign-in.
import { WorkerEntrypoint } from "cloudflare:workers"
import { hookUrl, machineUrl } from "../src/address.ts"
import type { Asked, Spent } from "../src/agents/model.ts"
import { Net as Outside } from "../src/jobs/host.ts"
export { AgentHost, Door, Guard, Host } from "../src/worker.ts"

interface Env {
  readonly DOOR: {
    fetch(request: Request): Promise<Response>
    endStreams(account: string): Promise<void>
  }
  /** Where the test itself answers, if it does (outside.ts). */
  readonly OUTSIDE?: string
}
export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const whose = request.headers.get("x-test-account")
    if (whose && request.headers.has("x-test-sign-out")) {
      await env.DOOR.endStreams(whose)
      return new Response("out")
    }
    // A webhook's caller is nobody the site knows. All else goes as it came, which the door refuses.
    if (!whose) return env.DOOR.fetch(new Request(hookUrl(request.url) ?? request.url, request))
    return env.DOOR.fetch(new Request(machineUrl(whose, request.url), request))
  },
}

/** The internet, where `*.example.org` is the test's. */
export class Net extends Outside {
  override async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url)
    const { OUTSIDE } = this.env as unknown as Env
    if (!OUTSIDE || !url.hostname.endsWith(".example.org")) return super.fetch(request)
    return fetch(
      new Request(`${OUTSIDE}/web/${url.hostname}${url.pathname}${url.search}`, request),
      {
        redirect: "manual",
      },
    )
  }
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
}
