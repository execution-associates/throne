// What code mode's search says of the tools there are, and how the code it is given is read: the same
// wherever that code runs.
import type { Definition } from "./codemode-messages.ts"
import { object } from "./protocol.ts"

function schemaType(value: unknown, depth = 0): string {
  if (depth > 12) return "unknown"
  const s = object(value),
    child = (v: unknown) => schemaType(v, depth + 1)
  if (s.$ref || s.allOf || s.not) return "unknown"
  if (Array.isArray(s.enum) && s.enum.length)
    return s.enum.map((v) => JSON.stringify(v)).join(" | ")
  const union = s.oneOf ?? s.anyOf
  if (Array.isArray(union) && union.length) return union.map(child).join(" | ")
  switch (s.type) {
    case "number":
    case "integer":
      return "number"
    case "string":
    case "boolean":
    case "null":
      return s.type
    case "array":
      return `Array<${child(s.items)}>`
    case "object": {
      const required = new Set(Array.isArray(s.required) ? s.required : [])
      return `{ ${Object.entries(object(s.properties))
        .map(([key, v]) => `${JSON.stringify(key)}${required.has(key) ? "" : "?"}: ${child(v)}`)
        .join("; ")} }`
    }
    default:
      return "unknown"
  }
}
/** What was written, as the body of an async function that has `codemode`. */
export function normalize(input: string) {
  const code = input
    .trim()
    .replace(/^```(?:javascript|js|typescript|ts)?\s*/i, "")
    .replace(/```$/, "")
    .trim()
    .replace(/;$/, "")
  if (/^(?:\(\s*)?(?:async\s*)?(?:function\b|(?:\([^)]*\)|[\w$]+)\s*=>)/.test(code))
    return `return (${code}\n)(codemode)`
  if (/^(?:await\s+)?(?:codemode\.|Promise\.)/.test(code) && !code.includes(";"))
    return `return ${code}`
  return code
}

/** Answers `codemode.tools`, `describe` and `search`, as JSON. */
export function lookupIn(tools: ReadonlyArray<Definition>) {
  const index = new Map(tools.map((t) => [t.name, t]))
  return (key: string, value: string): string => {
    if (key === "describe") {
      const t = index.get(value)
      return JSON.stringify(
        t
          ? `declare function ${t.name}(args: ${schemaType(t.inputSchema)}): Promise<unknown>`
          : "unknown",
      )
    }
    if (key === "tools")
      return JSON.stringify(
        tools.length > 100
          ? tools.map(({ name, server, description }) => ({
              name,
              server,
              description: description.split("\n", 1)[0]?.slice(0, 100),
            }))
          : tools,
      )
    const terms = value.toLowerCase().split(/\s+/).filter(Boolean).slice(0, 64)
    const ranked = tools
      .map((tool) => {
        const name = tool.name.toLowerCase(),
          description = tool.description.toLowerCase()
        return {
          tool,
          score: terms.reduce(
            (n, term) => n + (name.includes(term) ? 3 : description.includes(term) ? 1 : 0),
            0,
          ),
        }
      })
      .filter((r) => !terms.length || r.score)
      .sort((a, b) => b.score - a.score)
    const hits = ranked.slice(0, 50).map((r) => r.tool)
    return JSON.stringify({ tools: hits, total: ranked.length, truncated: ranked.length > 50 })
  }
}
