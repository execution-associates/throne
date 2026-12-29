// Who else may talk to a bot, wherever they do it from: through a channel (channels.ts) or signed in at
// the site (guests.ts). Each is a person of the chat that doesn't own the bot, one for each bot and way,
// so that nothing of one conversation is in another.
import type { Db } from "@throne/chat-server/pg"
import type { Chat } from "../../../server/src/chat.ts"
import { HookLimiter } from "../../../server/src/jobs/hook.ts"

export interface Caller {
  readonly channel: string
  readonly outside: string
  readonly name: string
  /** `asked`: the person was, and has not said. */
  readonly state: "asked" | "in" | "out"
  readonly person: string | null
  readonly device: string | null
  readonly said: string | null
  readonly sent: number
  readonly retry: number | null
  readonly tries: number
  readonly asked: number
}

/** What one of them may write, and how much may wait for an answer. */
const rate = { perMinute: 15, burst: 10 }
const mostWaiting = 20
export const mostText = 8000

/** The guests of a bot, as a channel of its own. */
export const peopleOf = (bot: string): string => `people:${bot}`

export type Callers = ReturnType<typeof callersOf>
export function callersOf(db: Db, chat: Chat) {
  const limiter = new HookLimiter(rate)
  const get = (channel: string, outside: string) =>
    db.get<Caller>("SELECT * FROM cloud_callers WHERE channel=? AND outside=?", channel, outside)
  const all = (channel: string) =>
    db.all<Caller>(
      "SELECT * FROM cloud_callers WHERE channel=? ORDER BY asked DESC LIMIT 200",
      channel,
    )
  /** Whether one may write now. */
  const mayWrite = (channel: string, outside: string) => limiter.take(`${channel} ${outside}`) === 0

  /** Puts what one of the let in wrote into the chat; false where too much of theirs waits already. */
  const pass = async (bot: string, caller: Caller, text: string, id: string): Promise<boolean> => {
    const waiting = await db.get<{ n: number }>(
      "SELECT count(*) AS n FROM chat_bot_events WHERE person_id=? AND state IN ('queued','claimed')",
      caller.person!,
    )
    if ((waiting?.n ?? 0) >= mostWaiting) return false
    await chat.store.sendMessage(
      { personId: caller.person!, deviceId: caller.device! },
      bot,
      text.slice(0, mostText),
      id,
    )
    return true
  }

  /** Lets one in, and answers who they are from now on. */
  const admit = (bot: string, caller: Caller): Promise<Caller> =>
    db.tx(async () => {
      const person = caller.person ?? (await chat.store.addPerson(caller.name)).id
      await chat.store.setPersonDisabled(person, false)
      await chat.store.grant(person, bot, false)
      const device =
        caller.device ?? (await chat.store.addDevice(person, caller.channel.split(":")[0]!)).id
      await db.run(
        "UPDATE cloud_callers SET state='in', person=?, device=?, said=NULL WHERE channel=? AND outside=?",
        person,
        device,
        caller.channel,
        caller.outside,
      )
      return { ...caller, state: "in", person, device }
    })
  const refuse = async (caller: Caller): Promise<void> => {
    await db.run(
      "UPDATE cloud_callers SET state='out', said=NULL WHERE channel=? AND outside=?",
      caller.channel,
      caller.outside,
    )
    // Whatever of theirs waits is dropped as it is looked at (chat's `claim`).
    if (caller.person) await chat.store.setPersonDisabled(caller.person, true)
  }
  const invite = async (bot: string, outside: string): Promise<void> => {
    await db.run(
      "INSERT INTO cloud_callers(channel,outside,name,state,asked) VALUES(?,?,?,'out',?) ON CONFLICT(channel,outside) DO NOTHING",
      peopleOf(bot),
      outside,
      outside,
      Date.now(),
    )
    await admit(bot, (await get(peopleOf(bot), outside))!)
  }
  /** Forgets everybody who came one way. */
  const forget = async (channel: string): Promise<void> => {
    for (const { person } of await db.all<Pick<Caller, "person">>(
      "SELECT person FROM cloud_callers WHERE channel=?",
      channel,
    ))
      if (person) await chat.store.setPersonDisabled(person, true)
    await db.run("DELETE FROM cloud_callers WHERE channel=?", channel)
  }
  return { get, all, mayWrite, pass, admit, refuse, invite, forget }
}
