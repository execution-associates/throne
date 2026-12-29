// A connected server's schemas, checked in an isolate apart (jobs/host.ts, `schema`): one can be
// written to take for ever, and Cloudflare then ends that isolate and not the machine.
import { WorkerEntrypoint } from "cloudflare:workers"
import { checkSchemas, type SchemaCheck } from "../../../server/src/gateway/events/schema-check.ts"

Object.defineProperty(globalThis, "caches", { value: undefined })

export default class extends WorkerEntrypoint {
  check(request: string): boolean {
    try {
      return checkSchemas(JSON.parse(request) as SchemaCheck)
    } catch {
      // One that does not compile. Never the peer's words.
      return false
    }
  }
}
