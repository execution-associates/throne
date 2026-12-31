// These commands exist only on a sealed browser channel. No HTTP or MCP caller can grant them.
import { toBase64url } from "@throne/link"
import { answer, invite, remove } from "./guests.ts"
import { type Identity, IdentityError, keysOf } from "./identity.ts"
import { plainName } from "./pairing.ts"

export const roster = (now: Identity) => ({
  sharing: now.sharing === true,
  people: (now.people ?? []).map((one) => ({
    ...one,
    browsers: now.devices.filter((d) => d.person === one.id && d.kind === "browser").length,
    assistants: now.devices.filter((d) => d.person === one.id && d.kind === "assistant").length,
  })),
  waiting: (now.waiting ?? [])
    .filter((one) => !one.until || one.until > Date.now())
    .map(({ id, name, email, words, until }) => ({
      id,
      name,
      email,
      words,
      until,
    })),
  invitations: (now.invitations ?? [])
    .filter((one) => one.until > Date.now())
    .map(({ id, name, email, until }) => ({ id, name, email, until })),
})

export const changePeople = (now: Identity, action: string, args: Record<string, unknown>) => {
  const id = String(args.id)
  const person = now.people?.find((one) => one.id === id)
  if (action === "invite_person" || action === "invite_browser") {
    if (action === "invite_browser" && !person?.email) throw new IdentityError("Choose a guest.")
    const more = action === "invite_browser" ? person : undefined
    const email =
      more?.email ??
      String(args.email ?? "")
        .trim()
        .toLowerCase()
    if (!email) throw new IdentityError("Give an email address.")
    const name = more?.name ?? plainName(args.name || email.split("@")[0])
    const made = invite(now, name, Date.now(), email, more?.id)
    const carried = { m: now.machine, k: toBase64url(keysOf(now).public), s: made.secret }
    return {
      identity: made.identity,
      link: `${now.site}/open/#join=${Buffer.from(JSON.stringify(carried)).toString("base64url")}`,
    }
  }
  if (action === "answer_person" && typeof args.yes === "boolean")
    return { identity: answer(now, id, args.yes) }
  if (action === "remove_person" && person) return { identity: remove(now, person.name) }
  if (action === "cancel_invitation" && now.invitations?.some((one) => one.id === id))
    return { identity: { ...now, invitations: now.invitations.filter((one) => one.id !== id) } }
  throw new IdentityError("That request is gone.")
}

export const snapshot = (now: Identity) => [
  ...(now.people ?? []).flatMap((one) =>
    one.email && one.invitation ? [{ id: one.invitation, email: one.email, until: null }] : [],
  ),
  ...(now.invitations ?? []).flatMap((one) =>
    one.email && !one.person && one.until > Date.now()
      ? [{ id: one.id, email: one.email, until: one.until }]
      : [],
  ),
  ...(now.waiting ?? []).flatMap((one) =>
    one.email && !one.person && one.invitation && one.until && one.until > Date.now()
      ? [{ id: one.invitation, email: one.email, until: one.until }]
      : [],
  ),
]
