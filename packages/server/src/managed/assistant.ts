// What an assistant that was let in may do: claude.ai, Claude Code, Codex and the like, which reach
// this machine through the site's /mcp. The site reads what they say while it passes it on, so the
// list is short and closed: one of throne's own MCP tools that is not here does not exist for them.
// Never here: a secret's value, who and what reaches throne, letting anybody in, updates, raw
// terminals and files, and a yes to an agent's permission prompt.
import type { AssistantLevel } from "@throne/link"
import type { Tool } from "../mcp.ts"
import type { AskAct } from "./asks.ts"
import { withoutLaunchFlags } from "./masks.ts"

export const assistantTools: Readonly<Record<string, AssistantLevel>> = {
  // How things stand, and what agents answer, their screens included.
  list_agents: "read",
  get_agent: "read",
  read_agent: "read",
  wait_agent: "read",
  get_replies: "read",
  list_hosts: "read",
  list_repos: "read",
  plan: "read",
  needs_me: "read",
  list_tasks: "read",
  get_task: "read",
  inbox: "read",
  list_docs: "read",
  read_doc: "read",
  // Agents run commands, so these run code on the machine.
  create_agent: "act",
  send_agent: "act",
  interrupt_terminal: "act",
  archive_agent: "act",
  resume_agent: "act",
  answer_question: "act",
  inbox_answer: "act",
  inbox_drop: "act",
  add_task: "act",
  update_task: "act",
  create_doc: "act",
  update_doc: "act",
}

export interface AssistantDeps {
  /** Throne's MCP tools, as somebody who is not at this machine has them. */
  readonly tools: () => Promise<ReadonlyArray<Tool>>
  /** Runs one as the owner over the link. */
  readonly run: <A>(work: () => Promise<A>) => Promise<A>
}

const allows = (level: AssistantLevel, name: string) => {
  const needs = Object.hasOwn(assistantTools, name) ? assistantTools[name] : undefined
  return needs === "read" || (needs === "act" && level === "act")
}

export interface AssistantCall {
  readonly name: string
  readonly arguments?: Record<string, unknown>
}

const failed = (text: string) => ({ content: [{ type: "text", text }], isError: true })

/** `GET /tools` and `POST /call`: all there is. */
export const serveAssistant = async (
  level: AssistantLevel,
  asked: string,
  body: Uint8Array | undefined,
  { assistant, acts }: { readonly assistant: AssistantDeps; readonly acts: ReadonlyArray<AskAct> },
): Promise<{ readonly status: number; readonly answer: unknown }> => {
  const own = async () => (await assistant.tools()).filter((one) => allows(level, one.name))
  if (asked === "GET /tools")
    return {
      status: 200,
      answer: {
        tools: (await own()).map(({ name, description, inputSchema }) => ({
          name,
          description,
          inputSchema,
          annotations: { readOnlyHint: assistantTools[name] === "read" },
        })),
      },
    }
  if (asked !== "POST /call") return { status: 404, answer: { error: "not found" } }
  let call: AssistantCall
  try {
    call = JSON.parse(new TextDecoder().decode(body)) as AssistantCall
  } catch {
    return { status: 400, answer: { error: "not a call" } }
  }
  const name = String(call.name)
  const tool = (await own()).find((one) => one.name === name)
  if (!tool)
    return {
      status: 200,
      answer: failed(
        assistantTools[name] === "act" && Object.hasOwn(assistantTools, name)
          ? "This assistant may only read. To let it start and message agents, disconnect it and connect it again with Act."
          : `There is no tool ${name.slice(0, 60)} here.`,
      ),
    }
  const args = call.arguments ?? {}
  if (name === "inbox_answer")
    // A yes that would do something: share a page, say. That is given at the machine.
    for (const act of acts)
      if (args.choice !== act.no && (await act.holds(String(args.ask_id))))
        return { status: 200, answer: failed("This can only be approved at the machine itself.") }
  try {
    const text = await assistant.run(() => tool.run(args))
    return { status: 200, answer: { content: [{ type: "text", text: plain(text) }] } }
  } catch (error) {
    return { status: 200, answer: failed(error instanceof Error ? error.message : "It failed.") }
  }
}

/** A tool's answer without the flags a session was launched with, which may hold a token. */
const plain = (text: string): string => {
  try {
    return JSON.stringify(withoutLaunchFlags(JSON.parse(text)))
  } catch {
    return text
  }
}
