// Somebody whom the person let talk to one bot, signed in to the site by themselves. The site's door
// alone says who they are (address.ts, `guestUrl`), by an address of theirs that it verified; the person
// has named that same address here, or there is nothing. They read and write their own conversation with
// that one bot, in words, and reach nothing else: no other route of the machine's knows them.
import { Schema } from "effect"
import { action, ActionError, type ThroneAction } from "../../../server/src/actions.ts"
import type { Chat } from "../../../server/src/chat.ts"
import { HookLimiter, readCapped } from "../../../server/src/jobs/hook.ts"
import { type Caller, type Callers, peopleOf } from "./callers.ts"

const email = /^[^\s@<>"']{1,64}@[^\s@<>"']{1,190}$/
const said = Schema.Struct({ text: Schema.String, client_id: Schema.String })
const bodyCap = 64 * 1024

export interface GuestsDeps {
  readonly chat: Chat
  readonly callers: Callers
  /** Where a guest opens a bot, without its name; undefined where the site has no such page. */
  readonly page: string | undefined
  readonly changing: <A>(work: () => Promise<A>) => Promise<A>
  readonly onlyThem: () => void
}

export function cloudGuests({ chat, callers, page, changing, onlyThem }: GuestsDeps) {
  const door = new HookLimiter({ perMinute: 240, burst: 60 })
  const no = (status: number, error: string) => Response.json({ error }, { status })
  const addressed = (given: string) => {
    const one = given.trim().toLowerCase()
    if (!email.test(one)) throw new ActionError("that is no email address")
    return one
  }
  const people = async (bot: string) =>
    (await callers.all(peopleOf(bot)))
      .filter((one) => one.state === "in")
      .map((one) => ({ email: one.outside, invited_at: new Date(one.asked).toISOString() }))

  const S = Schema
  const actions: ReadonlyArray<ThroneAction> =
    page === undefined
      ? []
      : [
          action({
            name: "list_bot_people",
            description: "Who may use a bot besides the person, and where they open it.",
            method: "GET",
            path: "bots/:name/people",
            input: S.Struct({ name: S.String }),
            run: async ({ name }) => ({
              people: await people(name),
              url: `${page}/${encodeURIComponent(name)}`,
              access: { app: "", drifted: false },
            }),
          }),
          action({
            name: "invite_bot_person",
            description:
              "Invite someone to a bot by email: they sign in with it at the bot's address, and have a conversation of their own with it and nothing else. Only the person does it, on throne's page.",
            method: "POST",
            path: "bots/:name/people",
            input: S.Struct({ name: S.String, email: S.String }),
            run: async ({ name, email: given }) => {
              onlyThem()
              const one = addressed(given)
              await chat.store.botByName(name)
              await changing(() => callers.invite(name, one))
              return { people: await people(name) }
            },
          }),
          action({
            name: "remove_bot_person",
            description:
              "Remove someone from a bot: it is closed to them at once. Only the person does it, on throne's page.",
            method: "DELETE",
            path: "bots/:name/people/:email",
            input: S.Struct({ name: S.String, email: S.String }),
            run: async ({ name, email: given }) => {
              onlyThem()
              const one = await callers.get(peopleOf(name), addressed(given))
              if (one) await changing(() => callers.refuse(one))
              return { people: await people(name) }
            },
          }),
        ]

  /** What a guest asked, `path` being what follows `/api/chat/`. */
  const serve = async (request: Request, bot: string, who: string, path: string) => {
    if (door.take(`${bot} ${who}`) > 0) return no(429, "too many requests")
    const guest: Caller | undefined =
      page === undefined ? undefined : await callers.get(peopleOf(bot), who)
    // One that nobody let in is told no more than of a bot that isn't there.
    if (guest?.state !== "in" || path !== `bots/${bot}/messages`) return no(404, "not found")
    if (request.method === "GET")
      return chat.app.person(request, { personId: guest.person!, deviceId: guest.device! }, [
        "bots",
        bot,
        "messages",
      ])
    if (request.method !== "POST") return no(405, "GET or POST only")
    const bytes = await readCapped(request, bodyCap)
    if (bytes === "too big") return no(413, "that is too long")
    let given: typeof said.Type
    try {
      given = Schema.decodeUnknownSync(said)(JSON.parse(new TextDecoder().decode(bytes)))
    } catch {
      return no(400, "text and client_id are needed")
    }
    if (given.text.trim() === "" || given.client_id.length > 100)
      return no(400, "text and client_id are needed")
    const taken = await changing(() =>
      callers.pass(bot, guest, given.text, `guest:${given.client_id}`),
    )
    return taken
      ? Response.json({ taken: true }, { status: 202 })
      : no(429, "wait for an answer to what you wrote before")
  }
  return { actions, serve }
}
