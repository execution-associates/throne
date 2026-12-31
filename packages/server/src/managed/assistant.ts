// A passkey grants an assistant the person's MCP tools. The machine remembers the level
// with the device key. The site cannot select it on a request.
import type { AssistantLevel } from "@throne/link"
import { callTool, describeTool, encodeTool, encodeToolAnswer, type Tool } from "../mcp.ts"
import type { Person } from "../people.ts"
import type { AskAct } from "./asks.ts"
import { maskFor } from "./masks.ts"
import { actionsHere, toolsHere } from "../people-routes.ts"
import { linkAccess } from "./routes.ts"

/** Frozen for existing Read and Act grants. Full uses the live MCP catalog. */
export const legacyAssistantTools: Readonly<Record<string, "read" | "act">> = {
  // How things stand, and what agents answer, their screens included.
  list_agents: "read",
  get_agent: "read",
  read_agent: "read",
  wait_agent: "read",
  list_hosts: "read",
  list_repos: "read",
  inbox: "read",
  list_docs: "read",
  read_doc: "read",
  // Agents run commands, so these run code on the machine.
  create_agent: "act",
  send_agent: "act",
  // The answers to its own messages alone (replies.ts, callerOwner).
  get_replies: "act",
  interrupt_terminal: "act",
  archive_agent: "act",
  resume_agent: "act",
  answer_question: "act",
  answer_questions: "act",
  // Act is running code here already, and most of what waits is a permission.
  answer_permission: "act",
  inbox_answer: "act",
  inbox_drop: "act",
  create_doc: "act",
  update_doc: "act",
}

export interface AssistantDeps {
  /** Throne's MCP tools, local only for an owner with Full. */
  readonly tools: (local: boolean) => Promise<ReadonlyArray<Tool>>
  /** Runs one as the owner's assistant, over the link: which one, by its device's id. */
  readonly run: <A>(
    assistant: string,
    work: () => Promise<A>,
    who: Person,
    full: boolean,
    signal: AbortSignal,
  ) => Promise<A>
}

const allows = (level: AssistantLevel, name: string, who: Person) => {
  if (level === "full") {
    if (who.owner) return true
    // A guest gets the same actions and redactions as their page over the link.
    if (actionsHere.has(name))
      return (
        actionsHere.get(name) === "everybody" &&
        (linkAccess[name] === "open" || linkAccess[name] === "guests" || name === "get_replies")
      )
    return toolsHere.get(name) === "everybody"
  }
  const needs = Object.hasOwn(legacyAssistantTools, name) ? legacyAssistantTools[name] : undefined
  return needs === "read" || (needs === "act" && level === "act")
}

export interface AssistantCall {
  readonly name: string
  readonly arguments?: Record<string, unknown>
}

/** Arguments that name something. A tool trims these, so what is checked is trimmed before it. */
const names = new Set([
  "ask_id",
  "choice",
  "agent",
  "agent_id",
  "to",
  "terminal",
  "machine",
  "host",
  "parent",
  "message_id",
  "id",
  "doc",
])
/** A call's arguments, put right once: what is looked at is what the tool then gets. */
const argumentsOf = (given: unknown, local: boolean): Record<string, unknown> | undefined =>
  given === undefined || given === null
    ? {}
    : typeof given !== "object" || Array.isArray(given)
      ? undefined
      : local
        ? (given as Record<string, unknown>)
        : Object.fromEntries(
            Object.entries(given).map(([name, value]) => [
              name,
              names.has(name) && typeof value === "string" ? value.trim() : value,
            ]),
          )

/** A call as it was sent, or undefined for what is none. */
const callOf = (body: Uint8Array | undefined): AssistantCall | undefined => {
  try {
    const said = JSON.parse(new TextDecoder().decode(body)) as Partial<AssistantCall> | null
    return typeof said?.name === "string" ? (said as AssistantCall) : undefined
  } catch {
    return undefined
  }
}

const failed = (text: string) => ({ content: [{ type: "text", text }], isError: true })

/** `GET /tools` and `POST /call`: all there is. */
export const serveAssistant = async (
  level: AssistantLevel,
  asked: string,
  body: Uint8Array | undefined,
  {
    assistant,
    acts,
    device,
    who,
    signal,
    flightSignal,
    admitted,
  }: {
    readonly signal: AbortSignal
    readonly flightSignal: () => AbortSignal
    readonly admitted: () => boolean
    readonly assistant: AssistantDeps
    readonly acts: ReadonlyArray<AskAct>
    /** Which assistant it is, and whose. */
    readonly device: string
    readonly who: Person
  },
): Promise<{ readonly status: number; readonly answer: unknown }> => {
  const full = level === "full"
  const local = full && who.owner
  const own = async () =>
    (await assistant.tools(local)).filter((one) => allows(level, one.name, who))
  if (asked === "GET /tools")
    return {
      status: 200,
      answer: {
        level,
        tools: full
          ? (await own()).map((tool) => encodeTool(describeTool(tool)))
          : (await own()).map(({ name, description, inputSchema }) => ({
              name,
              description,
              inputSchema,
              annotations: { readOnlyHint: legacyAssistantTools[name] === "read" },
            })),
      },
    }
  if (asked !== "POST /call") return { status: 404, answer: { error: "not found" } }
  const call = callOf(body)
  if (!call) return { status: 400, answer: { error: "not a call" } }
  const { name } = call
  const tool = (await own()).find((one) => one.name === name)
  if (!tool)
    return {
      status: 200,
      answer: failed(
        level === "read" &&
          legacyAssistantTools[name] === "act" &&
          Object.hasOwn(legacyAssistantTools, name)
          ? "This assistant may only read. Reconnect it for full access."
          : `There is no tool ${name.slice(0, 60)} here.`,
      ),
    }
  const args = argumentsOf(call.arguments, local)
  if (!args) return { status: 400, answer: { error: "not a call" } }
  const ask = args.ask_id
  if (!local && name === "inbox_answer" && typeof ask === "string")
    // A yes that would do something: share a page, say. That is given at the machine.
    for (const act of acts)
      if (args.choice !== act.no && (await act.holds(ask)))
        return { status: 200, answer: failed("This connection cannot approve that request.") }
  // Discovery and approval checks can both outlive the connection.
  const run = <A>(work: () => Promise<A>) =>
    assistant.run(
      device,
      () => {
        if (!admitted()) throw new Error("This assistant is no longer connected.")
        signal.throwIfAborted()
        return work()
      },
      who,
      full,
      signal,
    )
  try {
    if (local)
      return {
        status: 200,
        answer: encodeToolAnswer(
          await run(() =>
            // The connector opens a fresh channel for each poll. Only cancellation, expiry
            // or removal of the grant ends a request whose ID we return to the client.
            callTool(tool, args, name === "model_gateway" ? flightSignal() : signal),
          ),
        ),
      }
    const text = await run(() => tool.run(args, signal))
    return {
      status: 200,
      answer: { content: [{ type: "text", text: plain(text, full ? name : undefined) }] },
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : "It failed."
    return { status: 200, answer: failed(full && !who.owner ? plain(message, name) : message) }
  }
}

/** A tool's answer without the flags a session was launched with, which may hold a token. */
const plain = (text: string, name?: string): string => {
  try {
    return JSON.stringify(maskFor(name, JSON.parse(text)))
  } catch {
    return text
  }
}
