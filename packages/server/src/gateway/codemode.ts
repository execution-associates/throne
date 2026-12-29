import { type Definition, ToolError } from "./codemode-messages.ts"
import { sandbox } from "./codemode-sandbox.ts"
import type { GatewayCodeMode } from "@throne/protocol"
import type { Gateway } from "./catalog.ts"
import type { Caller } from "./registry.ts"
import { object, type Fields, RpcError } from "./protocol.ts"

export function active(mode: GatewayCodeMode, query: string | null) {
  return (
    mode === "enforced" ||
    (mode === "default_on" && query !== "off") ||
    (mode === "opt_in" && query === "search_and_execute")
  )
}
const search = "portal_codemode_search",
  execute = "portal_codemode_execute"
const inputSchema = {
  type: "object",
  properties: { code: { type: "string" } },
  required: ["code"],
  additionalProperties: false,
}
export const codeTools = [
  {
    name: search,
    inputSchema,
    description:
      'Searches available tools by running JavaScript in a sandbox. Use codemode.tools() for a compact list (name, server and first description line for large catalogs), codemode.search(query) for ranked {tools,total,truncated}, and codemode.describe(name) for a TypeScript signature. Example: async () => codemode.search("calendar")',
  },
  {
    name: execute,
    inputSchema,
    description:
      'Calls upstream tools by running JavaScript in a sandbox. Use names from portal_codemode_search, await codemode.<name>(args) or Promise.all, and return JSON. Example: async () => await codemode.docs_find({query:"notes"})',
  },
]
function definitions(rows: Awaited<ReturnType<Gateway["visible"]>>, logs: string[]) {
  const used = new Set<string>()
  return rows.flatMap(({ server, data }) =>
    data.tools
      .toSorted((a, b) =>
        String(a.name) < String(b.name) ? -1 : String(a.name) > String(b.name) ? 1 : 0,
      )
      .map((tool) => {
        const originalName = String(tool.name)
        // The mandatory separator means a full identifier cannot be a JS keyword.
        const base = `${server.id}_${originalName}`
          .replace(/[^a-zA-Z0-9_$]/g, "_")
          .replace(/^(?=\d)/, "_")
        let name = base,
          n = 2
        while (used.has(name)) name = `${base}_${n++}`
        if (name !== base && logs.length < 10)
          logs.push(`Name collision: ${server.id}/${originalName} exposed as ${name}`.slice(0, 400))
        used.add(name)
        return {
          name,
          server: server.id,
          originalName,
          description: String(tool.description ?? ""),
          inputSchema: tool.inputSchema ?? {},
        }
      }),
  )
}
function unwrap(result: Fields) {
  if (result.isError) {
    const text = Array.isArray(result.content)
      ? result.content
          .flatMap((item) => (typeof item?.text === "string" ? [item.text] : []))
          .join("\n")
      : ""
    throw new ToolError(text.slice(0, 2048) || "Upstream tool failed")
  }
  if (result.structuredContent !== undefined) return result.structuredContent
  const content = result.content
  if (!Array.isArray(content) || content.length !== 1 || typeof content[0]?.text !== "string")
    return content
  try {
    return JSON.parse(content[0].text)
  } catch {
    return content[0].text
  }
}
export async function codeCall(gateway: Gateway, caller: Caller, params: Fields) {
  const code = object(params.arguments).code
  if ((params.name !== search && params.name !== execute) || typeof code !== "string")
    throw new RpcError(-32602, "Expected a code mode tool and string code")
  const logs: string[] = [],
    tools = definitions(await gateway.visible(caller), logs)
  const result = await sandbox(
    code,
    tools,
    params.name === execute
      ? async (t, args, signal) =>
          unwrap(
            await gateway.callTool(
              caller,
              t.server,
              t.originalName,
              { arguments: args },
              undefined,
              undefined,
              signal,
            ),
          )
      : undefined,
    gateway.registry.options.codeTimeoutMs,
  )
  const structuredContent = { ...result, logs: [...logs, ...result.logs] }
  return { structuredContent, content: [{ type: "text", text: JSON.stringify(structuredContent) }] }
}
