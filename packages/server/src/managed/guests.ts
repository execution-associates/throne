// Letting somebody else in to a machine (identity.ts keeps it, in guests.json). The owner makes an
// invitation and sends its link themselves; whoever opens it proves its secret over their own sealed
// channel and shows their passkey, and then waits, with nothing open to them; the owner compares six
// words with them and says yes. The site can't put anybody of its own there: it never sees the secret.
//
// Each of these takes an identity and answers the one that is to be there; a refusal throws, which
// leaves the file as it was.
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto"
import { fromBase64url, type Passkey, toBase64url } from "@throne/link"
import { readsAs } from "../people.ts"
import { type Identity, IdentityError } from "./identity.ts"

/** How long an invitation runs. */
export const invitationMs = 7 * 24 * 60 * 60_000
/** How many others a machine takes, those invited and waiting among them. */
export const mostGuests = 4

const standing = (identity: Identity, now: number) =>
  (identity.invitations ?? []).filter((one) => one.until > now)

const sharingOn = (identity: Identity) => {
  if (!identity.sharing)
    throw new IdentityError("Sharing is off for this machine: throne people on turns it on.")
}

export const invite = (
  identity: Identity,
  name: string,
  now = Date.now(),
): { identity: Identity; id: string; secret: string } => {
  sharingOn(identity)
  const invitations = standing(identity, now)
  const taken = [
    "Owner",
    ...(identity.people ?? []).map((one) => one.name),
    ...invitations.map((one) => one.name),
    ...(identity.waiting ?? []).map((one) => one.name),
  ]
  if (readsAs(name) === "" || taken.some((one) => readsAs(one) === readsAs(name)))
    throw new IdentityError(`${name} is taken, or is no name: give them one of their own.`)
  if (taken.length - 1 >= mostGuests)
    throw new IdentityError(`A machine takes ${mostGuests} others. Remove one first.`)
  const id = `i_${toBase64url(randomBytes(6))}`
  const secret = toBase64url(randomBytes(32))
  return {
    identity: {
      ...identity,
      invitations: [...invitations, { id, name, secret, until: now + invitationMs }],
    },
    id,
    secret,
  }
}

/** The invitation whose secret this is the proof of, over that very channel. */
export const invitationFor = (
  identity: Identity,
  mac: string,
  binding: Uint8Array,
  now = Date.now(),
) => {
  if (!identity.sharing) return undefined
  const given = Buffer.from(fromBase64url(mac))
  return standing(identity, now).find(({ secret }) => {
    const want = createHmac("sha256", fromBase64url(secret)).update(binding).digest()
    return given.length === want.length && timingSafeEqual(given, want)
  })
}

/** Whoever proved an invitation waits for the owner, and the invitation is spent. */
export const wait = (
  identity: Identity,
  invitation: string,
  asked: { key: string; passkey: Passkey; words: ReadonlyArray<string> },
  now = Date.now(),
): Identity => {
  sharingOn(identity)
  const found = standing(identity, now).find((one) => one.id === invitation)
  if (!found) throw new IdentityError("That invitation is gone.")
  if (identity.devices.some((one) => one.key === asked.key))
    throw new IdentityError("That browser is known here already.")
  return {
    ...identity,
    invitations: standing(identity, now).filter((one) => one.id !== invitation),
    waiting: [
      ...(identity.waiting ?? []),
      { id: `w_${toBase64url(randomBytes(6))}`, name: found.name, ...asked, at: now },
    ],
  }
}

/** The owner's word on one that waits: yes makes them a person here, with that one browser. */
export const answer = (
  identity: Identity,
  id: string,
  yes: boolean,
  now = Date.now(),
): Identity => {
  const found = (identity.waiting ?? []).find((one) => one.id === id)
  if (!found) throw new IdentityError(`Nobody waits as ${JSON.stringify(id)}.`)
  const rest = { ...identity, waiting: identity.waiting!.filter((one) => one !== found) }
  if (!yes) return rest
  sharingOn(identity)
  const person = randomBytes(10).toString("hex")
  return {
    ...rest,
    people: [...(identity.people ?? []), { id: person, name: found.name }],
    devices: [
      ...identity.devices,
      {
        id: `d_${toBase64url(randomBytes(6))}`,
        name: `${found.name}'s browser`,
        key: found.key,
        addedAt: now,
        kind: "browser",
        passkey: found.passkey,
        person,
      },
    ],
  }
}

/** Takes somebody off, by name: theirs, what waits of theirs and what was made for them. */
export const remove = (identity: Identity, name: string): Identity => {
  const its = (one: { readonly name: string }) => readsAs(one.name) === readsAs(name)
  const gone = new Set((identity.people ?? []).filter(its).map((one) => one.id))
  const invitations = (identity.invitations ?? []).filter((one) => !its(one))
  const waiting = (identity.waiting ?? []).filter((one) => !its(one))
  if (
    gone.size === 0 &&
    invitations.length === (identity.invitations ?? []).length &&
    waiting.length === (identity.waiting ?? []).length
  )
    throw new IdentityError(`Nobody here is called ${name}.`)
  return {
    ...identity,
    invitations,
    waiting,
    people: (identity.people ?? []).filter((one) => !gone.has(one.id)),
    devices: identity.devices.filter((one) => one.person === undefined || !gone.has(one.person)),
  }
}
