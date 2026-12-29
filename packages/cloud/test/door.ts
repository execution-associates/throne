// The site's part of a request, for a test: it says whose it is, which the site does after a sign-in.
import { machineUrl } from "../src/address.ts"
export { Door, Guard } from "../src/worker.ts"

interface Env {
  readonly DOOR: { fetch(request: Request): Promise<Response> }
}
export default {
  fetch(request: Request, env: Env): Promise<Response> {
    const whose = request.headers.get("x-test-account")
    // As it came, which is what the door has to refuse.
    if (!whose) return env.DOOR.fetch(request)
    return env.DOOR.fetch(new Request(machineUrl(whose, request.url), request))
  },
}
