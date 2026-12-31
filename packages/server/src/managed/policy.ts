// Every route this throne has, by method, with what the link makes of it: one line each, from
// the routes as they were registered. A checked-in copy (test/managed/policy.txt) holds the
// decisions a person made, and the journey compares the two, so a new route, or a new method on
// an old one, fails until somebody has decided on it.
import type { ThroneAction } from "../actions.ts"
import type { Registered } from "../http.ts"
import { decide, linkRoutes } from "./routes.ts"

const methods = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"] as const

/** An address the pattern matches; below a wildcard, one that nothing lists. */
const example = (pattern: string) =>
  pattern.replaceAll(/:\w+/g, "x1").replace(/\*$/, "not/a/listed/address")

export const policyLines = (
  registered: ReadonlyArray<Registered>,
  actions: ReadonlyArray<ThroneAction>,
): ReadonlyArray<string> => {
  const lines = new Set<string>()
  const add = (method: string, pattern: string) => {
    const decision = decide(method, example(pattern), actions)
    const guests = !decision.ok && decide(method, example(pattern), actions, true).ok
    lines.add(
      `${pattern} ${method} ${decision.ok ? "open" : `refused: ${decision.why}${guests ? ", open to guests" : ""}`}`,
    )
  }
  for (const { method, path } of registered)
    for (const one of method === "*" ? methods : [method]) add(one, path)
  // What a wildcard's handler tells apart by itself: each address the link lists below it.
  for (const { path } of linkRoutes) for (const one of methods) add(one, `/api/${path}`)
  return [...lines].sort()
}

/** Chat's own table of the person's actions, as the addresses throne serves them at. */
export const chatRoutes = (
  actions: ReadonlyArray<{ readonly method: string; readonly path: string }>,
) => actions.map(({ method, path }) => ({ method, path: `/api/chat/${path}` }))
