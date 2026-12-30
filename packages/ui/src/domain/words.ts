// What is typed and not sent belongs to the agent or bot it is for, and is kept under the id its page
// goes by (`idOf`). That id can be another by the next look: a bot that starts again has a new terminal,
// an agent gets its name, another machine comes to the front and its agents have short names here. So
// the page remembers whose each id was, and what was typed goes along to the one they have now. An
// address, and so an id, is used again: what was typed for the one before is never in the next one's box.
// A half-given answer is of one question, and goes once the id asks another.
import type { Terminal } from "@throne/protocol"
import type { AppModel } from "../model.ts"
import { botOf, idOf, questionsOf } from "./fleet.ts"
import { offMachine, onMachine } from "./machineId.ts"
import { everyTerminal } from "./others.ts"

type Words = Pick<
  AppModel,
  | "world"
  | "drafts"
  | "draftMentions"
  | "draftFiles"
  | "chatFiles"
  | "chatSending"
  | "wordsOf"
  | "picks"
  | "answersOf"
>

/**
 * Whose a terminal's words are, as its own machine calls it: the bot, whichever terminal it is in, or
 * the agent. One that is restarted has a new terminal, and says which was its first
 * (`throne.shareOwner`, page-owner.ts).
 */
const ownerOf = (terminal: Terminal): string => {
  const bot = botOf(terminal)
  return bot === null
    ? (terminal.labels["throne.shareOwner"] ??
        JSON.stringify([offMachine(terminal.address).local, terminal.createdMs]))
    : `bot:${offMachine(bot).local}`
}
/**
 * Where the words wait whose owner has no terminal now, and whose id is another's by now. It begins
 * with a word that no other key does: `bot:` would take its machine after it (`keyOn`).
 */
const asideOf = (id: string, owner: string): string => {
  const { machine } = offMachine(id)
  return machine === undefined ? `was:${owner}` : onMachine(machine, `was:${owner}`)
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
      // One still on its way is told of to the box it was sent from, which goes.
      {
        ...model.chatFiles,
        ...(model.chatFiles[from] && {
          [from]: model.chatFiles[from].map((one) =>
            one.state === "sending"
              ? {
                  ...one,
                  state: "failed" as const,
                  error: "its page was drawn anew meanwhile: attach it again",
                }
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

/**
 * Where what was sent from the box of `id` comes back to, when that was `owner`'s: the same id, or
 * aside where it is another's by now. `wordsFollow` then puts it where that owner is.
 */
export const backTo = <M extends Words>(
  model: M,
  id: string,
  owner: string | undefined,
): { readonly model: M; readonly id: string } => {
  if (owner === undefined || model.wordsOf[id] === undefined || model.wordsOf[id] === owner)
    return { model, id }
  const aside = asideOf(id, owner)
  return { model: { ...model, wordsOf: { ...model.wordsOf, [aside]: owner } }, id: aside }
}

/** The answers begun for a question that the id doesn't ask any more, gone; those of any other stay. */
const answersFollow = <M extends Words>(model: M): M => {
  let next = model
  for (const terminal of everyTerminal(model.world)) {
    const questions = terminal.live ? questionsOf(terminal) : []
    // While it asks nothing nobody sees them, and the same question may be back by the next look.
    if (questions.length === 0) continue
    const id = idOf(terminal)
    const asks = JSON.stringify([ownerOf(terminal), questions])
    const before = next.answersOf[id]
    if (before === asks) continue
    const others = <A>(record: Readonly<Record<string, A>>, prefix: string) =>
      Object.fromEntries(
        Object.entries(record).filter(
          ([key]) => !(key.startsWith(prefix) && /^\d+$/.test(key.slice(prefix.length))),
        ),
      )
    next = {
      ...next,
      ...(before !== undefined && {
        drafts: others(next.drafts, `answer:${id}:`),
        draftFiles: others(next.draftFiles, `answer:${id}:`),
        picks: others(next.picks, `${id}:`),
      }),
      answersOf: { ...next.answersOf, [id]: asks },
    }
  }
  return next
}

/** `model` with everything typed under the id its agent or bot has now. Said again, it changes nothing. */
export const wordsFollow = <M extends Words>(model: M): M => {
  const wordsOf: Record<string, string> = { ...model.wordsOf }
  const now = new Map<string, { readonly id: string; readonly createdMs: number }>()
  let more = false
  let next = answersFollow(model)
  for (const terminal of everyTerminal(model.world)) {
    if (!terminal.live) continue
    const [id, owner] = [idOf(terminal), ownerOf(terminal)]
    const whose = `${machineOf(terminal.address)} ${owner}`
    // Around a restart both can be listed: the newest is the one that shows (`terminalOfBot`).
    const { createdMs } = terminal
    if (createdMs > (now.get(whose)?.createdMs ?? -Infinity)) now.set(whose, { id, createdMs })
    // The one its page goes by, and the one it goes by on a page where another machine is in front.
    for (const one of [id, terminal.address.replaceAll("/", "~")])
      if (wordsOf[one] !== owner) {
        const before = wordsOf[one]
        if (before !== undefined) {
          const aside = asideOf(one, before)
          next = move(next, one, aside)
          next = {
            ...next,
            chatSending: moved(next.chatSending, one, aside, (_, later) => later),
          }
          wordsOf[aside] = before
        }
        wordsOf[one] = owner
        more = true
      }
  }
  if (more) next = { ...next, wordsOf }
  const typed = [
    ...[next.drafts, next.draftFiles].flatMap((record) =>
      Object.keys(record).flatMap((key) => (key.startsWith("chat:") ? [key.slice(5)] : [])),
    ),
    ...Object.keys(next.chatFiles),
  ]
  for (const id of new Set(typed)) {
    const owner = wordsOf[id]
    const to = owner && now.get(`${machineOf(id)} ${owner}`)?.id
    if (to && to !== id) next = move(next, id, to)
  }
  return next
}
