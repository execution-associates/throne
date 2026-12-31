import { agentMachine } from "./agent-machine.ts"
// Throne's own secrets. One typed into Settings (the calendar's password, a
// model profile's auth token) is kept in the database's `secrets` table, read only
// where it is used and never returned by an API, written to a log or put in
// any other table. A secret can also be a reference, resolved when it is used:
// `op://vault/item/field` is read from 1Password with the `op` CLI and
// `env:NAME` from throne's own environment, `secret:NAME` from the secrets kept
// for agents (agent-secrets.ts). A resolved value goes to the one
// place that needs it.
//
// A bot's environment is not one of these: it is the bot's own fnox store
// (`fnox.ts`). References a bot had from before are read here once, when they
// are moved into its store.
import type { Db } from "@throne/chat-server/pg"
import type { OnePasswordItem } from "./onepassword.ts"

export class SecretError extends Error {}

/** A split install keeps the service account's environment private. */
export const serviceEnvRef = (value: string | undefined): boolean =>
  !!agentMachine && value?.trimStart().startsWith("env:") === true
export const envRefusal = "This machine can’t use env: references."

let keptSecret: ((name: string) => Promise<string>) | undefined
/** How `secret:NAME`, one of the secrets throne keeps for agents (agent-secrets.ts), is read here. */
export const readKeptSecrets = (read: (name: string) => Promise<string>): void => {
  keptSecret = read
}

/** What reads 1Password, where something can. */
interface OnePasswordReader {
  readonly reference: (reference: string) => Promise<string | undefined>
  readonly item: (vault: string, item: string) => Promise<OnePasswordItem>
}
let onePassword: OnePasswordReader | undefined
/** How `op://…` is read here: by 1Password's CLI on a machine (onepassword-cli.ts), else not at all. */
export const readOnePassword = (reader: OnePasswordReader): void => {
  onePassword = reader
}
/** A whole item, for the references to it read together. */
export const onePasswordItem = async (vault: string, item: string): Promise<OnePasswordItem> => {
  if (!onePassword) throw new SecretError(`op://${vault}/${item} cannot be read here`)
  return onePassword.item(vault, item)
}

export async function resolveRef(value: string): Promise<string> {
  if (value.startsWith("secret:")) {
    if (!keptSecret) throw new SecretError(`${value} cannot be read here`)
    return keptSecret(value.slice(7))
  }
  if (value.startsWith("env:")) {
    if (serviceEnvRef(value))
      throw new SecretError(`${envRefusal} Replace the reference in Settings.`)
    const found = process.env[value.slice(4)]
    if (found === undefined) throw new SecretError(`${value} is not set`)
    return found
  }
  if (value.startsWith("op://")) {
    if (!onePassword) throw new SecretError(`${value} cannot be read here`)
    const text = await onePassword.reference(value)
    // The reference names the secret; op's own message could quote more.
    if (text === undefined) throw new SecretError(`1Password could not read ${value}`)
    return text
  }
  return value
}

/** Seals a value before it is kept and opens it after. */
export interface Sealed {
  readonly seal: (plain: string) => string
  readonly open: (sealed: string) => string
  /** One that a statement looks into, and has to find as it is. */
  readonly plain: (name: string) => boolean
}
let sealing: Sealed | undefined
/**
 * Has what is kept from now on sealed: where the database is not on the person's own machine. What
 * was kept before is still read.
 */
export const sealSecrets = (sealed: Sealed): void => {
  sealing = sealed
}
const mark = "kept:"
/** For a secret part of what is itself kept as it is (`plain`). */
export const sealPart = (value: string): string => (sealing ? mark + sealing.seal(value) : value)
export const openPart = (value: string): string =>
  sealing && value.startsWith(mark) ? sealing.open(value.slice(mark.length)) : value

/** A secret kept in the database, or undefined when none is. */
export async function readSecret(db: Db, name: string): Promise<string | undefined> {
  const value = (await db.get<{ value: string }>("SELECT value FROM secrets WHERE name = ?", name))
    ?.value
  return sealing && value?.startsWith(mark) ? sealing.open(value.slice(mark.length)) : value
}

/** Keeps a secret in the database; "" forgets it. */
export async function writeSecret(db: Db, name: string, value: string): Promise<void> {
  if (value === "") {
    await db.run("DELETE FROM secrets WHERE name = ?", name)
    return
  }
  await db.run(
    "INSERT INTO secrets (name, value) VALUES (?, ?) ON CONFLICT(name) DO UPDATE SET value = excluded.value",
    name,
    sealing && !sealing.plain(name) ? mark + sealing.seal(value) : value,
  )
}
