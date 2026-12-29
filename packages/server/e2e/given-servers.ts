// The MCP servers a stand-in agent was started with, reached as the real programs reach them: from
// Claude Code's `--mcp-config` files and omp's `--extension` folders, the variables in their headers
// filled in from the agent's own environment.
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"

interface Server {
  readonly url: string
  readonly headers?: Record<string, string>
}

const given = (args: ReadonlyArray<string>): Record<string, Server> => {
  const files = args.flatMap((one, i) =>
    one.startsWith("--mcp-config=")
      ? [one.slice("--mcp-config=".length)]
      : args[i - 1] === "--extension"
        ? [join(one, ".mcp.json")]
        : [],
  )
  return Object.assign(
    {},
    ...files
      .filter((one) => existsSync(one))
      .map((one) => (JSON.parse(readFileSync(one, "utf8")) as { mcpServers: object }).mcpServers),
  )
}

/** Each one's name, how many tools it lists, and who it says is calling (`whoami`). */
export async function givenServers(args: ReadonlyArray<string>): Promise<string> {
  const said: string[] = []
  for (const [name, { url, headers = {} }] of Object.entries(given(args))) {
    const ask = async <T>(method: string, params: object): Promise<T> => {
      const answer = await fetch(url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          ...Object.fromEntries(
            Object.entries(headers).map(([key, value]) => [
              key,
              value.replace(/\$\{(\w+)\}/g, (_, one: string) => process.env[one] ?? ""),
            ]),
          ),
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      })
      return ((await answer.json()) as { result: T }).result
    }
    await ask("initialize", { protocolVersion: "2025-11-25" })
    const { tools } = await ask<{ tools: Array<{ name: string }> }>("tools/list", {})
    const names = tools.map((one) => one.name)
    const call = async (tool: string, args: object = {}) =>
      JSON.parse(
        (
          await ask<{ content: Array<{ text: string }> }>("tools/call", {
            name: tool,
            arguments: args,
          })
        ).content[0]!.text,
      ) as unknown
    const me = JSON.stringify(await call("whoami")).includes(`"${process.env.HC_TERMINAL_ID}"`)
    const agents = JSON.stringify(await call("list_agents")).includes(process.env.HC_TERMINAL_ID!)
    // By its own folder, and beside itself: throne knows whose it is.
    writeFileSync("seen.md", "# Seen\n")
    const file = (await call("open_file", { path: "seen.md" })) as { path?: string } | string
    const opened = JSON.stringify(file).includes(join(process.cwd(), "seen.md"))
    const twice = names.filter((one, i) => names.indexOf(one) !== i)
    said.push(
      `${name} knows me: ${me}, lists me: ${agents}, asks: ${names.includes("ask_user")}, docs: ${names.includes("create_doc")}, opens: ${opened}, twice: ${twice.length}`,
    )
  }
  return `Given servers: ${said.join("; ") || "none"}.`
}
