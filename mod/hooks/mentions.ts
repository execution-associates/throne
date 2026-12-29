// What a throne:// link in the person's message is, for the session that reads it.
// Throne's chat writes one for each agent, bot, machine, Claude model or omp role the
// person picks with "@" (packages/ui/src/domain/mentions.ts). A model of another provider
// needs no word here: it is Claude Code's own agent mention, or omp's `^` one.
// The omp extension is given the same note (packages/server/src/omp-live.ts).

export const MENTION_NOTE = [
  "The person picked something of throne's by name in this message; each is a throne:// link.",
  "- throne://machine/<name>: a machine. Have that work done there: start an agent on it with throne's `create_agent` (`host`: the name), or run it there yourself over ssh.",
  "- throne://agent/<address>: a running agent. Hand it its part with `send_agent` (`agent`: the address).",
  "- throne://bot/<name>: a bot. Hand it its part with `send_bot` (`name`).",
  "- throne://model/claude/<alias>: a Claude model. Give that work to a subagent with that `model`.",
  "- throne://model/omp/@<role>: one of omp's model roles; the model it is in this session is said below. Give that work to a subagent with that exact `model`. If your subagent tool takes no `model`, use an ordinary subagent and tell the person that omp's setting `task.perCallModel` is off, so it did not run on that model.",
  "These are throne's MCP tools; search for them if they are deferred. With none, POST JSON to throne itself: $THRONE_URL/api/agents (`prompt`, `host`, and `project` or `scratch`), /api/agents/send (`agent`, `message`), /api/bots/<name>/say (`text`).",
].join("\n")

/** The note for a prompt that names something of throne's, or none. */
export function mentionContext(text: unknown): string[] {
  return typeof text === "string" && /\]\(throne:\/\/(?:model|agent|bot|machine)\//.test(text)
    ? [MENTION_NOTE]
    : []
}
