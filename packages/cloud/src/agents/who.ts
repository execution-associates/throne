// Who speaks. What the person types on throne's own page is theirs, and only that: it can give an
// agent an address to read, allow something, and start its count of turns anew. An MCP client signed
// in as them, an agent, a job and an answer that throne passes on are somebody else.
import { AsyncLocalStorage } from "node:async_hooks"

export interface Speaker {
  /** `person`: typed on their page. `answer`: their answer to an ask, in throne's words. */
  readonly by: "person" | "answer" | "other"
  /** How many agents and jobs, each started by the one before, lead here from the person. */
  readonly depth: number
}
const nobody: Speaker = { by: "other", depth: 0 }
const speaking = new AsyncLocalStorage<Speaker>()

export const speaker = (): Speaker => speaking.getStore() ?? nobody
export const speakAs = <A>(who: Partial<Speaker>, work: () => A): A =>
  speaking.run({ ...nobody, ...who }, work)

/** Past this, agents and jobs that start each other come to an end. */
export const mostDeep = 4
