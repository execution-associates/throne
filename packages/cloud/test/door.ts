// The site's part of a request, for a test: it says whose it is, which the site does after a sign-in.
import { hookUrl, machineUrl } from "../src/address.ts"
export { Door, Guard, Host, Net } from "../src/worker.ts"

interface Env {
  readonly DOOR: {
    fetch(request: Request): Promise<Response>
    machine(account: string): Promise<string>
    rest(account: string, on: boolean): Promise<void>
    everything(account: string): Promise<Response>
    forget(account: string): Promise<void>
  }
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
  fetch(request: Request, env: Env): Promise<Response> {
    const whose = request.headers.get("x-test-account")
    // A webhook's caller is nobody the site knows. All else goes as it came, which the door refuses.
    if (!whose) return env.DOOR.fetch(new Request(hookUrl(request.url) ?? request.url, request))
    const what = does[request.headers.get("x-test-does") ?? ""]
    if (what) return what(env.DOOR, whose)
    return env.DOOR.fetch(new Request(machineUrl(whose, request.url), request))
  },
}
