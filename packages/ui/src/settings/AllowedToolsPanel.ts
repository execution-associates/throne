import { Command, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Effect, Schema } from "effect"
import { fieldClass } from "../ui/Field.ts"
import { Loading } from "../ui/Loading.ts"
import { Switch } from "../ui/Switch.ts"
import { AllowedTools, loadAllowedTools, saveAllowedTools } from "./client.ts"
import { SettingsSectionEvents } from "./events.ts"
import { Empty, ErrorLine } from "./parts.ts"
import { count, OpenRow, Setting, unread } from "./Setting.ts"

export const AllowedToolsPanelMessage = UiSchema.TaggedEnum({
  Loaded: { loaded: AllowedTools },
  Failed: { reason: Schema.String },
  Searched: { query: Schema.String },
  Toggled: { name: Schema.String },
  Asked: {},
  Saved: { ask: Schema.Boolean, tools: Schema.Array(Schema.String) },
})
const M = AllowedToolsPanelMessage

export const LoadAllowedTools = Command.make("settings/LoadAllowedTools", {}, () =>
  Effect.promise(async () => {
    const answer = await loadAllowedTools()
    return answer.ok ? M.Loaded({ loaded: answer.value }) : M.Failed({ reason: answer.reason })
  }),
)
export const SaveAllowedTools = Command.make(
  "settings/SaveAllowedTools",
  { args: { ask: Schema.Boolean, tools: Schema.Array(Schema.String) }, mode: "queue" },
  (to) =>
    Effect.promise(async () => {
      const answer = await saveAllowedTools(to)
      return answer.ok ? M.Saved(answer.value) : M.Failed({ reason: answer.reason })
    }),
)

/** At most this many that are not allowed are drawn; a search finds the rest. */
const shownMost = 40

/**
 * Settings › Agents › Ask before acting: whether the agents of a throne on no machine ask first, and
 * what they use without asking all the same. Those that are allowed come first, so that what was given away is seen at once.
 */
export const AllowedToolsPanel = Html.component({
  name: "AllowedToolsPanel",
  props: Schema.Struct({ open: OpenRow }),
  model: Schema.Struct({
    loaded: Schema.NullOr(AllowedTools),
    error: Schema.NullOr(Schema.String),
    query: Schema.String,
  }),
  message: AllowedToolsPanelMessage,
  events: SettingsSectionEvents,
  restore: false,
}).make({
  init: ($) => $.set({ loaded: null, error: null, query: "" }).run(LoadAllowedTools.make()),
  update: {
    Loaded: ($, { loaded }) =>
      $.evolve({ loaded, error: $.model.loaded === null ? null : $.model.error }),
    // What was pressed may not be so: read again what is.
    Failed: ($, { reason }) =>
      $.model.loaded === null
        ? $.evolve({ error: reason })
        : $.evolve({ error: reason }).run(LoadAllowedTools.make()),
    Searched: ($, { query }) => $.evolve({ query }),
    Toggled: ($, { name }) => {
      const { loaded } = $.model
      if (loaded === null) return $.model
      const tools = loaded.tools.includes(name)
        ? loaded.tools.filter((one) => one !== name)
        : [...loaded.tools, name]
      return $.evolve({ error: null, loaded: { ...loaded, tools } }).run(
        SaveAllowedTools.make({ ask: loaded.ask, tools }),
      )
    },
    Asked: ($) => {
      const { loaded } = $.model
      if (loaded === null) return $.model
      const ask = !loaded.ask
      return $.evolve({ error: null, loaded: { ...loaded, ask } }).run(
        SaveAllowedTools.make({ ask, tools: loaded.tools }),
      )
    },
    Saved: ($, to) =>
      $.evolve({ loaded: (loaded) => (loaded === null ? null : { ...loaded, ...to }) }),
  },
  view: (h, { loaded, error, query }) => {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean)
    const found = (loaded?.asked ?? []).filter(({ name, about }) =>
      words.every((word) => `${name} ${about}`.toLowerCase().includes(word)),
    )
    const allowed = (name: string) => loaded?.tools.includes(name) === true
    const given = found.filter((one) => allowed(one.name))
    const asked = found.filter((one) => !allowed(one.name))
    const id = h.id("allowed-tools-search")
    const tools = (known: typeof AllowedTools.Type) => [
      h.p
        .key("about")
        .class("text-12 text-muted")
        .children("Tools that are on here are used without asking all the same."),
      h.label.key("label").class("sr-only").attr("for", id).children("Search tools"),
      h.input
        .key("search")
        .id(id)
        .class(fieldClass("max-w-field min-w-0"))
        .attr("type", "search")
        .attr("spellcheck", "false")
        .attr("autocomplete", "off")
        .attr("placeholder", `Search ${known.asked.length} tools`)
        .value(query)
        .on("input", ({ value }) => M.Searched({ query: value })),
      found.length === 0 && Empty(h, "No tool matches."),
      ...[...given, ...asked.slice(0, shownMost)].map((one) =>
        Switch(h, {
          label: one.name,
          hint: one.about,
          on: allowed(one.name),
          message: M.Toggled({ name: one.name }),
        }),
      ),
      asked.length > shownMost &&
        h.p
          .key("more")
          .class("text-12 text-muted")
          .children(`${asked.length - shownMost} more: search to find one.`),
    ]
    return Setting(
      h,
      {
        section: "agents",
        row: "allowed-tools",
        open: h.props.open,
        summary:
          loaded === null
            ? unread(error)
            : !loaded.ask
              ? "Off"
              : loaded.tools.length === 0
                ? "On"
                : `On, but for ${count(loaded.tools.length, "tool")}`,
        title: "Ask before acting",
        hook: "allowed-tools",
        description:
          "Agents work without stopping, and put what only you can decide in your Inbox. With this on, each waits for your yes before it changes or sends something. That is slower, and safer when agents read pages or mail by strangers, whose words could mislead them.",
      },
      error !== null && ErrorLine(h, error),
      loaded === null
        ? error === null && Loading(h, "Loading the tools…")
        : h.div
            .class("flex min-w-0 flex-col gap-3")
            .children(
              Switch(h, { label: "Ask before acting", on: loaded.ask, message: M.Asked() }),
              ...(loaded.ask ? tools(loaded) : []),
            ),
    )
  },
})
