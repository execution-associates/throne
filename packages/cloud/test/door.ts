// The site's part of a request, for a test: it says whose it is, which the site does after a sign-in.
import { hookUrl, machineUrl } from "../src/address.ts"
export { Door, Guard, Host, JobNet } from "../src/worker.ts"

interface Env {
  readonly DOOR: { fetch(request: Request): Promise<Response> }
}
export default {
  fetch(request: Request, env: Env): Promise<Response> {
    const whose = request.headers.get("x-test-account")
    // A webhook's caller is nobody the site knows. All else goes as it came, which the door refuses.
    if (!whose) return env.DOOR.fetch(new Request(hookUrl(request.url) ?? request.url, request))
    return env.DOOR.fetch(new Request(machineUrl(whose, request.url), request))
  },
}
