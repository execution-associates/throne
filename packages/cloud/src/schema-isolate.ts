// In the place of the server's gateway/events/schema-isolate.ts: where a machine has a thread it can
// end, here is an isolate with a limit of its own (apps/schema.ts). A pattern that can take for ever
// is refused before it gets there: how much computing an isolate had is only counted in steps.
import type { SchemaCheck } from "../../server/src/gateway/events/schema-check.ts"
import type { Host } from "./jobs/host.ts"

export class SchemaCheckUnfinished extends Error {
  constructor() {
    super("Event schema check did not finish")
  }
}

let host: Pick<Host, "schema"> | undefined
/** What starts the isolate. Once, as the machine starts. */
export const schemasOn = (one: Pick<Host, "schema">): void => {
  host = one
}

/**
 * Whether a regular expression repeats what itself repeats or has a choice, or looks back: what a
 * matcher may have to try in more ways than there is time for. Some harmless ones are among them.
 */
export function slow(pattern: string): boolean {
  // Each open group: whether something in it repeats, or it has a choice.
  const groups: boolean[] = [false]
  /** Whether what was read last is such a group. */
  let last = false
  for (let at = 0; at < pattern.length; at++) {
    const [times] = /^(?:[*+?]|\{\d+(?:,\d*)?\})/.exec(pattern.slice(at)) ?? []
    if (times !== undefined) {
      if (last && times !== "?") return true
      // So many exactly, or one or none, leaves nothing to try again.
      if (!/^(?:\?|\{\d+\})$/.test(times)) groups[groups.length - 1] = true
      at += times.length - 1
      last = false
      continue
    }
    const one = pattern[at]!
    last = one === ")" && groups.length > 1 && groups.pop()!
    if (one === "(") groups.push(false)
    else if (one === "|") groups[groups.length - 1] = true
    else if (one === "\\") {
      if (/[1-9k]/.test(pattern[at + 1] ?? "")) return true
      at++
    } else if (one === "[")
      for (at++; at < pattern.length && pattern[at] !== "]"; at++) if (pattern[at] === "\\") at++
  }
  return false
}
const mostPattern = 1000
const patterns = (node: unknown): boolean => {
  if (Array.isArray(node)) return node.some(patterns)
  if (typeof node !== "object" || node === null) return false
  return Object.entries(node).some(
    ([key, value]) =>
      (key === "pattern" &&
        typeof value === "string" &&
        (value.length > mostPattern || slow(value))) ||
      (key === "patternProperties" &&
        typeof value === "object" &&
        value !== null &&
        Object.keys(value).some((one) => one.length > mostPattern || slow(one))) ||
      patterns(value),
  )
}

export async function check(request: SchemaCheck): Promise<boolean> {
  for (const schema of [request.input, request.payload])
    if (schema && (Buffer.byteLength(JSON.stringify(schema)) > 256 * 1024 || patterns(schema)))
      return false
  if (!host) throw new SchemaCheckUnfinished()
  try {
    return await host.schema(JSON.stringify(request))
  } catch {
    // It took too much: no verdict, and it is asked for again later.
    throw new SchemaCheckUnfinished()
  }
}
