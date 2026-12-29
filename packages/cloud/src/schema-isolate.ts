// throne checks a peer's schema in an isolate that it can end (gateway/events/schema-isolate.ts).
// Here the whole machine is one, and Cloudflare ends a request that computes for too long.
import { checkSchemas, type SchemaCheck } from "../../server/src/gateway/events/schema-check.ts"

export class SchemaCheckUnfinished extends Error {
  constructor() {
    super("Event schema check did not finish")
  }
}

export async function check(request: SchemaCheck): Promise<boolean> {
  for (const schema of [request.input, request.payload])
    if (schema && Buffer.byteLength(JSON.stringify(schema)) > 256 * 1024) return false
  try {
    return checkSchemas(request)
  } catch {
    // One that does not compile. Never the peer's words.
    return false
  }
}
