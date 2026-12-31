import { Command, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { effortName } from "../domain/effort.ts"
import { Provider } from "@throne/protocol"
import { Effect, Schema } from "effect"
import { request } from "../api.ts"
import { noMachine } from "../machines/machines.ts"
import { Button } from "../ui/Button.ts"
import { fieldClass } from "../ui/Field.ts"
import { FormRow, Hint } from "../ui/FormRow.ts"
import { Skeleton } from "../ui/Loading.ts"
import { Segmented } from "../ui/Segmented.ts"
import { Tag } from "../ui/Badge.ts"
import { Table, Trunc } from "../ui/Table.ts"
import { SettingsSectionEvents } from "./events.ts"
import { Confirm, ErrorLine } from "./parts.ts"
import { poolOf } from "./pool.ts"
import { count, OpenRow, Setting } from "./Setting.ts"

const Slot = Schema.Literals(["name", "baseUrl", "key", "models"])

const Draft = Schema.Struct({
  name: Schema.String,
  api: Schema.Literals(["openai-chat", "anthropic"]),
  baseUrl: Schema.String,
  key: Schema.String,
  /** Ids the endpoint does not list, by hand, separated by commas or lines: a fallback only. */
  models: Schema.String,
})

/** What the endpoint said it serves, each ticked to keep on. */
const Found = Schema.Struct({ id: Schema.String, on: Schema.Boolean })
type Draft = typeof Draft.Type

export const ProvidersPanelMessage = UiSchema.TaggedEnum({
  ToggledModels: { name: Schema.String },
  ToggledAvailable: { model: Schema.String, available: Schema.Boolean },
  SucceededAvailable: { model: Schema.String, available: Schema.Boolean },
  ClickedAdd: {},
  ClickedEdit: { name: Schema.String },
  ClickedCancel: {},
  PickedApi: { api: Schema.Literals(["openai-chat", "anthropic"]) },
  Edited: { slot: Slot, value: Schema.String },
  Submitted: {},
  SucceededSave: { text: Schema.String },
  /** The list that this page is given is another now. */
  SawProviders: {},
  /** `moved`: it was changed somewhere else meanwhile, so the list is read again. */
  Failed: { reason: Schema.String, moved: Schema.optionalKey(Schema.Boolean) },
  ClickedRemove: { name: Schema.String },
  ClickedKeep: {},
  ClickedConfirmRemove: { name: Schema.String },
  ClickedFind: {},
  SucceededFind: { ids: Schema.Array(Schema.String) },
  FailedFind: { reason: Schema.String },
  ToggledFound: { id: Schema.String },
  ClickedManual: {},
  ClickedRefresh: { name: Schema.String },
  FailedRefresh: { name: Schema.String },
  SucceededRefresh: { name: Schema.String, added: Schema.Number, gone: Schema.Number },
})
const M = ProvidersPanelMessage

export const SetAvailable = Command.make(
  "settings/SetModelAvailable",
  { args: { model: Schema.String, available: Schema.Boolean } },
  ({ model, available }) =>
    Effect.promise(async () => {
      const answer = await request("POST", "/api/providers/available", { model, available })
      return answer.ok
        ? M.SucceededAvailable({ model, available })
        : M.Failed({ reason: answer.reason })
    }),
)

/**
 * Sends the saved providers as they are to be, and as they were read: throne changes what
 * differs, and keeps what was added or read anew elsewhere meanwhile. An earlier throne looks at
 * the first alone. Then the models that a person unticked when adding one are switched off.
 */
export const SaveProviders = Command.make(
  "settings/SaveProviders",
  {
    args: {
      providers: Schema.Array(Provider),
      was: Schema.Array(Provider),
      text: Schema.String,
      off: Schema.optionalKey(Schema.Array(Schema.String)),
    },
  },
  ({ providers, was, text, off }) =>
    Effect.promise(async () => {
      const answer = await request("PUT", "/api/providers", { providers, was })
      if (!answer.ok) return M.Failed({ reason: answer.reason, moved: answer.status === 409 })
      for (const model of off ?? []) {
        const set = await request("POST", "/api/providers/available", { model, available: false })
        if (!set.ok) return M.Failed({ reason: `${model} stayed on: ${set.reason}` })
      }
      return M.SucceededSave({ text })
    }),
)

/** Asks the endpoint which models it serves, saving nothing. */
export const ProbeModels = Command.make(
  "settings/ProbeModels",
  {
    args: {
      baseUrl: Schema.String,
      api: Schema.Literals(["openai-chat", "anthropic"]),
      key: Schema.String,
    },
  },
  (args) =>
    Effect.promise(async () => {
      const answer = await request("POST", "/api/providers/probe", args)
      if (!answer.ok) return M.FailedFind({ reason: answer.reason })
      const models = (answer.body as { models?: ReadonlyArray<{ id?: unknown }> }).models ?? []
      return M.SucceededFind({
        ids: models.flatMap((one) => (typeof one.id === "string" ? [one.id] : [])),
      })
    }),
)

/** Reads a saved provider's models from its endpoint again. */
export const RefreshModels = Command.make(
  "settings/RefreshProviderModels",
  { args: { name: Schema.String, before: Schema.Array(Schema.String) } },
  ({ name, before }) =>
    Effect.promise(async () => {
      const answer = await request("POST", `/api/providers/${encodeURIComponent(name)}/refresh`, {})
      // Throne notes why with the provider, whose row says it; that it didn't answer is said here.
      if (!answer.ok)
        return answer.status === 0
          ? M.Failed({ reason: `${name}: ${answer.reason}` })
          : M.FailedRefresh({ name })
      const models =
        (answer.body as { provider?: { models?: ReadonlyArray<{ id: string; gone?: boolean }> } })
          .provider?.models ?? []
      const was = new Set(before)
      return M.SucceededRefresh({
        name,
        added: models.filter((one) => !was.has(one.id)).length,
        gone: models.filter((one) => one.gone === true).length,
      })
    }),
)

const draftOf = (provider: Provider): Draft => ({
  name: provider.name,
  api: provider.api === "anthropic" ? "anthropic" : "openai-chat",
  baseUrl: provider.baseUrl,
  key: isKept(provider) ? "" : provider.key,
  models: "",
})
/**
 * The form once what it was filled from is another: what the person typed stays, and the rest is how
 * it is now. A key that they typed was for the address that stood over it, and so were the models
 * found there, so they go where that is another now. One that is gone by now is made anew when it is saved.
 */
const refilled = <
  M extends {
    editing: string | null
    read: Provider | null
    gone: boolean
    draft: Draft
    manual: boolean
    found: ReadonlyArray<unknown> | null
    findError: string | null
  },
>(
  model: M,
  providers: ReadonlyArray<Provider>,
): M => {
  if (model.editing === null || model.read === null) return model
  const now = providers.find((one) => one.name === model.read!.name) ?? null
  if (now === null) {
    if (model.gone) return model
    // Its models are as good as typed by hand, so that it can be saved as it stands.
    const models = [...new Set([model.draft.models, ...model.read.models.map((one) => one.id)])]
      .filter((one) => one !== "")
      .join(", ")
    return { ...model, gone: true, manual: true, draft: { ...model.draft, models } }
  }
  const [was, is] = [draftOf(model.read), draftOf(now)]
  const draft = Object.fromEntries(
    Object.entries(model.draft).map(([slot, value]) => [
      slot,
      value === was[slot as keyof Draft] ? is[slot as keyof Draft] : value,
    ]),
  ) as Draft
  const next = { ...model, read: now, gone: false, draft }
  if (draft.baseUrl === model.draft.baseUrl && draft.api === model.draft.api) return next
  return { ...next, draft: { ...draft, key: is.key }, found: null, findError: null }
}

const blank: Draft = { name: "", api: "openai-chat", baseUrl: "", key: "", models: "" }

const saved = (providers: ReadonlyArray<Provider>): Array<Provider> =>
  providers
    .filter((one) => one.detected !== true)
    .map(({ detected: _detected, ...one }) => ({
      ...one,
      models: one.models.map(({ available: _available, ...model }) => model),
    }))
    .map(({ refreshed: _refreshed, ...one }) => one)

/** The key that the one being edited has, where only its being there is known. */
const keptFor = (providers: ReadonlyArray<Provider>, editing: string | null): string =>
  providers.find((one) => one.name === editing && isKept(one))?.key ?? ""

const newForDays = 7
const isNew = (model: { addedAt?: string | undefined }, now: number): boolean =>
  model.addedAt !== undefined && now - Date.parse(model.addedAt) < newForDays * 86_400_000

/** Why its models couldn't be read, in words; what was answered, or wasn't, is behind Details. */
const troubleOf = (error: string): string =>
  /could not be reached|did not answer/.test(error)
    ? "This address can't be reached. Is it right?"
    : /answered (401|403)\b/.test(error)
      ? "It doesn't take this key. Is it right?"
      : /has no model list/.test(error)
        ? "This address has no list of models. Is it right? If so, name its models by hand."
        : "Its list of models couldn't be read."

/** "read 12m ago". */
const refreshedText = (provider: Provider, now: number): string | undefined => {
  const last = provider.refreshed
  if (!last || last.error) return undefined
  const minutes = Math.max(0, Math.round((now - Date.parse(last.at)) / 60_000))
  return minutes < 1
    ? "List read just now"
    : minutes < 60
      ? `List read ${minutes}m ago`
      : `List read ${Math.round(minutes / 60)}h ago`
}

/** In the cloud: the models that come with Throne, among the person's own accounts. */
const isIncluded = (provider: Provider): boolean =>
  provider.api === "subscription" && provider.name === "included"
/** And what stands for a key there, which is typed, kept sealed and never sent back. */
const isKept = ({ key }: Provider): boolean => /^secret:KEPT(-|$)/.test(key)

/** Where a provider's models come from, in words. */
const sourceOf = (provider: Provider): string =>
  provider.api === "subscription"
    ? "this machine's Claude Code sign-in"
    : provider.api === "codex"
      ? "the ChatGPT login in ~/.codex/auth.json"
      : isKept(provider)
        ? provider.baseUrl
        : `${provider.baseUrl} · ${provider.key}`

/**
 * Settings › Models › Providers: where models come from. The Claude Code
 * subscription and a ChatGPT login for Codex are found on this machine with
 * nothing to set up; endpoints are added with a key reference. Each model can
 * be switched off, and is then offered nowhere and served to no one.
 */
export const ProvidersPanel = Html.component({
  name: "ProvidersPanel",
  props: Schema.Struct({
    open: OpenRow,
    providers: Schema.Array(Provider),
    /** Whether throne has answered for them yet (absent: it has). */
    loaded: Schema.optionalKey(Schema.Boolean),
  }),
  model: Schema.Struct({
    /** The provider whose models are open. */
    open: Schema.NullOr(Schema.String),
    /** The form: "new", or the name being edited; null when closed. */
    editing: Schema.NullOr(Schema.String),
    /** What the form was filled from; null for a new one. */
    read: Schema.NullOr(Provider),
    /** That one is gone by now: saving makes it anew. */
    gone: Schema.Boolean,
    /** It was changed somewhere else meanwhile: the form is to be filled from how it is now. */
    moved: Schema.Boolean,
    draft: Draft,
    busy: Schema.Boolean,
    error: Schema.NullOr(Schema.String),
    confirming: Schema.NullOr(Schema.String),
    /** The endpoint's answer while adding or editing: null until asked. */
    found: Schema.NullOr(Schema.Array(Found)),
    finding: Schema.Boolean,
    /** Why the endpoint gave no list; the by-hand field shows with it. */
    findError: Schema.NullOr(Schema.String),
    /** The by-hand ids field, for endpoints without a list or ids missing from it. */
    manual: Schema.Boolean,
    /** Providers being read again now. */
    refreshing: Schema.Array(Schema.String),
  }),
  message: ProvidersPanelMessage,
  events: SettingsSectionEvents,
  restore: false,
}).make({
  init: ($) =>
    $.set({
      open: null,
      editing: null,
      read: null,
      gone: false,
      moved: false,
      draft: blank,
      busy: false,
      error: null,
      confirming: null,
      found: null,
      finding: false,
      findError: null,
      manual: false,
      refreshing: [],
    }),
  onPropsChange: (props, previous) =>
    props.providers !== previous.providers ? M.SawProviders() : undefined,
  update: {
    ToggledModels: ($, { name }) => $.evolve({ open: (open) => (open === name ? null : name) }),
    ToggledAvailable: ($, { model, available }) =>
      $.evolve({ error: null }).run(SetAvailable.make({ model, available })),
    SucceededAvailable: ($, { model, available }) =>
      $.emit(
        SettingsSectionEvents.Changed({ what: "providers" }),
        SettingsSectionEvents.Noticed({ text: `${model} is ${available ? "on" : "off"}` }),
      ),
    ClickedAdd: ($) =>
      $.evolve({
        editing: "new",
        read: null,
        gone: false,
        moved: false,
        draft: blank,
        error: null,
        found: null,
        findError: null,
        manual: false,
      }),
    ClickedEdit: ($, { name }) => {
      const provider = $.props.providers.find((one) => one.name === name)
      if (!provider || provider.api === "codex" || provider.api === "subscription") return $.model
      return $.evolve({
        editing: name,
        read: provider,
        gone: false,
        moved: false,
        error: null,
        found: null,
        findError: null,
        manual: false,
        draft: draftOf(provider),
      })
    },
    ClickedCancel: ($) => $.evolve({ editing: null }),
    PickedApi: ($, { api }) =>
      $.evolve({ draft: (draft) => ({ ...draft, api }), found: null, findError: null }),
    Edited: ($, { slot, value }) =>
      $.evolve({
        draft: (draft) => ({ ...draft, [slot]: value }),
        // A changed endpoint or key needs asking again.
        ...(slot === "baseUrl" || slot === "key" ? { found: null, findError: null } : {}),
      }),
    ClickedFind: ($) => {
      const { draft, finding } = $.model
      if (finding) return $.model
      if (!/^https?:\/\//.test(draft.baseUrl.trim()))
        return $.evolve({ findError: "The endpoint is an http:// or https:// address." })
      const key = draft.key.trim() || keptFor($.props.providers, $.model.editing)
      if (key === "")
        return $.evolve({
          findError: noMachine()
            ? "Give its key first."
            : "Give its key reference first (op://… or env:NAME).",
        })
      return $.evolve({ finding: true, findError: null, error: null }).run(
        ProbeModels.make({
          baseUrl: draft.baseUrl.trim().replace(/\/+$/, ""),
          api: draft.api,
          key,
        }),
      )
    },
    SucceededFind: ($, { ids }) =>
      $.evolve({
        finding: false,
        found: ids.map((id) => ({ id, on: true })),
        findError: ids.length === 0 ? "The endpoint listed no models; name them by hand." : null,
        manual: ids.length === 0 ? true : $.model.manual,
      }),
    FailedFind: ($, { reason }) =>
      $.evolve({ finding: false, findError: reason, found: null, manual: true }),
    ToggledFound: ($, { id }) =>
      $.evolve({
        found: (found) =>
          found === null
            ? null
            : found.map((one) => (one.id === id ? { ...one, on: !one.on } : one)),
      }),
    ClickedManual: ($) => $.evolve({ manual: !$.model.manual }),
    ClickedRefresh: ($, { name }) => {
      if ($.model.refreshing.includes(name)) return $.model
      const before =
        $.props.providers.find((one) => one.name === name)?.models.map((one) => one.id) ?? []
      return $.evolve({ refreshing: (all) => [...all, name], error: null }).run(
        RefreshModels.make({ name, before }),
      )
    },
    FailedRefresh: ($, { name }) =>
      $.evolve({ refreshing: (all) => all.filter((one) => one !== name) }).emit(
        SettingsSectionEvents.Changed({ what: "providers" }),
      ),
    SucceededRefresh: ($, { name, added, gone }) =>
      $.evolve({ refreshing: (all) => all.filter((one) => one !== name) }).emit(
        SettingsSectionEvents.Changed({ what: "providers" }),
        SettingsSectionEvents.Noticed({
          text:
            added === 0 && gone === 0
              ? `${name}'s models are up to date`
              : `${name}: ${[added > 0 ? `${added} new` : "", gone > 0 ? `${gone} no longer offered` : ""].filter(Boolean).join(", ")}`,
        }),
      ),
    Submitted: ($) => {
      const { draft, editing, busy } = $.model
      if (busy || editing === null) return $.model
      const name = draft.name.trim()
      const byHand = draft.models
        .split(/[\s,]+/)
        .map((one) => one.trim())
        .filter((one) => one !== "")
      if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(name))
        return $.evolve({ error: "A name is lowercase letters, digits and hyphens." })
      if (!/^https?:\/\//.test(draft.baseUrl.trim()))
        return $.evolve({ error: "The endpoint is an http:// or https:// address." })
      const read = $.model.read
      // The one that is edited as the form was filled from it: what became of it since is throne's to say.
      const edited = editing === "new" ? undefined : editing
      const others = saved($.props.providers).filter((one) => one.name !== edited)
      const kept = read === null || $.model.gone ? undefined : saved([read])[0]
      const before = kept ? [...others, kept] : others
      const found = $.model.found ?? []
      // Every model found is saved, so a later refresh does not offer it again as
      // new; the unticked ones are switched off. Editing without asking again keeps
      // the list as it is (the server reads it again when the endpoint or key changed).
      const ids = [
        ...new Set([
          ...(found.length > 0 || kept === undefined ? [] : kept.models.map((one) => one.id)),
          ...found.map((one) => one.id),
          ...byHand,
        ]),
      ]
      if (ids.length === 0)
        return $.evolve({
          error: "Find its models first, or name them by hand if the endpoint has no list.",
        })
      const provider: Provider = {
        name,
        api: draft.api,
        baseUrl: draft.baseUrl.trim().replace(/\/+$/, ""),
        key: draft.key.trim() || (kept && isKept(kept) ? kept.key : ""),
        ...(kept?.headers ? { headers: kept.headers } : {}),
        // A model kept keeps what throne knew of it (its window, its reasoning).
        models: ids.map((id) => kept?.models.find((one) => one.id === id) ?? { id }),
      }
      const providers = [...others, provider]
      const off = found.filter((one) => !one.on).map((one) => `${name}/${one.id}`)
      return $.evolve({ busy: true, error: null }).run(
        SaveProviders.make({ providers, was: before, text: `Saved ${name}`, off }),
      )
    },
    SucceededSave: ($, { text }) =>
      $.evolve({ busy: false, editing: null, found: null, findError: null, manual: false }).emit(
        SettingsSectionEvents.Changed({ what: "providers" }),
        SettingsSectionEvents.Noticed({ text }),
      ),
    Failed: ($, { reason, moved }) => {
      if (!moved) return $.evolve({ busy: false, refreshing: [], error: reason })
      return $.set({
        ...refilled($.model, $.props.providers),
        busy: false,
        refreshing: [],
        error: reason,
        moved: true,
      }).emit(SettingsSectionEvents.Changed({ what: "providers" }))
    },
    SawProviders: ($) =>
      $.model.moved ? $.set({ ...refilled($.model, $.props.providers), moved: false }) : $.model,
    ClickedRemove: ($, { name }) => $.evolve({ confirming: name }),
    ClickedKeep: ($) => $.evolve({ confirming: null }),
    ClickedConfirmRemove: ($, { name }) =>
      $.evolve({ confirming: null, busy: true }).run(
        SaveProviders.make({
          providers: saved($.props.providers).filter((one) => one.name !== name),
          was: saved($.props.providers),
          text: `Removed ${name}`,
        }),
      ),
  },
  view: (h, model) => {
    const included = h.props.providers.find(isIncluded)
    const providers = h.props.providers.filter((one) => !isIncluded(one))
    // Only for "new" and "read 5m ago": a stale minute in a render is harmless.
    const now = Date.now()
    const open = providers.find((one) => one.name === model.open)
    const { draft } = model
    const field = (
      id: string,
      label: string,
      slot: typeof Slot.Type,
      placeholder: string,
      hint?: string,
      secret = false,
    ) =>
      FormRow(
        h,
        { label, for: h.id(id), key: id },
        h.input
          .id(h.id(id))
          .class(fieldClass("font-mono"))
          .attr("type", secret ? "password" : "text")
          .attr("autocomplete", secret ? "new-password" : "off")
          .attr("spellcheck", "false")
          .attr("placeholder", placeholder)
          .value(draft[slot])
          .on("input", ({ value }) => M.Edited({ slot, value })),
        hint !== undefined && Hint(h, hint),
      )
    return Setting(
      h,
      {
        section: "models",
        row: "providers",
        open: h.props.open,
        summary: included
          ? included.models.map((one) => one.name ?? one.id).join(", ")
          : h.props.loaded === false && providers.length === 0
            ? null
            : `${count(providers.length, "provider")}, ${count(poolOf(providers).length, "model")} on`,
        title: "Providers",
        hook: "providers",
        description: noMachine()
          ? "You can also add your own accounts. Their usage does not count against your plan."
          : "Where models come from: sign-ins found on this machine, and endpoints you add. Every model but the subscription's is served through throne's gateway.",
        actions:
          model.editing === null
            ? [Button(h, { label: "Add a provider" }).on("click", M.ClickedAdd())]
            : [],
      },
      model.error !== null && ErrorLine(h, model.error),
      included !== undefined &&
        h.div.class("flex flex-col gap-2").children(
          h.h3.class("text-13 font-medium text-strong").children("Comes with Throne"),
          included.models.map((one) =>
            h.div
              .key(one.id)
              .class("flex flex-wrap items-baseline gap-x-3 gap-y-1")
              .children(
                h.span.class("text-13").children(one.name ?? one.id),
                one.reasoningEfforts?.length
                  ? h.span
                      .class("text-12 text-muted")
                      .children(
                        `Thinking effort · ${one.reasoningEfforts.map(effortName).join(" · ")}`,
                      )
                  : false,
              ),
          ),
        ),
      h.props.loaded === false && h.props.providers.length === 0
        ? Skeleton(h, { label: "Loading the providers…", rows: 3 })
        : (!included || providers.length > 0) &&
            Table(h, {
              hook: "providers-table",
              label: "Providers",
              stack: true,
              rowHeader: true,
              columns: [
                { label: "Provider" },
                { label: "Source" },
                { label: "Models" },
                { label: "Actions", hidden: true },
              ],
              rows: providers.map((provider) => {
                const on = provider.models.filter((one) => one.available !== false).length
                const found = provider.api === "subscription" || provider.api === "codex"
                const error = found ? undefined : provider.refreshed?.error
                return {
                  key: provider.name,
                  ...(error && {
                    under: h.div
                      .class("provider-trouble flex flex-col gap-1 text-12")
                      .children(
                        h.p.class("text-bad").children(troubleOf(error)),
                        h.details.children(
                          h.summary
                            .class("w-fit cursor-pointer text-muted hover:text-strong")
                            .attr("aria-label", `Details of ${provider.name}'s error`)
                            .children("Details"),
                          h.p.class("pt-1 font-mono wrap-anywhere text-muted").children(error),
                        ),
                      ),
                  }),
                  cells: [
                    h.span
                      .class("text-13 font-medium text-strong")
                      .children(
                        provider.api === "subscription"
                          ? "Claude Code subscription"
                          : provider.api === "codex"
                            ? "ChatGPT / Codex"
                            : provider.name,
                      ),
                    h.span
                      .class("flex min-w-0 flex-col")
                      .children(
                        h.span
                          .class("text-13")
                          .children(found ? "Detected on this machine" : "Added"),
                        Trunc(h, sourceOf(provider), "font-mono text-12 text-muted"),
                        !found &&
                          refreshedText(provider, now) !== undefined &&
                          h.span
                            .class("text-12 text-muted")
                            .children(refreshedText(provider, now)!),
                      ),
                    h.span
                      .class("text-13 whitespace-nowrap")
                      .children(`${on} of ${provider.models.length} on`),
                    model.confirming === provider.name
                      ? Confirm(h, {
                          question: `Remove ${provider.name}? Its models leave every chain and picker.`,
                          yes: "Remove",
                          confirm: M.ClickedConfirmRemove({ name: provider.name }),
                          no: "Keep",
                          cancel: M.ClickedKeep(),
                        })
                      : h.span.class("flex items-center gap-3 whitespace-nowrap").children(
                          Button(h, {
                            kind: "link",
                            label: model.open === provider.name ? "Hide models" : "Models",
                            ariaLabel: `${model.open === provider.name ? "Hide" : "Show"} ${provider.name}'s models`,
                          }).on("click", M.ToggledModels({ name: provider.name })),
                          !found &&
                            Button(h, {
                              kind: "link",
                              label: model.refreshing.includes(provider.name)
                                ? "Refreshing…"
                                : "Refresh models",
                              ariaLabel: `Read ${provider.name}'s models from its endpoint again`,
                              pending: model.refreshing.includes(provider.name),
                            })
                              .attr("title", "Ask the endpoint which models it serves now")
                              .on("click", M.ClickedRefresh({ name: provider.name })),
                          !found &&
                            Button(h, {
                              kind: "link",
                              label: "Edit",
                              ariaLabel: `Edit ${provider.name}`,
                            }).on("click", M.ClickedEdit({ name: provider.name })),
                          !found &&
                            Button(h, {
                              kind: "link",
                              label: "Remove",
                              ariaLabel: `Remove ${provider.name}`,
                            }).on("click", M.ClickedRemove({ name: provider.name })),
                        ),
                  ],
                }
              }),
            }),
      open !== undefined &&
        h.div.class("provider-models flex flex-col gap-2 border-t border-line pt-3").children(
          h.h3.class("text-13 font-medium text-strong").children(`${open.name}'s models`),
          Table(h, {
            hook: "provider-models-table",
            label: `${open.name}'s models`,
            stack: true,
            columns: [{ label: "Model" }, { label: "Named as" }, { label: "Available" }],
            rows: open.models.map((one) => {
              const id = `${open.name}/${one.id}`
              const available = one.available !== false
              return {
                key: one.id,
                ...(available && one.gone !== true ? {} : { muted: true }),
                cells: [
                  h.span
                    .class("flex min-w-0 flex-wrap items-center gap-2")
                    .children(
                      h.span.class("font-mono text-12").children(one.id),
                      one.gone === true
                        ? Tag(h, "not offered anymore", { hook: "model-gone" })
                        : isNew(one, now) && Tag(h, "new", { tone: "accent", hook: "model-new" }),
                    ),
                  h.span.class("font-mono text-12").children(id),
                  h.input
                    .attr("type", "checkbox")
                    .attr("aria-label", `${id} available`)
                    .checked(available)
                    .on("change", M.ToggledAvailable({ model: id, available: !available })),
                ],
              }
            }),
          }),
        ),
      model.editing !== null &&
        h.form
          .class("provider-form flex flex-col gap-3 border-t border-line pt-4")
          .attr("aria-label", model.editing === "new" ? "Add a provider" : `Edit ${draft.name}`)
          .on("submit", M.Submitted(), { preventDefault: true })
          .children(
            field("name", "Name", "name", "openrouter", "Its models are named <name>/<model>."),
            FormRow(
              h,
              { label: "Speaks", key: "api" },
              Segmented(h, {
                label: "Speaks",
                items: [
                  {
                    label: "OpenAI chat",
                    on: draft.api === "openai-chat",
                    message: M.PickedApi({ api: "openai-chat" }),
                    key: "openai-chat",
                  },
                  {
                    label: "Anthropic Messages",
                    on: draft.api === "anthropic",
                    message: M.PickedApi({ api: "anthropic" }),
                    key: "anthropic",
                  },
                ],
              }),
            ),
            field("base", "Endpoint", "baseUrl", "https://api.example.com/v1"),
            field(
              "key",
              "API key",
              "key",
              !noMachine()
                ? "op://vault/item/credential or env:NAME"
                : keptFor(providers, model.editing) === ""
                  ? ""
                  : "Kept. Type another to change it",
              noMachine()
                ? "Sealed, sent to this endpoint alone, and never shown again."
                : "A reference, never the key itself.",
              noMachine(),
            ),
            FormRow(
              h,
              { label: "Models", key: "found" },
              h.div.class("flex flex-col gap-2").children(
                h.div.class("flex flex-wrap items-center gap-3").children(
                  Button(h, {
                    label: model.finding
                      ? "Asking the endpoint…"
                      : model.found === null
                        ? "Find its models"
                        : "Ask again",
                    hook: "provider-find",
                    pending: model.finding,
                  }).on("click", M.ClickedFind()),
                  model.found !== null &&
                    model.found.length > 0 &&
                    h.span
                      .class("text-12 text-muted")
                      .children(
                        `${model.found.filter((one) => one.on).length} of ${model.found.length} on`,
                      ),
                ),
                model.findError !== null && ErrorLine(h, model.findError),
                model.found !== null &&
                  model.found.length > 0 &&
                  h.ul
                    .class(
                      "provider-found flex max-h-64 flex-col gap-1 overflow-y-auto rounded-surface border border-line p-2",
                    )
                    .attr("aria-label", "Models the endpoint serves")
                    .children(
                      model.found.map((one) =>
                        h.li.key(one.id).children(
                          h.label
                            .class("flex cursor-pointer items-center gap-2 font-mono text-12")
                            .children(
                              h.input
                                .attr("type", "checkbox")
                                .checked(one.on)
                                .on("change", M.ToggledFound({ id: one.id })),
                              one.id,
                            ),
                        ),
                      ),
                    ),
                Hint(
                  h,
                  model.editing === "new"
                    ? "throne reads them from the endpoint's model list, and again every hour; ticked ones are on."
                    : "Saved models stay; ask again to tick or untick what the endpoint offers now.",
                ),
                Button(h, {
                  kind: "link",
                  label: model.manual ? "Hide the by-hand ids" : "Add a model id by hand",
                }).on("click", M.ClickedManual()),
              ),
            ),
            model.manual &&
              field(
                "models",
                "By hand",
                "models",
                "deepseek-v4.1-flash, glm-5.3",
                "For an endpoint with no model list, or an id it does not list: separated by commas.",
              ),
            h.div.class("flex flex-wrap gap-2").children(
              Button(h, {
                kind: "primary",
                type: "submit",
                pending: model.busy,
                label: model.busy ? "Saving…" : model.editing === "new" ? "Add provider" : "Save",
              }),
              Button(h, { kind: "quiet", label: "Cancel" }).on("click", M.ClickedCancel()),
            ),
          ),
    )
  },
})
