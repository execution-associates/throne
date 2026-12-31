// Who speaks. What the person types on throne's own page is theirs, and only that: it can give an
// agent an address to read, allow something, and start its count of turns anew. An MCP client signed
// in as them, an agent, a job and an answer that throne passes on are somebody else.
//
// To a bot, words come in many ways, and `whoSaid` alone tells whose they are: by the row they came as,
// which throne wrote, and never by anything in them. What follows from it is one table, `voices`.
import { AsyncLocalStorage } from "node:async_hooks"

export interface Speaker {
  /** `person`: typed on their page. `answer`: their answer to an ask, in throne's words. */
  readonly by: "person" | "answer" | "other"
  /** How many agents and jobs, each started by the one before, lead here from the person. */
  readonly depth: number
  /** What is said is a line of throne's own, around what somebody else said (marks.ts). */
  readonly own?: true
  /** The person did what it waited for: it goes on as whose turn it was. */
  readonly same?: true
  /**
   * What the page said of whether this also lets the agent act in the person's own Chrome: true where
   * it showed them that and they left it so, false where it doesn't. Unsaid, the machine judges.
   */
  readonly lets?: boolean
}
/** What throne's page adds to an address where the person left that so (ui/src/now/OwnChromeLine.ts). */
export const letsMark = "own_chrome"
/**
 * What it says for yes. Any other word is a no: a page from before it marked its buttons says 1, of a
 * tick that showed less than it does now.
 */
export const letsYes = "2"
const nobody: Speaker = { by: "other", depth: 0 }
const speaking = new AsyncLocalStorage<Speaker>()

export const speaker = (): Speaker => speaking.getStore() ?? nobody
export const speakAs = <A>(who: Partial<Speaker>, work: () => A): A =>
  speaking.run({ ...nobody, ...who }, work)

/** Past this, agents and jobs that start each other come to an end. */
export const mostDeep = 4

/** Whose word something is that reaches a bot. */
export type Voice =
  | "person"
  | "answer"
  | "program"
  | "agent"
  | "job"
  | "service"
  | "throne"
  /** Nothing says whose it is: it is not the person's. */
  | "unknown"
export interface Said {
  readonly voice: Voice
  /** Which agent or job. */
  readonly name?: string
  readonly depth: number
}
/** What follows from whose word it is. */
export const voices: Readonly<
  Record<
    Voice,
    {
      /** As whom it is said into the conversation: what it opens and allows, and who waits for it. */
      readonly by: Speaker["by"]
      /** Whether the bot is told that it is the one it works for: `is_owner`. */
      readonly owner: boolean
      /** Counted by the day (limits.ts, `bot_turns`). */
      readonly counted: boolean
      /** How it stands before the words where a conversation is summed up. */
      readonly told: string
    }
  >
> = {
  person: { by: "person", owner: true, counted: false, told: "OWNER" },
  answer: { by: "answer", owner: true, counted: false, told: "OWNER ANSWERED" },
  // On the person's behalf, by an assistant or a client that holds their token: not what they typed.
  program: { by: "other", owner: true, counted: true, told: "A PROGRAM OF THE OWNER'S" },
  agent: { by: "other", owner: false, counted: true, told: "ANOTHER AGENT" },
  job: { by: "other", owner: false, counted: true, told: "A JOB" },
  service: { by: "other", owner: false, counted: true, told: "CAME IN FROM OUTSIDE" },
  throne: { by: "other", owner: false, counted: false, told: "THRONE" },
  unknown: { by: "other", owner: false, counted: true, told: "SOMEBODY" },
}
/** Those whose words are the person's own, kept as that however old they are. */
export const persons: ReadonlySet<string> = new Set(["person", "answer"])

/** What throne wrote down of something that waits for a bot. */
export interface Row {
  readonly kind: string
  readonly device_id: string | null
  /** What a message, or an external event, was sent under. */
  readonly sent_as: string | null
  /** Of a job of a bot's: how many agents and jobs led to its being made. */
  readonly made?: number | null
}
/**
 * `page`: the device that throne's own page is in the chat. `noted`: who sent something under a name
 * that only throne gives (bots.ts, `noteOf`).
 */
export function whoSaid(
  row: Row,
  page: string | undefined,
  noted: (sentAs: string) => Said | undefined,
): Said {
  const note = row.sent_as === null ? undefined : noted(row.sent_as)
  switch (row.kind) {
    case "message":
      if (row.device_id !== null && row.device_id === page) return { voice: "person", depth: 0 }
      return note ?? { voice: "unknown", depth: 0 }
    // A connected client's answer counts as the person's own, including for Chrome.
    // The extension still decides which sites it can use.
    case "ask_answered":
      return { voice: "answer", depth: 0 }
    case "job":
      return { voice: "job", depth: (row.made ?? 0) + 1 }
    case "external":
      return { voice: "service", depth: 0 }
    default:
      return { voice: "throne", depth: 0 }
  }
}
