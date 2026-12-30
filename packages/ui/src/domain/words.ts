// What is typed and not sent belongs to the agent or bot it is for, and is kept under the id its page
// goes by (`idOf`). That id can be another by the next look: a bot that starts again has a new terminal,
// an agent gets its name, another machine comes to the front and its agents have short names here. So
// the page remembers whose each id was, and what was typed goes along to the one they have now.
import type { Terminal } from "@throne/protocol"
import type { AppModel } from "../model.ts"
import { botOf, idOf } from "./fleet.ts"
import { offMachine } from "./machineId.ts"
import { everyTerminal } from "./others.ts"

type Words = Pick<
  AppModel,
  "world" | "drafts" | "draftMentions" | "draftFiles" | "chatFiles" | "wordsOf"
>

/** Whose a terminal's words are, as its own machine calls it: the bot, whichever terminal it is in, or the terminal. */
const ownerOf = (terminal: Terminal): string => {
  const bot = botOf(terminal)
  return bot === null ? offMachine(terminal.address).local : `bot:${offMachine(bot).local}`
}
const machineOf = (id: string) => offMachine(id).machine ?? ""

const without = <A>(record: Readonly<Record<string, A>>, key: string): Record<string, A> => {
  const { [key]: _, ...rest } = record
  return rest
}

/** Under `to` what was under `from`, before what is there already. */
const moved = <A>(
  record: Readonly<Record<string, A>>,
  from: string,
  to: string,
  join: (was: A, is: A) => A,
): Readonly<Record<string, A>> => {
  const was = record[from]
  if (was === undefined) return record
  const is = record[to]
  return { ...without(record, from), [to]: is === undefined ? was : join(was, is) }
}

const move = <M extends Words>(model: M, from: string, to: string): M => {
  const [was, is] = [`chat:${from}`, `chat:${to}`]
  return {
    ...model,
    drafts: moved(model.drafts, was, is, (a, b) =>
      a.trim() === "" ? b : b.trim() === "" ? a : `${a}\n\n${b}`,
    ),
    draftMentions: moved(model.draftMentions, was, is, (a, b) => ({ ...a, ...b })),
    draftFiles: moved(model.draftFiles, was, is, (a, b) => [...a, ...b]),
    chatFiles: moved(
      // One still on its way is told of under the id it was sent from.
      {
        ...model.chatFiles,
        ...(model.chatFiles[from] && {
          [from]: model.chatFiles[from].map((one) =>
            one.state === "sending"
              ? { ...one, state: "failed" as const, error: "it started again meanwhile" }
              : one,
          ),
        }),
      },
      from,
      to,
      (a, b) => [...a, ...b],
    ),
  }
}

/** `model` with everything typed under the id its agent or bot has now. Said again, it changes nothing. */
export const wordsFollow = <M extends Words>(model: M): M => {
  const wordsOf: Record<string, string> = { ...model.wordsOf }
  const now = new Map<string, string>()
  let more = false
  for (const terminal of everyTerminal(model.world)) {
    if (!terminal.live) continue
    const [id, owner] = [idOf(terminal), ownerOf(terminal)]
    now.set(`${machineOf(terminal.address)} ${owner}`, id)
    // The one its page goes by, and the one it goes by on a page where another machine is in front.
    for (const one of [id, terminal.address.replaceAll("/", "~")])
      if (wordsOf[one] !== owner) {
        wordsOf[one] = owner
        more = true
      }
  }
  let next = more ? { ...model, wordsOf } : model
  const typed = [
    ...[model.drafts, model.draftFiles].flatMap((record) =>
      Object.keys(record).flatMap((key) => (key.startsWith("chat:") ? [key.slice(5)] : [])),
    ),
    ...Object.keys(model.chatFiles),
  ]
  for (const id of new Set(typed)) {
    const owner = wordsOf[id]
    const to = owner && now.get(`${machineOf(id)} ${owner}`)
    if (to && to !== id) next = move(next, id, to)
  }
  return next
}
