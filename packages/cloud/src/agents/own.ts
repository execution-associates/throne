// The person's own model accounts, as throne has them on a machine (Settings › Models › Providers and
// Fallbacks): an address, which of the two wires it speaks, a key, and the models that it lists. What is
// saved, read from it and fallen back to is the server's own (server/src/llm). Otherwise here: the key is
// typed and not a reference, it is sealed apart from the secrets that agents may read, and it is of the
// one origin that it was given for. The models that come with Throne are listed first, and by no name of
// whoever runs them.
import { createHash } from "node:crypto"
import type { Db } from "@throne/chat-server/pg"
import type { Provider } from "@throne/protocol"
import { ActionError, type ThroneAction } from "../../../server/src/actions.ts"
import type { Seal } from "../../../server/src/agent-secrets.ts"
import {
  FallbackError,
  FallbacksMoved,
  FallbackState,
  type FallbackSettings,
  triggerOf,
  writeFallbacks,
} from "../../../server/src/llm/fallbacks.ts"
import {
  fetchModels,
  ModelListError,
  refreshProvider,
  refreshStatus,
  staleMs,
} from "../../../server/src/llm/model-list.ts"
import {
  keptBeside,
  listProviders,
  ProviderError,
  providersAfter,
  type ProvidersChange,
  ProvidersMoved,
  saveProviders,
  setModelAvailable,
  unavailableModels,
  validateProviders,
} from "../../../server/src/llm/providers.ts"
import { readSecret, writeSecret } from "../../../server/src/secrets.ts"
import { isPublic, standsFor } from "../public.ts"
import { included, ModelAliases } from "./aliases.ts"
import { closedStatus, type ModelView } from "./model.ts"
import { isKey, parsedOf, textOf } from "./given.ts"
import { inTime } from "./time.ts"
import { askOwn, type Own, type Quirks } from "./own-wire.ts"

export { included }
/** What stands where a machine has a key's reference: the key is kept, that of the account named after it. */
export const keptKey = "secret:KEPT"
/** Which key it is, in a few letters. */
const whichOf = (key: string | undefined): string =>
  createHash("sha256")
    .update(key ?? "")
    .digest("hex")
    .slice(0, 8)
/** With which key it is, in letters that tell nothing of it: a page that typed over another is told. */
const keptOf = (name: string, which: string | undefined) => `${keptKey}-${name}.${which ?? "none"}`
/** The account that such a word names. */
const namedIn = (key: string): string | undefined =>
  key.startsWith(`${keptKey}-`) ? key.slice(keptKey.length + 1).split(".")[0] : undefined
const secretOf = (name: string) => `cloud:provider:${name}`
/** The keys that were used lately: they may stand in a conversation, and open something still. */
const pastKeys = "cloud:past-provider-keys"
const pastMs = 90 * 86_400_000
/** Where the release before kept the one key that there could be. */
const formerKey = "cloud:model-key"
/** What nobody has said of a model: how much it reads. And the most that is believed of one. */
const usualContext = 128_000
const mostContext = 1_000_000
/** The most accounts, and the most of a provider's list of models in bytes. */
const most = { providers: 20, list: 2_000_000, past: 50 }
const listMs = 15_000

/** Said where what is included may not be asked: what lets everything here go on, and where. */
export const wayOn =
  "To go on now, add an account of your own in Settings › Models, and set one of its models under Fallbacks there."

interface Kept {
  /** By this name an export knows it for a key (export.ts), and its address for none. */
  readonly api_key: string
  readonly origin: string
}
interface Past extends Pick<Kept, "api_key"> {
  /** Since when it is used no more. */
  readonly at: number
}
export interface AccountsDeps {
  readonly db: Db
  readonly sealer: Seal
  /** The origins that are this deployment's own: no model is there. */
  readonly ours: ReadonlyArray<string>
  readonly included: ReadonlyArray<ModelView>
  /** Public addresses alone, and no redirect followed (jobs/host.ts, Net). */
  readonly fetch: (request: Request) => Promise<Response>
  readonly hold: (work: Promise<unknown>) => void
  readonly changed: () => void
}
/** Why a model did not answer. */
export interface Failed {
  readonly status: number
  readonly error: string
  readonly after?: number
}

export class Accounts {
  readonly aliases: ModelAliases
  private providers: ReadonlyArray<Provider> = []
  private off: ReadonlySet<string> = new Set()
  private readonly quirks = new Map<string, Quirks>()
  private readonly calls = new Map<string, AbortController>()
  private readonly state: FallbackState
  private secret: ReadonlyArray<string> = []
  /** Which key an account has now, in a few letters that tell nothing of it. */
  private whose: ReadonlyMap<string, string> = new Map()

  constructor(private readonly deps: AccountsDeps) {
    this.state = new FallbackState(deps.db)
    this.aliases = new ModelAliases(deps.included)
  }
  async load(): Promise<void> {
    this.providers = await listProviders(this.deps.db)
    this.off = await unavailableModels(this.deps.db)
    const now = await Promise.all(this.providers.map((one) => this.kept(one.name)))
    const keys = now.flatMap((one) => (one ? [one.api_key] : []))
    this.secret = [...new Set([...keys, ...(await this.past()).map((one) => one.api_key)])].filter(
      isKey,
    )
    this.whose = new Map(this.providers.map(({ name }, n) => [name, whichOf(now[n]?.api_key)]))
  }
  /** As the machine starts. */
  async begin(): Promise<void> {
    const { db, sealer } = this.deps
    await this.aliases.migrate(db)
    const former = await readSecret(db, formerKey)
    if (former !== undefined)
      await db.tx(async () => {
        await this.nowPast([sealer.open(former)])
        await writeSecret(db, formerKey, "")
      })
    await this.load()
  }
  private async past(): Promise<ReadonlyArray<Past>> {
    const sealed = await readSecret(this.deps.db, pastKeys)
    if (sealed === undefined) return []
    const all = JSON.parse(this.deps.sealer.open(sealed)) as ReadonlyArray<Past>
    return all.filter((one) => Date.now() - one.at < pastMs)
  }
  private async nowPast(keys: ReadonlyArray<string>): Promise<void> {
    const at = Date.now()
    const more = keys.filter(isKey).map((api_key) => ({ api_key, at }))
    if (more.length === 0) return
    const before = (await this.past()).filter((one) => !keys.includes(one.api_key))
    await writeSecret(
      this.deps.db,
      pastKeys,
      this.deps.sealer.seal(JSON.stringify([...more, ...before].slice(0, most.past))),
    )
  }

  // ---- which models there are -------------------------------------------------------------------

  get hasOwnAccount(): boolean {
    return this.providers.length > 0
  }
  /** Those of the person's own accounts that are on. */
  private get own(): ReadonlyArray<ModelView> {
    return this.providers.flatMap((provider) =>
      provider.models.flatMap((model) => {
        const id = `${provider.name}/${model.id}`
        if (model.gone || this.off.has(id)) return []
        const known = Math.min(model.contextWindow ?? usualContext, mostContext)
        return [
          {
            id,
            context: Math.min(known, this.quirks.get(id)?.context ?? known),
            ...(model.reasoningEfforts?.length ? { efforts: model.reasoningEfforts } : {}),
            account: provider.name,
            // What it thought is read by the same model of the same account alone.
            wrote: `${id} ${new URL(provider.baseUrl).origin} ${this.whose.get(provider.name)}`,
          },
        ]
      }),
    )
  }
  /** Every model that an agent can be on, the included ones first. */
  get models(): ReadonlyArray<ModelView> {
    return [
      ...this.deps.included.filter((one) => !this.off.has(`${included}/${one.id}`)),
      ...this.own,
    ]
  }
  find(id: string): ModelView | undefined {
    return this.models.find((one) => one.id === id)
  }

  // ---- what stands in for what ------------------------------------------------------------------

  /** The included ones have a provider's name where all are named together. */
  private named = (id: string) =>
    this.deps.included.some((one) => one.id === id) ? `${included}/${id}` : id
  private plainly = (id: string) =>
    id.startsWith(`${included}/`) ? id.slice(included.length + 1) : id

  /** The model asked for and those that stand in for it, in their order; those that rest are left out. */
  async plan(id: string): Promise<ReadonlyArray<ModelView>> {
    const plan = await this.state.plan(this.named(id))
    const there = plan.flatMap((one) => this.find(this.plainly(one)) ?? [])
    const asked = this.find(id)
    return there.length > 0 ? there : asked ? [asked] : []
  }
  /**
   * What goes on in the place of a model that failed so, for the `times`-th time: the next of its plan, or
   * undefined where it is asked again, or nothing helps.
   */
  async next(
    asked: string,
    plan: ReadonlyArray<ModelView>,
    failed: ModelView,
    why: Failed,
    times: number,
    /** It failed so before, and was not asked again: it rests no longer for it. */
    again = false,
  ): Promise<ModelView | undefined> {
    const next = plan[plan.indexOf(failed) + 1]
    if (!next || (why.status === closedStatus && failed.account === undefined)) return undefined
    const failure = {
      status: why.status,
      type: "",
      message: why.error,
      ...(why.after === undefined ? {} : { retryAfter: String(why.after) }),
    }
    const trigger = triggerOf(failure)
    const { policy } = await this.state.settings()
    if (!trigger || !policy.triggers[trigger]) return undefined
    // What may pass is tried again first. A spent account, or a key that is refused, does not.
    const passes = trigger === "rateLimit" || trigger === "overloaded" || trigger === "stalled"
    if (passes && times <= policy.retries) return undefined
    if (again) return next
    await this.state.rest(this.named(failed.id), trigger, failure, policy)
    if (policy.afterwards === "stay") await this.state.stay(this.named(asked), this.named(next.id))
    await this.state.record({
      requested: this.named(asked),
      failed: this.named(failed.id),
      reason: trigger,
      answered: this.named(next.id),
    })
    return next
  }
  /** The same for a question that nobody waits for: it goes on at once (once.ts). */
  standIn(
    asked: string,
    plan: ReadonlyArray<ModelView>,
    failed: ModelView,
    why: Failed,
    again: boolean,
  ): Promise<ModelView | undefined> {
    return this.next(asked, plan, failed, why, Number.POSITIVE_INFINITY, again)
  }
  answered(id: string): Promise<void> {
    return this.state.answered(this.named(id))
  }

  // ---- asking one -------------------------------------------------------------------------------

  private async kept(name: string): Promise<Kept | undefined> {
    const sealed = await readSecret(this.deps.db, secretOf(name))
    return sealed === undefined ? undefined : (JSON.parse(this.deps.sealer.open(sealed)) as Kept)
  }
  /** A provider's key, where it was given for the address that it has. */
  private async keyOf({ name, baseUrl }: Pick<Provider, "name" | "baseUrl">): Promise<string> {
    const kept = await this.kept(name)
    if (!kept || kept.origin !== new URL(baseUrl).origin)
      throw new ModelListError(`${name} has no key for its address: type it again`)
    return kept.api_key
  }
  /** Every key, those of before too, for what must not be seen of them anywhere. */
  get keys(): ReadonlyArray<string> {
    return this.secret
  }

  /** A model of the person's own answers, in the form that an included one does. */
  async ask(call: { id: string; model: string; effort: string; body: string }): Promise<Response> {
    const no = (error: string, status: number) => Response.json({ error }, { status })
    const name = call.model.slice(0, call.model.indexOf("/"))
    const provider = this.providers.find((one) => one.name === name)
    const model = provider?.models.find((one) => one.id === call.model.slice(name.length + 1))
    if (!provider || !model || (provider.api !== "anthropic" && provider.api !== "openai-chat"))
      return no(`there is no model ${call.model} here`, 404)
    const bad = this.unfit(provider)
    if (bad) return no(bad, 421)
    let key: string
    try {
      key = await this.keyOf(provider)
    } catch (error) {
      return no(`${(error as Error).message}, in Settings › Models.`, 401)
    }
    const own: Own = {
      id: call.model,
      provider: name,
      api: provider.api,
      baseUrl: provider.baseUrl,
      key,
      model,
    }
    let quirks = this.quirks.get(call.model)
    if (!quirks) this.quirks.set(call.model, (quirks = {}))
    const stop = new AbortController()
    this.calls.set(call.id, stop)
    const over = () => {
      this.calls.delete(call.id)
    }
    return askOwn(own, call, { fetch: this.deps.fetch, stop: stop.signal, quirks, over })
  }
  /** Nobody waits for this call any more, or for any. */
  left(id?: string): void {
    for (const [one, stop] of this.calls)
      if (id === undefined || one === id) {
        stop.abort()
        this.calls.delete(one)
      }
  }

  // ---- what the person sets ---------------------------------------------------------------------

  /** Why no provider is at such an address; undefined where one may be. */
  private unfit({ name, baseUrl }: Pick<Provider, "name" | "baseUrl">): string | undefined {
    const url = new URL(baseUrl)
    if (url.protocol !== "https:") return `${name}'s address begins with https`
    if (!isPublic(url) || standsFor(url.hostname))
      return `the cloud reaches public addresses only, not ${url.host}`
    const host = url.hostname.toLowerCase().replace(/\.$/, "")
    const own = this.deps.ours.some((one) => {
      const mine = new URL(one).hostname.toLowerCase()
      return host === mine || host.endsWith(`.${mine}`)
    })
    return own ? `${url.host} is Throne's own address, and no model is there` : undefined
  }
  private fit(given: unknown): ReadonlyArray<Provider> {
    const all = validateProviders(given)
    if (all.length > most.providers)
      throw new ProviderError(`there are at most ${most.providers} providers`)
    for (const one of all) {
      if (one.name === included)
        throw new ProviderError(`${included} is the name of the models that come with Throne`)
      if (one.headers && Object.keys(one.headers).length > 0)
        throw new ProviderError(
          `${one.name}: in the cloud a provider has a key and no other headers`,
        )
      const bad = this.unfit(one)
      if (bad) throw new ProviderError(bad)
    }
    return all
  }
  private read = (input: string, init?: RequestInit): Promise<Response> =>
    inTime(this.page(input, init), listMs)
  private async page(input: string, init?: RequestInit): Promise<Response> {
    const answer = await this.deps.fetch(new Request(input, { ...init, redirect: "manual" }))
    if (answer.status >= 300 && answer.status < 400)
      return new Response("a redirect, which is not followed", { status: 421 })
    // What it lists is kept and shown, so the key is taken out of it, however it is written there.
    const text = await textOf(answer.body, most.list, listMs, init?.signal ?? undefined)
    const headers = new Headers(init?.headers)
    const key = headers.get("x-api-key") ?? headers.get("authorization")?.replace(/^Bearer /, "")
    const hidden = (one: string) => (key ? one.replaceAll(key, "[key]") : one)
    const list = parsedOf(text, hidden)
    return new Response(list === undefined ? hidden(text) : JSON.stringify(list), {
      status: answer.status,
    })
  }

  /** What the person typed where a machine has a reference: a key of its own, or the word that one is kept. */
  private static typed(key: string): string | undefined {
    if (key === keptKey || key.startsWith(`${keptKey}-`)) return undefined
    if (/^(op:\/\/|env:|secret:)/.test(key))
      throw new ProviderError("Type the key itself: it is sealed, and never shown again")
    if (!/^[\x21-\x7e]{8,1000}$/.test(key)) throw new ProviderError("that is not a key")
    return key
  }
  /** The account whose key is meant where one that is kept is. */
  private meant(key: string, otherwise: string): Pick<Provider, "name"> {
    return { name: namedIn(key) ?? otherwise }
  }
  private async save(change: ProvidersChange): Promise<{
    readonly providers: ReadonlyArray<Provider>
    readonly kept?: ReadonlyArray<string>
  }> {
    const { db } = this.deps
    let before: ReadonlyMap<string, Provider> = new Map()
    let typed: ReadonlyMap<string, string | undefined> = new Map()
    let all: ReadonlyArray<Provider> = []
    let beside: ReturnType<typeof keptBeside> = {}
    await db.tx(async () => {
      const now = await listProviders(db)
      // In the form that they are kept in, but for the key: that is typed, or its word. What the page
      // was shown of the included ones comes back with the rest.
      const mine = (list: ReadonlyArray<Provider>) => {
        const keys = new Map(list.map((one) => [one.name, one.key]))
        return validateProviders(
          list.filter((one) => one.api !== "subscription").map((one) => ({ ...one, key: keptKey })),
        ).map((one) => ({ ...one, key: keys.get(one.name)! }))
      }
      const sent = mine(change.sent)
      // A page of an earlier throne that calls one anew sends the new name with the old one's key.
      const renamed = change.was
        ? []
        : sent.flatMap(({ name, key }) => {
            const old = namedIn(key)
            const is = (one: Provider) => one.name === old
            return old !== undefined && old !== name && now.some(is) && !sent.some(is) ? [old] : []
          })
      const wanted = {
        sent,
        was: change.was && mine(change.was),
        remove: renamed.length > 0 ? [...(change.remove ?? []), ...renamed] : change.remove,
      }
      const given = providersAfter(
        await Promise.all(
          now.map(async (one) => ({
            ...one,
            key: keptOf(one.name, whichOf((await this.kept(one.name))?.api_key)),
          })),
        ),
        wanted,
      )
      beside = keptBeside(wanted, given)
      before = new Map(now.map((one) => [one.name, one]))
      typed = new Map(given.map((one) => [one.name, Accounts.typed(one.key)]))
      all = this.fit(given.map((one) => ({ ...one, key: keptKey })))
      await this.keep(given, all, before, typed)
    })
    this.quirks.clear()
    await this.load()
    for (const one of all) {
      const was = before.get(one.name)
      if (
        !was ||
        was.baseUrl !== one.baseUrl ||
        was.api !== one.api ||
        typed.get(one.name) !== undefined
      )
        this.deps.hold(this.refresh(one.name).catch(() => undefined))
    }
    return { providers: await this.listed(), ...beside }
  }
  /** The accounts as they are to be, each with its key: in one with what they were worked out from. */
  private async keep(
    given: ReadonlyArray<Provider>,
    all: ReadonlyArray<Provider>,
    before: ReadonlyMap<string, Provider>,
    typed: ReadonlyMap<string, string | undefined>,
  ): Promise<void> {
    const { db, sealer } = this.deps
    const keys = new Map<string, string>()
    for (const one of all)
      keys.set(
        one.name,
        typed.get(one.name) ??
          // A key goes nowhere but where it was given for, and along with an account that is called anew.
          (await this.keyOf({
            ...this.meant(given.find(({ name }) => name === one.name)!.key, one.name),
            baseUrl: one.baseUrl,
          })),
      )
    const had = await Promise.all([...before.keys()].map((name) => this.kept(name)))
    const stays = new Set(keys.values())
    await this.nowPast(had.flatMap((one) => (one && !stays.has(one.api_key) ? [one.api_key] : [])))
    await saveProviders(db, all)
    for (const one of all) {
      const api_key = keys.get(one.name)!
      await writeSecret(
        db,
        secretOf(one.name),
        sealer.seal(
          JSON.stringify({ api_key, origin: new URL(one.baseUrl).origin } satisfies Kept),
        ),
      )
    }
    for (const name of before.keys())
      if (!all.some((one) => one.name === name)) await writeSecret(db, secretOf(name), "")
  }
  private async refresh(name: string): Promise<Provider> {
    const { db } = this.deps
    const made = await refreshProvider(db, name, {
      fetch: this.read,
      key: (provider) => this.keyOf(provider),
    })
    await this.load()
    this.deps.changed()
    return made
  }
  private async listed(): Promise<ReadonlyArray<Provider>> {
    const status = await refreshStatus(this.deps.db)
    const own = this.providers.map((provider) => ({
      ...provider,
      key: keptOf(provider.name, this.whose.get(provider.name)),
      ...(status[provider.name] ? { refreshed: status[provider.name] } : {}),
    }))
    const mine: Provider = {
      name: included,
      api: "subscription",
      baseUrl: "",
      key: "",
      detected: true,
      models: this.deps.included.map((one) => ({
        id: one.id,
        contextWindow: one.context,
        ...(one.name ? { name: one.name } : {}),
        ...(one.efforts ? { reasoningEfforts: one.efforts } : {}),
      })),
    }
    return [...(mine.models.length > 0 ? [mine] : []), ...own].map((provider) => ({
      ...provider,
      models: provider.models.map((model) => ({
        ...model,
        available: !this.off.has(`${provider.name}/${model.id}`),
      })),
    }))
  }
  /** Reads again the lists that are over an hour old, as somebody looks at them. */
  private async stale(): Promise<void> {
    const status = await refreshStatus(this.deps.db)
    for (const { name } of this.providers) {
      const at = status[name] ? Date.parse(status[name].at) : 0
      if (Date.now() - at >= staleMs) this.deps.hold(this.refresh(name).catch(() => undefined))
    }
  }

  /** Throne's own actions on them, by the names, the paths and the forms that they have on a machine. */
  actions(server: ReadonlyArray<ThroneAction>): ReadonlyArray<ThroneAction> {
    const own: Readonly<Record<string, (args: never) => Promise<unknown>>> = {
      list_providers: async () => {
        await this.stale()
        return { providers: await this.listed() }
      },
      update_providers: async ({
        providers,
        was,
        remove,
      }: Omit<ProvidersChange, "sent"> & { providers: ReadonlyArray<Provider> }) =>
        this.save({ sent: providers, was, remove }),
      probe_provider_models: async (given: {
        baseUrl: string
        api: Provider["api"]
        key: string
      }) => {
        const [one] = this.fit([{ ...given, name: "probe", key: keptKey, models: [] }])
        // With a key that is kept already it is asked at the address that it was given for, and no other.
        const { origin } = new URL(one!.baseUrl)
        const same = this.providers.filter((had) => new URL(had.baseUrl).origin === origin)
        const { name } = this.meant(given.key, same[0]?.name ?? "")
        const kept = same.find((had) => had.name === name)
        const key = Accounts.typed(given.key) ?? (kept ? await this.keyOf(kept) : undefined)
        if (key === undefined) throw new ProviderError("type the key for this address")
        return {
          models: await fetchModels(
            { ...one!, name: new URL(one!.baseUrl).host },
            {
              fetch: this.read,
              key: async () => key,
            },
          ),
        }
      },
      refresh_provider_models: async ({ name }: { name: string }) => ({
        provider: await this.refresh(name),
      }),
      set_model_available: async ({ model, available }: { model: string; available: boolean }) => {
        const id = this.aliases.qualified(model)
        const models = this.deps.included
        if (!available && models.length === 1 && id === `${included}/${models[0]!.id}`)
          throw new ProviderError("The model that comes with Throne stays available.")
        await setModelAvailable(this.deps.db, id, available)
        await this.load()
        return { unavailable: [...this.off] }
      },
      get_fallbacks: async () => ({
        ...(await this.state.settings()),
        rests: await this.state.rests(),
        recent: (await this.state.recent()).slice(0, 30),
      }),
      set_fallbacks: async ({
        was,
        ...settings
      }: FallbackSettings & { was?: Parameters<typeof writeFallbacks>[2] }) =>
        writeFallbacks(
          this.deps.db,
          { ...settings, chains: this.aliases.chains(settings.chains) },
          was && { ...was, chains: this.aliases.chains(was.chains) },
        ),
    }
    return server.flatMap((one) => {
      const run = own[one.name]
      if (!run) return []
      const said = descriptions[one.name]
      return [
        {
          ...one,
          ...(said === undefined ? {} : { description: said }),
          run: async (args: never) => {
            try {
              return await run(args)
            } catch (error) {
              // What a page wanted to change is another by now, and it is told how that stands.
              if (error instanceof ProvidersMoved)
                throw new ActionError(error.message, 409, undefined, { providers: error.now })
              if (error instanceof FallbacksMoved)
                throw new ActionError(error.message, 409, undefined, error.now)
              if (
                error instanceof ProviderError ||
                error instanceof ModelListError ||
                error instanceof FallbackError
              )
                throw new ActionError(error.message, 400)
              throw error
            }
          },
        },
      ]
    })
  }
}

const descriptions: Readonly<Record<string, string>> = {
  list_providers:
    "Where models come from: those that come with Throne (`included`), and the person's own model accounts, each with its address, the wire it speaks and its models. A key is never told. An agent or a bot is on a model by its name, `<provider>/<model>`, and on an included one by its name alone.",
}
