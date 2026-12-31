// The model gateway's providers: who serves which models, where, and where
// throne's key for each one lives. Kept in the store's `kv` table under
// `providers`. A key is stored as a reference and resolved when a request
// needs it; the resolved value is held in memory for at most ten minutes and
// is never stored, logged or returned.
import type { Db } from "@throne/chat-server/pg"
import type { Provider, ProviderModel } from "@throne/protocol"
import { byName, changed, same } from "@throne/protocol/since-read"
import { envRefusal, serviceEnvRef, resolveRef } from "../secrets.ts"

export class ProviderError extends Error {}

/** What was to be changed is another by now: `now` is how it stands. */
export class ProvidersMoved extends ProviderError {
  constructor(
    message: string,
    readonly now: ReadonlyArray<Provider>,
  ) {
    super(message)
  }
}

const nameRule = /^[a-z0-9][a-z0-9-]{0,30}$/
export const keyRule =
  /^(op:\/\/[^/\r\n]+\/[^/\r\n]+\/[^\r\n]+|(?:env|secret):[A-Za-z_][A-Za-z0-9_]*)$/
const headerRule = /^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/
/** Headers throne sets itself, or that would carry a credential past `key`. */
const reservedHeaders = new Set([
  "authorization",
  "x-api-key",
  "cookie",
  "host",
  "content-length",
  "content-type",
])
const loopback = new Set(["127.0.0.1", "localhost", "[::1]"])

const record = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined

const count = (value: unknown, what: string): number | undefined => {
  if (value === undefined || value === null) return undefined
  if (typeof value !== "number" || !Number.isInteger(value) || value <= 0) {
    throw new ProviderError(`${what} is a whole number above zero`)
  }
  return value
}

const validateModel = (input: unknown, provider: string): ProviderModel => {
  const model = record(input)
  const id = model?.id
  if (!model || typeof id !== "string" || id === "" || id.length > 200 || /\s/.test(id)) {
    throw new ProviderError(`${provider} has a model whose id is not a name with no spaces`)
  }
  const contextWindow = count(model.contextWindow, `${provider}/${id}'s context window`)
  const maxOutputTokens = count(model.maxOutputTokens, `${provider}/${id}'s output limit`)
  if (model.reasoning !== undefined && typeof model.reasoning !== "boolean") {
    throw new ProviderError(`${provider}/${id}'s reasoning is true or false`)
  }
  let efforts: Array<string> | undefined
  if (model.reasoningEfforts !== undefined) {
    if (
      !Array.isArray(model.reasoningEfforts) ||
      model.reasoningEfforts.some(
        (one) => typeof one !== "string" || !/^[a-z0-9_-]{1,32}$/.test(one),
      )
    ) {
      throw new ProviderError(`${provider}/${id}'s reasoning efforts are a list of short names`)
    }
    efforts = [...new Set(model.reasoningEfforts as Array<string>)]
  }
  const addedAt =
    typeof model.addedAt === "string" && !Number.isNaN(Date.parse(model.addedAt))
      ? new Date(model.addedAt).toISOString()
      : undefined
  return {
    id,
    ...(contextWindow === undefined ? {} : { contextWindow }),
    ...(maxOutputTokens === undefined ? {} : { maxOutputTokens }),
    ...(typeof model.reasoning === "boolean" ? { reasoning: model.reasoning } : {}),
    ...(efforts === undefined ? {} : { reasoningEfforts: efforts }),
    ...(addedAt === undefined ? {} : { addedAt }),
    ...(model.gone === true ? { gone: true } : {}),
    ...(model.typed === true ? { typed: true } : {}),
  }
}

const validateProvider = (input: unknown): Provider => {
  const provider = record(input)
  if (!provider) throw new ProviderError("a provider is an object")
  const name = provider.name
  if (typeof name !== "string" || !nameRule.test(name)) {
    throw new ProviderError(
      `${typeof name === "string" && name !== "" ? name : "a provider's name"} is not a provider name: lower-case letters, digits and hyphens, 31 at most`,
    )
  }
  let url: URL
  try {
    url = new URL(typeof provider.baseUrl === "string" ? provider.baseUrl.trim() : "")
  } catch {
    throw new ProviderError(`${name}'s base URL is not a URL`)
  }
  if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback.has(url.hostname))) {
    throw new ProviderError(`${name}'s base URL is https, or http on loopback`)
  }
  if (url.username !== "" || url.password !== "" || url.search !== "" || url.hash !== "") {
    throw new ProviderError(`${name}'s base URL holds no credentials, query or fragment`)
  }
  if (provider.api !== "openai-chat" && provider.api !== "anthropic") {
    throw new ProviderError(`${name}'s api is "openai-chat" or "anthropic"`)
  }
  if (typeof provider.key !== "string" || !keyRule.test(provider.key)) {
    throw new ProviderError(
      `${name}'s key is a reference, op://vault/item/field, env:NAME or secret:NAME, never the key itself`,
    )
  }
  let headers: Record<string, string> | undefined
  if (provider.headers !== undefined) {
    const given = record(provider.headers)
    if (!given) throw new ProviderError(`${name}'s headers are names and values`)
    headers = {}
    for (const [header, value] of Object.entries(given)) {
      if (!headerRule.test(header) || typeof value !== "string" || /[\r\n]/.test(value)) {
        throw new ProviderError(`${name}'s header ${header} is not a header`)
      }
      if (reservedHeaders.has(header.toLowerCase())) {
        throw new ProviderError(`${name}'s header ${header} is one throne sets itself`)
      }
      headers[header] = value
    }
  }
  if (!Array.isArray(provider.models)) throw new ProviderError(`${name}'s models are a list`)
  const models = provider.models.map((model) => validateModel(model, name))
  const ids = new Set(models.map((model) => model.id))
  if (ids.size !== models.length) throw new ProviderError(`${name} lists a model twice`)
  return {
    name,
    baseUrl: `${url.origin}${url.pathname.replace(/\/+$/, "")}`,
    api: provider.api,
    key: provider.key,
    ...(headers === undefined ? {} : { headers }),
    models,
  }
}

/** The detected Codex provider's name, which no saved provider may take. */
const detectedName = "codex"

/**
 * Checks what a person sent and answers it in the stored shape. A detected
 * provider sent back with the rest (the list as it was read) is left out: it
 * is found on this machine, never saved.
 */
export function validateProviders(input: unknown): Array<Provider> {
  if (!Array.isArray(input)) throw new ProviderError("the providers are a list")
  const providers = input
    .filter(
      (one) =>
        !(
          record(one)?.detected === true ||
          record(one)?.api === "codex" ||
          record(one)?.api === "subscription"
        ),
    )
    .map(validateProvider)
  if (providers.some((provider) => provider.name === detectedName)) {
    throw new ProviderError(
      `${detectedName} is the name of the provider throne finds from this machine's Codex login`,
    )
  }
  if (providers.some((provider) => provider.name === "claude")) {
    throw new ProviderError("claude is the name of the Claude Code subscription's models")
  }
  const names = new Set(providers.map((provider) => provider.name))
  if (names.size !== providers.length) throw new ProviderError("two providers share a name")
  return providers
}

export async function listProviders(db: Db): Promise<Array<Provider>> {
  const row = await db.get<{ value: string }>("SELECT value FROM kv WHERE key = 'providers'")
  if (!row) return []
  try {
    return validateProviders(JSON.parse(row.value))
  } catch {
    // A row this version cannot read serves nothing rather than half of itself.
    return []
  }
}

type Tree = Readonly<
  Record<string, Omit<Provider, "models"> & { models: Readonly<Record<string, ProviderModel>> }>
>
const treeOf = (list: ReadonlyArray<Provider>): Tree =>
  byName(
    list.map((one) => ({ ...one, models: byName(one.models, (model) => model.id) })),
    (one) => one.name,
  )
const listOf = (tree: Tree): Array<Provider> =>
  Object.values(tree).map((one) => ({ ...one, models: Object.values(one.models) }))

/** What a list of providers is to become: from a page, or from somebody who names what goes. */
export interface ProvidersChange {
  readonly sent: ReadonlyArray<Provider>
  /** What a page had read: only what it changed since is changed. */
  readonly was?: ReadonlyArray<Provider> | undefined
  /** What goes, as `<provider>` or `<provider>/<model>`, for whoever sends no `was`. */
  readonly remove?: ReadonlyArray<string> | undefined
}

/**
 * The providers after a change, from those there are now. What was added or read anew elsewhere
 * stays. Without `was`, as from a page of an earlier throne, nobody knows whether what is missing
 * was taken out or never seen: it stays too, and where that is all there is to it, it is said.
 */
export function providersAfter(
  now: ReadonlyArray<Provider>,
  { sent, was, remove = [] }: ProvidersChange,
): Array<Provider> {
  if (was === undefined) return withThese(now, sent, remove)
  if (remove.length > 0)
    throw new ProviderError("give was or remove, not both: with was, what isn't sent goes")
  const [before, given, there] = [treeOf(was), treeOf(sent), treeOf(now)]
  return listOf(
    Object.fromEntries(
      [...new Set([...Object.keys(there), ...Object.keys(given)])].flatMap((name) => {
        const one = accountAfter(before[name], given[name], there[name], () => {
          throw new ProvidersMoved(
            `${name} was ${there[name] === undefined ? "removed" : "changed"} somewhere else meanwhile. Here is how it is now: do it again if you still want to.`,
            now,
          )
        })
        return one ? [[name, one]] : []
      }),
    ),
  )
}

/**
 * One account. All of it but its models is one thing: a key is for the address beside it, and never
 * goes along with one that somebody else has set. Its models are read from the provider again and
 * again, so each of them is one of its own, and a new list is no reason to keep what a person takes out.
 */
function accountAfter(
  was: Tree[string] | undefined,
  sent: Tree[string] | undefined,
  now: Tree[string] | undefined,
  moved: () => never,
): Tree[string] | undefined {
  // A page of another version may not know all that there is of one: what it doesn't is left out. But
  // never what goes along to the address: a header that was added meanwhile may be a token.
  const known = new Set([
    "name",
    "api",
    "baseUrl",
    "key",
    "headers",
    ...Object.keys(was ?? {}),
    ...Object.keys(sent ?? {}),
  ])
  const own = (of: Tree[string] | undefined) =>
    of && Object.fromEntries(Object.entries(of).filter(([k]) => k !== "models" && known.has(k)))
  const touched = !same(own(was), own(sent))
  if (!touched && same(was?.models, sent?.models)) return now
  if (!same(own(sent), own(now)) && (touched || !now) && !same(own(was), own(now))) moved()
  if (!sent) return undefined
  const models = changed(
    was?.models ?? {},
    sent.models,
    now?.models ?? {},
  ) as Tree[string]["models"]
  if (!touched && now) return { ...now, models }
  const rest = Object.entries(now ?? {}).filter(([k]) => !known.has(k))
  return { ...Object.fromEntries(rest), ...sent, models }
}

/** For whoever doesn't say what they had read: these are there after, and what is named is gone. */
function withThese(
  now: ReadonlyArray<Provider>,
  sent: ReadonlyArray<Provider>,
  remove: ReadonlyArray<string>,
): Array<Provider> {
  const there = treeOf(now)
  const given = treeOf(sent)
  const gone = new Set(remove)
  for (const one of gone) {
    const [name = "", ...model] = one.split("/")
    if (!there[name] || (model.length > 0 && !there[name].models[model.join("/")]))
      throw new ProviderError(`there is no ${one}`)
  }
  const all: Tree = {
    ...there,
    ...Object.fromEntries(
      Object.entries(given).map(([name, one]) => [
        name,
        { ...one, models: { ...there[name]?.models, ...one.models } },
      ]),
    ),
  }
  const missing = Object.keys(there).filter((name) => !given[name])
  if (gone.size === 0 && missing.length > 0 && same(all, there))
    throw new ProvidersMoved(
      `Nothing was removed: this page is older than your Throne. Load it again, then remove ${missing.join(", ")} once more.`,
      now,
    )
  return listOf(
    Object.fromEntries(
      Object.entries(all)
        .filter(([name]) => !gone.has(name))
        .map(([name, one]) => [
          name,
          {
            ...one,
            models: Object.fromEntries(
              Object.entries(one.models).filter(([id]) => !gone.has(`${name}/${id}`)),
            ),
          },
        ]),
    ),
  )
}

/** What is there after though it wasn't sent, for whoever didn't say what they had read. */
export const keptBeside = (
  { sent, was }: ProvidersChange,
  after: ReadonlyArray<Provider>,
): { readonly kept?: ReadonlyArray<string> } => {
  const kept = after.map((one) => one.name).filter((name) => !sent.some((one) => one.name === name))
  return was === undefined && kept.length > 0 ? { kept } : {}
}

/** Replaces the whole list. Throws a `ProviderError` whose message says what is wrong. */
export async function saveProviders(db: Db, input: unknown): Promise<Array<Provider>> {
  const providers = validateProviders(input)
  for (const provider of providers) {
    if (serviceEnvRef(provider.key))
      throw new ProviderError(
        `${provider.name}. ${envRefusal} Use secret:NAME or an op:// reference.`,
      )
  }
  await db.run(
    "INSERT INTO kv (key, value) VALUES ('providers', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
    JSON.stringify(providers),
  )
  forgetKeys()
  return providers
}

export { findModel } from "@throne/protocol"

export const keyLifeMs = 10 * 60_000
const keys = new Map<string, { ref: string; value: string; readMs: number }>()

/** Forgets resolved keys: one provider's when its key was refused, or all. */
export function forgetKeys(name?: string): void {
  if (name === undefined) keys.clear()
  else keys.delete(name)
}

/** The provider's key, read through its reference at most every ten minutes. */
export async function providerKey(
  provider: Provider,
  now: number = Date.now(),
  resolve: (ref: string) => Promise<string> = resolveRef,
): Promise<string> {
  const held = keys.get(provider.name)
  if (held && held.ref === provider.key && now - held.readMs < keyLifeMs) return held.value
  // The reference rule is checked again here: a literal would come back as itself.
  if (!keyRule.test(provider.key))
    throw new ProviderError(`${provider.name}'s key is not a reference`)
  const value = (await resolve(provider.key)).trim()
  if (value === "") throw new ProviderError(`${provider.name}'s key is empty`)
  keys.set(provider.name, { ref: provider.key, value, readMs: now })
  return value
}

const availabilityKey = "model_availability"

// Every provider is on for automatic subagents unless listed here.
const subagentOffKey = "subagent_providers_off"

async function readSet(db: Db, key: string): Promise<ReadonlySet<string>> {
  const row = await db.get<{ value: string }>("SELECT value FROM kv WHERE key = ?", key)
  if (!row) return new Set()
  try {
    const parsed: unknown = JSON.parse(row.value)
    return new Set(Array.isArray(parsed) ? parsed.filter((one) => typeof one === "string") : [])
  } catch {
    return new Set()
  }
}

function setMembership(
  db: Db,
  key: string,
  value: string,
  on: boolean,
): Promise<ReadonlySet<string>> {
  return db.tx(async () => {
    const values = new Set(await readSet(db, key))
    if (on) values.add(value)
    else values.delete(value)
    await db.run(
      "INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      key,
      JSON.stringify([...values].toSorted()),
    )
    return values
  })
}

/** The models switched off (`<provider>/<model>`): offered nowhere and served by no one. */
export function unavailableModels(db: Db): Promise<ReadonlySet<string>> {
  return readSet(db, availabilityKey)
}

/** Switches one model on or off. */
export async function setModelAvailable(
  db: Db,
  id: string,
  available: boolean,
): Promise<ReadonlySet<string>> {
  if (!/^[^\s/]+\/\S+$/.test(id))
    throw new ProviderError(`${id} is not a model id (<provider>/<model>)`)
  return setMembership(db, availabilityKey, id, !available)
}

/** The providers switched off for automatic subagents. Every other one offers its models. */
export function subagentProvidersOff(db: Db): Promise<ReadonlySet<string>> {
  return readSet(db, subagentOffKey)
}

export async function setSubagentProvider(
  db: Db,
  name: string,
  on: boolean,
): Promise<ReadonlySet<string>> {
  if (!nameRule.test(name)) throw new ProviderError(`${name} is not a provider name`)
  if (name === "claude")
    throw new ProviderError("The Claude subscription cannot offer automatic subagents")
  return setMembership(db, subagentOffKey, name, !on)
}
