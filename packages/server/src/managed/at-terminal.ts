// Whether a command is a person's own, typed at the machine's terminal. Who has access changes by
// their word alone: not by an agent's or a bot's running the same command, which has no terminal of
// its own and says by its environment and its parents what it is.
//
// It holds a program that does as it is told. One that sets out to get round it runs as the owner's
// own user, and can write the files this guards: on a machine of one's own there is no wall
// (docs/development.md, Who uses a machine).
import { userInfo } from "node:os"
import { readFileSync } from "node:fs"

/** What a session of an agent or a bot carries, and what it starts inherits. */
const agentsMarks = [
  "CLAUDECODE",
  "CLAUDE_CODE_SESSION_ID",
  "THRONE_SESSION",
  "OMPCODE",
  "CODEX_SANDBOX",
  "AI_AGENT",
]
const agents = /^(claude|omp|codex|pi)$/

/** The names of this process's parents, as the system has them; none where it says nothing. */
const parents = (): ReadonlyArray<string> => {
  const names: string[] = []
  for (let pid = process.ppid; pid > 1 && names.length < 32;) {
    try {
      names.push(readFileSync(`/proc/${pid}/comm`, "utf8").trim())
      pid = Number(/^PPid:\s*(\d+)/m.exec(readFileSync(`/proc/${pid}/status`, "utf8"))?.[1] ?? 0)
    } catch {
      break
    }
  }
  return names
}

export const atOwnTerminal = ({
  account = userInfo().username,
  env = process.env,
  tty = Boolean(process.stdin.isTTY && process.stdout.isTTY),
  above = parents,
}: {
  account?: string
  env?: Readonly<Record<string, string | undefined>>
  tty?: boolean
  above?: () => ReadonlyArray<string>
} = {}): boolean =>
  account !== "agents" &&
  tty &&
  agentsMarks.every((mark) => !env[mark]) &&
  !above().some((name) => agents.test(name))
