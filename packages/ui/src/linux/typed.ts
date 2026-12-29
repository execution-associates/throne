// What an agent types into a terminal, and what comes of it: one question over the cloud instead of ten.
// The page is beside the terminal, so it is here that somebody looks again and again.

/** What is asked of herdr-core. */
export interface Ask {
  <A>(method: string, params: object): Promise<A>
}
export interface Came {
  /** The screen, without the empty lines below. */
  readonly text: string
  /** Whether the shell waits for the next line; false for a program that goes on, or waits for keys. */
  readonly ended: boolean
}
const shells = new Set(["sh", "ash", "bash", "zsh", "fish", "dash"])
/** What stays until it is left: there is no use in waiting for its end, only until it has drawn. */
const stays = new Set(
  "vi vim nvim nano ed less more man top htop btop python python3 node bun irb lua sqlite3 psql mysql bc ssh telnet ftp tmux screen watch".split(
    " ",
  ),
)
const lookMs = 200
/** A screen that has been still for so long is drawn. */
const stillMs = 800

const lastOf = (text: string) => text.trimEnd().split("\n").at(-1)?.trimEnd() ?? ""
/** Between a line and the next a shell shows its prompt, which ends as it ended before, whatever is in it. */
const prompts = new Map<string, string>()
const ends = "⇒$#%>❯➜λ"

export async function typed(
  ask: Ask,
  { terminal, text, seconds }: { terminal: string; text?: string; seconds: number },
  sleep: (ms: number) => Promise<unknown> = (ms) => new Promise((done) => setTimeout(done, ms)),
  now: () => number = () => performance.now(),
): Promise<Came> {
  const screen = async () =>
    (await ask<{ text?: string }>("terminal.read", { terminal })).text ?? ""
  const program = async () => {
    const { foreground } = await ask<{ foreground?: { name?: string } | null }>("terminal.get", {
      terminal,
    })
    return foreground?.name ?? "sh"
  }
  const waits = (shown: string) => {
    const last = lastOf(shown).at(-1)
    const known = prompts.get(terminal)
    return last !== undefined && (known === undefined ? ends.includes(last) : last === known)
  }
  const began = now()
  if (text !== undefined) {
    const before = await screen()
    const mark = lastOf(before).at(-1)
    if (mark && shells.has(await program()) && ends.includes(mark)) prompts.set(terminal, mark)
    await ask("terminal.send", { terminal, text })
    // The line is echoed first, and the prompt before it is not the one after.
    await sleep(lookMs)
  }
  const until = began + seconds * 1000
  let shown = await screen()
  let since = now()
  for (;;) {
    const name = await program()
    const next = await screen()
    if (next !== shown) since = now()
    shown = next
    const still = now() - since
    // Twice the same, as a shell shows itself for a moment between the programs of one line.
    const ended = shells.has(name) && waits(shown)
    if ((ended && still >= lookMs) || (stays.has(name) && still >= stillMs) || now() >= until)
      return { text: shown.trimEnd(), ended }
    await sleep(lookMs)
  }
}
