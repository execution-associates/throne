import { Command, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Effect, Schema } from "effect"
import { Button } from "../ui/Button.ts"
import { fieldClass } from "../ui/Field.ts"
import { Form, FormRow } from "../ui/FormRow.ts"
import { Loading } from "../ui/Loading.ts"
import { Segmented } from "../ui/Segmented.ts"
import { connectionsRoute, href } from "../routes.ts"
import { Intro, Panel } from "../ui/Panel.ts"
import { Table, Trunc } from "../ui/Table.ts"
import {
  type AgentSecret,
  AgentSecrets,
  loadAgentSecrets,
  removeAgentSecret,
  saveAgentSecret,
} from "./client.ts"
import { SettingsSectionEvents } from "./events.ts"
import { Confirm, Empty, ErrorLine, State } from "./parts.ts"

const Field = Schema.Literals(["name", "value", "note", "host", "header", "template"])
type Field = typeof Field.Type

const Show = Schema.Literals(["All", "In Throne", "Linked", "Problems"])
type Show = typeof Show.Type
/** Which secrets each choice shows. */
const showing: Record<Show, (secret: AgentSecret) => boolean> = {
  All: () => true,
  "In Throne": (one) => one.linked === undefined && one.onePassword === undefined,
  Linked: (one) => one.linked !== undefined || one.onePassword !== undefined,
  Problems: (one) => one.problem !== undefined,
}

export const AgentSecretsPanelMessage = UiSchema.TaggedEnum({
  Loaded: { loaded: AgentSecrets },
  FailedLoad: { reason: Schema.String, absent: Schema.Boolean },
  Edited: { field: Field, value: Schema.String },
  Searched: { query: Schema.String },
  PickedShow: { show: Show },
  ClickedAdd: {},
  Saved: {},
  SucceededSave: { loaded: AgentSecrets, name: Schema.String },
  ClickedEdit: { name: Schema.String },
  ClickedNew: {},
  ClickedRemove: { name: Schema.String },
  ClickedKeep: {},
  ConfirmedRemove: { name: Schema.String },
  SucceededRemove: { loaded: AgentSecrets, name: Schema.String },
  Failed: { reason: Schema.String },
})
const M = AgentSecretsPanelMessage

export const LoadAgentSecrets = Command.make("settings/LoadAgentSecrets", {}, () =>
  Effect.promise(async () => {
    const answer = await loadAgentSecrets()
    return answer.ok
      ? M.Loaded({ loaded: answer.value })
      : M.FailedLoad({ reason: answer.reason, absent: answer.absent })
  }),
)

export const SaveAgentSecret = Command.make(
  "settings/SaveAgentSecret",
  {
    args: {
      name: Schema.String,
      value: Schema.String,
      note: Schema.String,
      host: Schema.String,
      header: Schema.String,
      template: Schema.String,
      /** Whether it was sent before: an emptied host then stops sending it. */
      sent: Schema.Boolean,
    },
    mode: "queue",
  },
  ({ name, value, note, host, header, template, sent }) =>
    Effect.promise(async () => {
      // An empty value keeps the saved one; the note is sent as typed, so it can be cleared.
      const send =
        host !== ""
          ? { send: { host, header, template: template || "{secret}" } }
          : sent
            ? { send: null }
            : {}
      const answer = await saveAgentSecret(
        value === "" ? { name, note, ...send } : { name, value, note, ...send },
      )
      return answer.ok
        ? M.SucceededSave({ loaded: answer.value, name })
        : M.Failed({ reason: answer.reason })
    }),
)

export const RemoveAgentSecret = Command.make(
  "settings/RemoveAgentSecret",
  { args: { name: Schema.String }, mode: "queue" },
  ({ name }) =>
    Effect.promise(async () => {
      const answer = await removeAgentSecret(name)
      return answer.ok
        ? M.SucceededRemove({ loaded: answer.value, name })
        : M.Failed({ reason: answer.reason })
    }),
)

const Draft = Schema.Struct({
  name: Schema.String,
  value: Schema.String,
  note: Schema.String,
  host: Schema.String,
  header: Schema.String,
  template: Schema.String,
})
const emptyDraft = { name: "", value: "", note: "", host: "", header: "", template: "" }
/** A variable's name, as `throne secret exec` sets it (the server's rule, fnox.ts). */
const nameRule = /^[A-Za-z_][A-Za-z0-9_]*$/

/** Where a secret's value lives: in throne, or the 1Password reference as written. */
const source = (secret: AgentSecret) =>
  secret.linked !== undefined
    ? `Linked: ${secret.linked.vault} › ${secret.linked.item}`
    : secret.onePassword === undefined
      ? "In Throne"
      : `1Password ${secret.onePassword}`

/** At most this many rows; a search narrows the rest. */
const shownMost = 100

/** The secrets every word of `query` is in, as search_secrets matches them (name, note, reference, host). */
export const matching = (secrets: ReadonlyArray<AgentSecret>, query: string) => {
  const plain = (text: string) => text.toLowerCase().replace(/[_-]+/g, " ")
  const words = plain(query).trim().split(/\s+/).filter(Boolean)
  if (words.length === 0) return secrets
  return secrets.filter((secret) => {
    const text = plain(
      [secret.name, secret.note ?? "", secret.onePassword ?? "", secret.send?.host ?? ""].join(" "),
    )
    return words.every((word) => text.includes(word))
  })
}

/** How it stands: why it could not be read, else how often it was served, and to whom last. */
const standing = <M>(h: Html.H<M>, secret: AgentSecret) => {
  if (secret.problem !== undefined) return h.span.class("text-12 text-bad").children(secret.problem)
  if (secret.served > 0) {
    const times = secret.served === 1 ? "Served once" : `Served ${secret.served} times`
    return h.span.children(
      secret.readBy === undefined ? times : `${times}, last to ${secret.readBy}`,
    )
  }
  return State(h, null, "Not read yet")
}

/** Where else it goes: the host the tap sends it to, the jobs that read it. */
const uses = <M>(h: Html.H<M>, secret: AgentSecret) => {
  const jobs = secret.usedBy ?? []
  const apps = secret.apps ?? []
  return h.div.class("flex flex-col gap-1 text-12 text-muted").children(
    standing(h, secret),
    secret.send !== undefined &&
      h.span.children(`Sent to ${secret.send.host} as ${secret.send.header}`),
    jobs.length > 0 &&
      h.span.children(
        `Used by ${jobs.length === 1 ? "1 job" : `${jobs.length} jobs`}: ${jobs.join(", ")}`,
      ),
    apps.length > 0 &&
      h.span.children(
        `Used by ${apps.length === 1 ? "1 app" : `${apps.length} apps`}: `,
        apps.flatMap((app, at) => [
          at > 0 && ", ",
          h.a
            .key(app)
            .class("text-accent no-underline hover:underline")
            .attr("href", href(connectionsRoute("apps", app)))
            .children(app),
        ]),
      ),
  )
}

/**
 * Connections › Secrets: every key throne keeps, one kind. Each has a name (the
 * variable `throne secret exec` sets), a note, a value typed into a masked
 * field (kept in throne, or an op://vault/item/field reference read from
 * 1Password and cached for an hour), and optionally a host throne's tap sends
 * it to as a header. A value is never shown again, and is masked from every
 * session's model. They change only from this machine's own throne: through
 * Access the server refuses it.
 */
export const AgentSecretsPanel = Html.component({
  name: "AgentSecretsPanel",
  props: Schema.Struct({
    /** Whether throne is on a machine: 1Password, the tap and a command to hand a value to are there. */
    machine: Schema.Boolean,
    /** What it opens searching for: one secret's name, from a link to it. */
    find: Schema.optionalKey(Schema.String),
  }),
  model: Schema.Struct({
    loaded: Schema.NullOr(AgentSecrets),
    draft: Draft,
    /** The secret being changed, by name; null while adding one. */
    editing: Schema.NullOr(Schema.String),
    absent: Schema.Boolean,
    error: Schema.NullOr(Schema.String),
    saving: Schema.Boolean,
    confirming: Schema.NullOr(Schema.String),
    /** What the list is narrowed to. */
    query: Schema.String,
    show: Show,
    /** Whether the form for a new one is open. */
    adding: Schema.Boolean,
  }),
  message: AgentSecretsPanelMessage,
  events: SettingsSectionEvents,
  restore: false,
}).make({
  init: ($) =>
    $.set({
      loaded: null,
      draft: emptyDraft,
      editing: null,
      absent: false,
      error: null,
      saving: false,
      confirming: null,
      query: $.props.find ?? "",
      show: "All",
      adding: false,
    }).run(LoadAgentSecrets.make()),
  update: {
    Loaded: ($, { loaded }) => $.evolve({ loaded, error: null }),
    FailedLoad: ($, { reason, absent }) => $.evolve({ absent, error: absent ? null : reason }),
    Edited: ($, { field, value }) => $.evolve({ draft: (draft) => ({ ...draft, [field]: value }) }),
    Searched: ($, { query }) => $.evolve({ query }),
    PickedShow: ($, { show }) => $.evolve({ show }),
    ClickedAdd: ($) => $.evolve({ adding: true, editing: null, error: null, draft: emptyDraft }),
    Saved: ($) => {
      if ($.model.saving) return $.model
      const { name, value, note, host, header, template } = $.model.draft
      const editing = $.model.editing
      const sent =
        editing !== null &&
        $.model.loaded?.secrets.find((one) => one.name === editing)?.send !== undefined
      return $.evolve({ error: null, saving: true }).run(
        SaveAgentSecret.make({
          name: name.trim(),
          value: value.trim(),
          note: note.trim(),
          host: host.trim(),
          header: header.trim(),
          template: template.trim(),
          sent,
        }),
      )
    },
    SucceededSave: ($, { loaded, name }) =>
      $.evolve({ loaded, draft: emptyDraft, editing: null, adding: false, saving: false }).emit(
        SettingsSectionEvents.Noticed({ text: `Saved ${name}.` }),
      ),
    ClickedEdit: ($, { name }) => {
      const secret = $.model.loaded?.secrets.find((one) => one.name === name)
      return $.evolve({
        editing: name,
        adding: false,
        error: null,
        draft: {
          name,
          value: "",
          note: secret?.note ?? "",
          host: secret?.send?.host ?? "",
          header: secret?.send?.header ?? "",
          template: secret?.send?.template ?? "",
        },
      })
    },
    ClickedNew: ($) => $.evolve({ editing: null, adding: false, error: null, draft: emptyDraft }),
    ClickedRemove: ($, { name }) => $.evolve({ confirming: name }),
    ClickedKeep: ($) => $.evolve({ confirming: null }),
    ConfirmedRemove: ($, { name }) =>
      $.evolve({ confirming: null, error: null }).run(RemoveAgentSecret.make({ name })),
    SucceededRemove: ($, { loaded, name }) =>
      $.evolve({
        loaded,
        editing: (editing) => (editing === name ? null : editing),
        draft: (draft) => ($.model.editing === name ? emptyDraft : draft),
      }).emit(SettingsSectionEvents.Noticed({ text: `Removed ${name}.` })),
    Failed: ($, { reason }) => $.evolve({ error: reason, saving: false }),
  },
  view: (h, model) => {
    const { machine } = h.props
    const panel = {
      title: "Secrets",
      hook: "agent-secrets",
    }
    const about = !machine
      ? "Every key your jobs and connected apps use, kept sealed. A job gets one by naming it in its settings. Where a value would show in a file an agent reads or in a tool's answer, it stands as ⟨secret NAME⟩, so no agent here is given it that way. What you type into a message yourself stays as you typed it. A value is never shown here, and only you change them, signed in on this page."
      : "A command gets one with throne secret exec NAME -- command, a job or an app by naming it, an API by having it sent to its host as a header. Agents see ⟨secret NAME⟩ in place of a value unless they ask to reveal it. Values are never shown here, and change only from this machine's own throne, never through Access."
    const error = model.error !== null && ErrorLine(h, model.error)
    if (model.absent) return Panel(h, panel, Empty(h, "Not available on this throne."))
    if (model.loaded === null)
      return Panel(h, panel, error, model.error === null && Loading(h, "Loading the secrets…"))
    const all = model.loaded.secrets
    // A choice whose secrets are gone (the last problem solved) reads as All.
    const show = all.some(showing[model.show]) ? model.show : "All"
    const found = matching(all.filter(showing[show]), model.query)
    const choices = Show.literals
      .map((label) => ({ label, count: all.filter(showing[label]).length }))
      .filter((one) => one.label === "All" || one.count > 0)
    const secrets = found.slice(0, shownMost)
    const draft = model.draft
    const editing = model.editing
    const input = (
      field: Field,
      label: string,
      options: {
        readonly type?: "text" | "password"
        readonly placeholder: string
        readonly readonly?: boolean
      },
      hint: string,
    ) =>
      FormRow(
        h,
        { label, for: h.id(`agent-secret-${field}`) },
        h.div.class("flex min-w-0 flex-1 flex-col gap-1").children(
          h.input
            .id(h.id(`agent-secret-${field}`))
            .class(fieldClass(`max-w-field min-w-0${field === "note" ? "" : " font-mono"}`))
            .attr("type", options.type ?? "text")
            .attr("spellcheck", "false")
            .attr("autocapitalize", "off")
            .attr("autocomplete", options.type === "password" ? "new-password" : "off")
            .attr("placeholder", options.placeholder)
            .attr("readonly", options.readonly ? "" : undefined)
            .value(draft[field])
            .on("input", ({ value }) => M.Edited({ field, value })),
          h.p.class("hint text-12 text-muted").children(hint),
        ),
      )
    const name = draft.name.trim()
    const ready =
      nameRule.test(name) &&
      (editing !== null || draft.value.trim() !== "") &&
      (draft.host.trim() === "" || draft.header.trim() !== "") &&
      !model.saving
    // The form takes the list's place, so it is where the eye is however long the list.
    if (model.adding || editing !== null)
      return Panel(
        h,
        { hook: "agent-secrets", title: editing === null ? "Add a secret" : `Change ${editing}` },
        error,
        Form(
          h,
          input(
            "name",
            "Name",
            { placeholder: "RUNPOD_API_KEY", readonly: editing !== null },
            machine
              ? "The variable throne secret exec sets: letters, digits and underscores."
              : "What a job calls it: letters, digits and underscores.",
          ),
          input(
            "value",
            "Value",
            { type: "password", placeholder: editing === null ? "" : "Leave empty to keep it" },
            !machine
              ? editing === null
                ? "The key itself, kept sealed and never shown again."
                : "A new value replaces the saved one; left empty, the saved one stays."
              : editing === null
                ? "The key itself, kept in throne and never shown again, or op://vault/item/field to read it from 1Password."
                : "A new value or op:// reference replaces the saved one; left empty, the saved one stays.",
          ),
          input("note", "Note", { placeholder: "What it is for" }, "Optional."),
          machine &&
            input(
              "host",
              "Send to host",
              { placeholder: "api.example.com" },
              "Optional: throne's tap sets it as a header on every request your sessions make to this one host, so they call the API without holding the key. Empty: not sent.",
            ),
          machine &&
            draft.host.trim() !== "" &&
            input(
              "header",
              "Header",
              { placeholder: "Authorization" },
              "The header that carries it.",
            ),
          machine &&
            draft.host.trim() !== "" &&
            input(
              "template",
              "Header value",
              { placeholder: "Bearer {secret}" },
              "{secret} is where the key goes; empty: the key alone.",
            ),
        ),
        h.div.class("flex gap-3").children(
          Button(h, {
            kind: "primary",
            label: model.saving ? "Saving…" : editing === null ? "Add" : "Save",
            pending: model.saving,
          })
            .attr("disabled", ready ? undefined : "")
            .on("click", M.Saved()),
          Button(h, { kind: "quiet", label: "Cancel" }).on("click", M.ClickedNew()),
        ),
      )
    const searchId = h.id("agent-secrets-search")
    return Panel(
      h,
      {
        ...panel,
        actions: [Button(h, { kind: "primary", label: "Add secret" }).on("click", M.ClickedAdd())],
      },
      Intro(h, about),
      error,
      choices.length > 1 &&
        h.div.class("overflow-x-auto").children(
          Segmented(h, {
            label: "Show",
            items: choices.map(({ label, count }) => ({
              label,
              count,
              on: show === label,
              message: M.PickedShow({ show: label }),
            })),
          }),
        ),
      // Shown while a search is on, too: it can never hide a filter it set.
      (all.length > 8 || model.query !== "") &&
        h.div.class("flex flex-col gap-1").children(
          h.label.class("sr-only").attr("for", searchId).children("Search secrets"),
          h.input
            .id(searchId)
            .class(fieldClass("agent-secrets-search max-w-field min-w-0"))
            .attr("type", "search")
            .attr("spellcheck", "false")
            .attr("autocomplete", "off")
            .attr("placeholder", `Search ${all.length} secrets`)
            .value(model.query)
            .on("input", ({ value }) => M.Searched({ query: value })),
          found.length > shownMost &&
            h.p
              .class("text-12 text-muted")
              .children(`The first ${shownMost} of ${found.length}; search to narrow them.`),
        ),
      all.length === 0
        ? Empty(h, "No secrets yet.")
        : secrets.length === 0
          ? Empty(h, `No secret matches “${model.query.trim()}”.`)
          : Table(h, {
              hook: "agent-secrets-list",
              label: "Secrets",
              rowHeader: true,
              stack: true,
              columns: [
                { label: "Name" },
                { label: "Note", wrap: true },
                { label: "Use", wrap: true },
                { label: "Actions", hidden: true },
              ],
              rows: secrets.map((secret) => ({
                key: secret.name,
                cells: [
                  h.div
                    .class("flex min-w-0 flex-col gap-1")
                    .children(
                      h.span.class("font-mono text-13 text-strong").children(secret.name),
                      Trunc(h, source(secret), "text-12 text-muted"),
                    ),
                  h.span.class("text-12 text-muted").children(secret.note ?? ""),
                  uses(h, secret),
                  model.confirming === secret.name
                    ? Confirm(h, {
                        question:
                          secret.linked === undefined
                            ? `Remove ${secret.name}? Agents stop getting it at once.`
                            : `Remove ${secret.name}? It is deleted in ${secret.linked.vault} too, and agents stop getting it at once.`,
                        yes: "Remove",
                        confirm: M.ConfirmedRemove({ name: secret.name }),
                        no: "Keep",
                        cancel: M.ClickedKeep(),
                      })
                    : h.div.class("flex gap-3").children(
                        Button(h, {
                          kind: "link",
                          label: "Change",
                          ariaLabel: `Change ${secret.name}`,
                        }).on("click", M.ClickedEdit({ name: secret.name })),
                        Button(h, {
                          kind: "link",
                          label: "Remove",
                          ariaLabel: `Remove ${secret.name}`,
                        }).on("click", M.ClickedRemove({ name: secret.name })),
                      ),
                ],
              })),
            }),
    )
  },
})
