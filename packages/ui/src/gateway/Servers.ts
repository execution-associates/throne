// Apps: the MCP servers behind throne's gateway. Which one is open is in the URL
// (/connections/apps/<id>), beside the list where there is room and in its place elsewhere.
import { inClaude } from "../embed/marker.ts"
import { Command, Subscription, UiSchema, type View } from "effect/ui"
import { Html, HtmlSubscription } from "effect/ui/html"
import { GatewayInput, GatewayView } from "@throne/protocol"
import { Effect, Schema as S, Stream } from "effect"
import { agoLong, ago } from "../domain/time.ts"
import { RowMenu, type MenuItem } from "../shell/Menu.ts"
import { Mark, type MarkKind } from "../ui.ts"
import { Button, ButtonLink } from "../ui/Button.ts"
import { fieldClass } from "../ui/Field.ts"
import { Modal } from "../ui/Modal.ts"
import { Panel } from "../ui/Panel.ts"
import { Loading, Spinner } from "../ui/Loading.ts"
import { Segmented } from "../ui/Segmented.ts"
import { BuiltIns } from "../connections/BuiltIns.ts"
import { needsPerson } from "../connections/watch.ts"
import { Icon } from "../icons.ts"
import { connectionsRoute, gatewayRoute, href } from "../routes.ts"
import { Empty, ErrorLine } from "../settings/parts.ts"
import {
  Catalog,
  connectServer,
  disconnectServer,
  getCatalog,
  getPolicy,
  listGrants,
  listServers,
  refreshServer,
  removeServer,
  saveServer,
} from "./client.ts"
import { Principals, reachOf, type Rules, RulesOf } from "./reach.ts"
import { ServerForm } from "./ServerForm.ts"

const DetailTab = S.Literals(["Tools", "Instructions", "Prompts"])
export const DetailMessage = UiSchema.TaggedEnum({
  Loaded: { catalog: Catalog, rules: S.NullOr(RulesOf) },
  Failed: { reason: S.String },
  PickedTab: { tab: DetailTab },
  Filtered: { query: S.String },
  ToggledEntry: { name: S.String },
})
const D = DetailMessage
export const Details = Command.make("gateway/Details", { args: { id: S.String } }, ({ id }) =>
  Effect.promise(async () => {
    const [detail, access, policy] = await Promise.all([getCatalog(id), listGrants(), getPolicy()])
    if (!detail.ok) return D.Failed({ reason: detail.reason })
    const rules: Rules | null =
      access.ok && policy.ok
        ? {
            policy: policy.value,
            custom: access.value.custom ?? [],
            grants: access.value.grants,
          }
        : null
    return D.Loaded({ catalog: detail.value, rules })
  }),
)
const signIn = (s: GatewayView) =>
  s.auth === "oauth"
    ? s.secretSet
      ? "An OAuth sign-in, kept by Throne"
      : "OAuth, not signed in"
    : s.auth !== "none" && !s.secretSet
      ? s.auth === "bearer"
        ? "A bearer token, not set"
        : "Its own headers, not set"
      : s.auth === "bearer"
        ? "A bearer token, kept by Throne"
        : s.auth === "headers"
          ? "Its own headers, kept by Throne"
          : "Nothing"
/** A description's first sentence, for the one line a tool gets in the list. */
const firstLine = (text: string) => text.trim().split(/\n|(?<=[.!?])\s/, 1)[0] ?? ""
/** What one app signs in with and who can use it, its tools, instructions and prompts each under a tab, and where it runs. */
export const ServerDetails = Html.component({
  name: "GatewayServerDetails",
  props: S.Struct({ server: GatewayView, principals: Principals }),
  model: S.Struct({
    catalog: S.NullOr(Catalog),
    rules: S.NullOr(RulesOf),
    error: S.String,
    tab: DetailTab,
    query: S.String,
    open: S.String,
  }),
  message: DetailMessage,
  restore: false,
}).make({
  init: ($) =>
    $.set({ catalog: null, rules: null, error: "", tab: "Tools", query: "", open: "" }).run(
      Details.make({ id: $.props.server.id }),
    ),
  update: {
    Loaded: ($, { catalog, rules }) => $.evolve({ catalog, rules }),
    Failed: ($, { reason }) => $.evolve({ error: reason }),
    PickedTab: ($, { tab }) => $.evolve({ tab, query: "", open: "" }),
    Filtered: ($, { query }) => $.evolve({ query }),
    ToggledEntry: ($, { name }) => $.evolve({ open: name === $.model.open ? "" : name }),
  },
  view: (h, m) => {
    const s = h.props.server,
      c = m.catalog
    const fact = (label: string, value: string, title?: string) => [
      h.dt.class("text-muted").children(label),
      h.dd.class("min-w-0 wrap-anywhere text-ink").attr("title", title).children(value),
    ]
    const head = (title: string, link?: { readonly to: string; readonly label: string }) =>
      h.div
        .class("flex items-center gap-2")
        .children(
          h.h4
            .class("mr-auto text-11 font-medium tracking-wide text-muted uppercase")
            .children(title),
          link &&
            h.a
              .class("text-12 text-accent no-underline hover:underline")
              .attr("href", link.to)
              .children(link.label),
        )
    const secrets = s.transport === "stdio" ? (s.secrets ?? []) : []
    const signsIn = h.section.class("flex min-w-0 flex-col gap-1").children(
      head("Signs in with"),
      secrets.length > 0
        ? h.ul.class("flex flex-col gap-1 text-13").children(
            secrets.map((name) =>
              h.li.key(name).children(
                h.a
                  .class("font-mono text-accent no-underline wrap-anywhere hover:underline")
                  .attr("href", href(connectionsRoute("secrets", name)))
                  .attr("aria-label", `${name}, a secret`)
                  .children(name),
              ),
            ),
          )
        : h.p.class("text-13 text-ink").children(signIn(s)),
    )
    const whoCan = h.section.class("flex min-w-0 flex-col gap-1").children(
      head(s.enabled ? "Who can use it" : "Who can use it once it is on", {
        to: href(connectionsRoute("access")),
        label: "Edit access",
      }),
      !c
        ? h.p.class("text-13 text-muted").children(m.error ? "Could not be read." : "…")
        : m.rules === null
          ? h.p.class("text-13 text-muted").children("Could not be read.")
          : h.dl
              .class("gw-facts text-13")
              .children(
                reachOf(m.rules, s.id, h.props.principals).flatMap(({ who, gets }) => [
                  h.dt.key(`${who} who`).class("text-ink wrap-anywhere").children(who),
                  h.dd.key(`${who} gets`).class("min-w-0 text-muted wrap-anywhere").children(gets),
                ]),
              ),
    )
    const connection = h.details
      .class("gw-connection text-13")
      .children(
        h.summary.class("cursor-pointer text-muted hover:text-strong").children("Connection"),
        h.dl
          .class("gw-facts pt-2 text-12")
          .children(
            fact("ID", s.id),
            s.transport === "stdio"
              ? fact("Command", [s.command ?? "", ...(s.args ?? [])].join(" "))
              : fact("URL", s.url),
            s.transport === "stdio" && fact("Machine", s.host ?? "This machine"),
            s.lastSync === null
              ? fact("Synced", "Never")
              : fact(
                  "Synced",
                  agoLong(Date.now(), s.lastSync),
                  new Date(s.lastSync).toLocaleString(),
                ),
          ),
      )
    if (!c)
      return h.div
        .class("flex flex-col gap-4")
        .children(
          signsIn,
          whoCan,
          m.error ? ErrorLine(h, m.error) : Loading(h, "Loading its tools…"),
          connection,
        )
    const tabs = DetailTab.literals.filter((tab) =>
      tab === "Tools" ? true : tab === "Prompts" ? c.prompts.length > 0 : c.instructions !== "",
    )
    const tab = tabs.includes(m.tab) ? m.tab : "Tools"
    const entries = (noun: string, items: typeof c.tools) => {
      const q = m.query.trim().toLowerCase()
      const shown = items.filter((x) => `${x.name} ${x.description}`.toLowerCase().includes(q))
      return [
        items.length > 8 &&
          h.input
            .class(fieldClass("max-w-field"))
            .attr("placeholder", `Filter ${items.length} ${noun}`)
            .attr("aria-label", `Filter ${noun}`)
            .value(m.query)
            .on("input", ({ value }) => D.Filtered({ query: value })),
        !shown.length
          ? Empty(h, items.length ? `No matching ${noun}.` : `This app lists no ${noun}.`)
          : h.ul.class("gw-scroll divide-y divide-line").children(
              shown.map((x) => {
                const open = m.open === x.name
                return h.li
                  .key(x.name)
                  .class("min-w-0")
                  .children(
                    h.button
                      .class(
                        "gw-entry flex w-full min-w-0 items-baseline gap-3 py-2 text-left text-12 cursor-pointer",
                      )
                      .attr("type", "button")
                      .attr("aria-expanded", open ? "true" : "false")
                      .on("click", D.ToggledEntry({ name: x.name }))
                      .children(
                        h.code.class("flex-none text-strong").children(x.name),
                        " ",
                        !open &&
                          h.span.class("truncate-1 text-muted").children(firstLine(x.description)),
                      ),
                    open &&
                      h.p
                        .class(
                          "max-w-prose pb-3 text-13 whitespace-pre-wrap wrap-anywhere text-ink",
                        )
                        .children(x.description || "No description."),
                  )
              }),
            ),
      ]
    }
    return h.div.class("flex min-w-0 flex-col gap-4").children(
      signsIn,
      whoCan,
      tabs.length === 1 && head(`Tools · ${c.tools.length}`),
      tabs.length > 1 &&
        h.div.children(
          Segmented(h, {
            label: `${s.id} catalog`,
            items: tabs.map((label) => ({
              label,
              on: tab === label,
              message: D.PickedTab({ tab: label }),
              count:
                label === "Tools" ? c.tools.length : label === "Prompts" ? c.prompts.length : 0,
            })),
          }),
        ),
      tab === "Instructions"
        ? h.div
            .class("gw-scroll flex max-w-prose flex-col gap-3 text-13 wrap-anywhere text-ink")
            .children(
              c.instructions
                .split(/\n+/)
                .filter((line) => line.trim())
                .map((line, i) => h.p.key(String(i)).children(line)),
            )
        : tab === "Prompts"
          ? entries("prompts", c.prompts)
          : entries("tools", c.tools),
      connection,
    )
  },
})
const Action = S.Literals(["Connect", "Disconnect", "Refresh", "Remove", "Enable", "Disable"])
const Operation = { action: Action, server: GatewayView }
export const ServerMessage = UiSchema.TaggedEnum({
  Loaded: { servers: S.Array(GatewayView) },
  LoadedCallback: { callback: S.String },
  FailedLoad: { reason: S.String },
  Ticked: {},
  /** Another app is in the address, or none. */
  Moved: {},
  Removed: {},
  Returned: {},
  ClickedSignInAll: {},
  ClickedSkip: {},
  ClickedStop: {},
  ClickedContinue: {},
  Filtered: { query: S.String },
  ToggledOff: {},
  OpenedMenu: { x: S.Number, y: S.Number },
  ClosedMenu: {},
  PickedMenu: { id: S.String },
  ClickedEdit: { server: S.NullOr(GatewayView) },
  CancelledForm: {},
  SavedForm: { server: GatewayView },
  ClickedRemove: { id: S.String },
  Requested: Operation,
  ClickedRefreshAll: {},
  StartFailed: { id: S.String, reason: S.String },
  AuthorizationStarted: { id: S.String },
  Completed: { error: S.String },
})
const M = ServerMessage
export const LoadServers = Command.make("gateway/LoadServers", {}, () =>
  Effect.promise(async () => {
    const r = await listServers()
    return r.ok ? M.Loaded(r.value) : M.FailedLoad({ reason: r.reason })
  }),
)
export const Callback = Command.make("gateway/Callback", {}, () =>
  Effect.promise(async () => {
    const r = await getPolicy()
    return M.LoadedCallback({ callback: r.ok ? r.value.callbackUrl : r.reason })
  }),
)
const authorizationUrl = (text: string) => {
  const url = URL.parse(text)
  return url?.protocol === "https:" || (url?.protocol === "http:" && url.hostname === "127.0.0.1")
    ? url
    : undefined
}
async function authorize(id: string) {
  if (inClaude()) {
    // No tab can be held open there: the address goes to the person's browser once it is known.
    const r = await connectServer(id)
    if (!r.ok) return { ...r, startFailed: true }
    const url = authorizationUrl(r.value.authorizationUrl)
    if (!url) return { ok: false as const, reason: "Invalid OAuth authorization URL." }
    window.open(url.href, "_blank", "noopener,noreferrer")
    return r
  }
  const tab = window.open("about:blank", "_blank")
  if (!tab) return { ok: false as const, reason: "Allow pop-ups to connect this server." }
  tab.opener = null
  const r = await connectServer(id)
  if (!r.ok) {
    tab.close()
    return { ...r, startFailed: true }
  }
  const url = authorizationUrl(r.value.authorizationUrl)
  if (!url) {
    tab.close()
    return { ok: false as const, reason: "Invalid OAuth authorization URL." }
  }
  tab.location.replace(url.href)
  return r
}
export const RunAction = Command.make(
  "gateway/RunAction",
  { args: Operation, mode: "queue" },
  ({ server, action }) =>
    Effect.promise(async () => {
      const { id } = server
      const r = await (action === "Connect"
        ? authorize(id)
        : action === "Disconnect"
          ? disconnectServer(id)
          : action === "Refresh"
            ? refreshServer(id)
            : action === "Remove"
              ? removeServer(id)
              : saveServer({
                  ...S.decodeUnknownSync(GatewayInput)(server),
                  enabled: action === "Enable",
                }))
      if (action === "Remove" && r.ok) return M.Removed()
      if (action === "Connect" && r.ok) return M.AuthorizationStarted({ id })
      if (!r.ok && "startFailed" in r) return M.StartFailed({ id, reason: r.reason })
      return M.Completed({ error: r.ok ? "" : `${id} · ${r.reason}` })
    }),
)
const RefreshAll = Command.make(
  "gateway/RefreshAll",
  { args: { ids: S.Array(S.String) } },
  ({ ids }) =>
    Effect.promise(async () => {
      const errors: string[] = []
      // Keep upstream handshakes bounded even for a large registry.
      const queue = [...ids]
      await Promise.all(
        Array.from({ length: 4 }, async () => {
          for (let id = queue.shift(); id; id = queue.shift()) {
            const result = await refreshServer(id)
            if (!result.ok) errors.push(`${id} · ${result.reason}`)
          }
        }),
      )
      return M.Completed({ error: errors.join(" · ") })
    }),
)
const needsSignIn = (s: GatewayView) => s.enabled && s.auth === "oauth" && s.status === "needs_auth"
const statusLabel = (s: GatewayView["status"]) => (s === "needs_auth" ? "needs sign-in" : s)
/** A row's name for a screen reader: what is shown, its state, and what a press does. */
const opens = (s: GatewayView) => `${s.name}, ${statusLabel(s.status)}: details for ${s.id}`
const authShort = { oauth: "OAuth", bearer: "Bearer", headers: "Headers", none: "None" } as const
const markOf: Record<GatewayView["status"], MarkKind> = {
  connected: "connected",
  needs_auth: "needs-you",
  error: "error",
  syncing: "working",
  disabled: "quiet",
}
export const ServersEvents = UiSchema.TaggedEnum({
  /** The app that was open is gone: back to the list. */
  Left: {},
})
const finished = { queue: [], total: 0, returned: false }
export const Servers = Html.component({
  name: "GatewayServers",
  props: S.Struct({ at: S.NullOr(S.String), principals: Principals }),
  message: M,
  events: ServersEvents,
  restore: false,
  model: S.Struct({
    servers: S.NullOr(S.Array(GatewayView)),
    callback: S.String,
    loadError: S.String,
    error: S.String,
    query: S.String,
    /** Whether the ones turned off are listed. */
    off: S.Boolean,
    menu: S.NullOr(S.Struct({ x: S.Number, y: S.Number })),
    menus: S.Number,
    confirming: S.String,
    busy: S.String,
    skipped: S.Array(S.String),
    queue: S.Array(S.String),
    total: S.Number,
    returned: S.Boolean,
    authorizing: S.Array(S.String),
    editing: S.Boolean,
    server: S.NullOr(GatewayView),
  }),
}).make({
  init: ($) =>
    $.set({
      servers: null,
      callback: "Loading…",
      error: "",
      loadError: "",
      query: "",
      off: false,
      menu: null,
      menus: 0,
      confirming: "",
      busy: "",
      ...finished,
      skipped: [],
      authorizing: [],
      editing: false,
      server: null,
    }).run(LoadServers.make(), Callback.make()),
  update: {
    Loaded: ($, { servers }) => {
      const { queue, returned, busy } = $.model
      const current = servers.find((s) => s.id === queue[0])
      if (
        queue.length &&
        returned &&
        !busy &&
        (!current || !current.enabled || current.status === "connected")
      ) {
        const rest = queue
          .slice(1)
          .filter((id) => servers.some((s) => s.id === id && needsSignIn(s)))
        const next = servers.find((s) => s.id === rest[0])
        const patch = {
          servers,
          loadError: "",
          error: "",
          authorizing: $.model.authorizing.filter((id) => id !== queue[0]),
        }
        return next
          ? $.evolve({ ...patch, queue: rest, returned: false, busy: next.id }).run(
              RunAction.make({ action: "Connect", server: next }),
            )
          : $.evolve({ ...patch, ...finished })
      }
      // OAuth invalidates the catalog. Sync the newly authorized server once,
      // so a successful callback does not leave it marked as unsynced.
      const pending = $.model.authorizing.filter((id) =>
        servers.some(
          (s) => s.id === id && s.enabled && s.auth === "oauth" && s.status !== "connected",
        ),
      )
      const server = servers.find(
        (s) =>
          pending.includes(s.id) && s.status !== "syncing" && s.secretSet && s.lastSync === null,
      )
      if (!server || $.model.busy) return $.evolve({ servers, loadError: "", authorizing: pending })
      return $.evolve({
        servers,
        loadError: "",
        authorizing: pending.filter((id) => id !== server.id),
        busy: server.id,
      }).run(RunAction.make({ action: "Refresh", server }))
    },
    AuthorizationStarted: ($, { id }) =>
      $.evolve({ busy: "", authorizing: (ids) => [...new Set([...ids, id])] }),
    LoadedCallback: ($, { callback }) => $.evolve({ callback }),
    FailedLoad: ($, { reason }) => $.evolve({ loadError: reason }),
    Returned: ($) => $.evolve({ returned: true }).run(LoadServers.make()),
    ClickedSignInAll: ($) => {
      const targets = $.model.servers?.filter(needsSignIn) ?? []
      const server = targets[0]
      if (!server || $.model.busy) return $.model
      return $.evolve({
        skipped: [],
        queue: targets.map((s) => s.id),
        total: targets.length,
        returned: false,
        busy: server.id,
        error: "",
        confirming: "",
      }).run(RunAction.make({ action: "Connect", server }))
    },
    ClickedStop: ($) => $.evolve({ ...finished, error: "" }),
    StartFailed: ($, { id, reason }) => {
      const error = `${id} · ${reason}`
      if ($.model.queue[0] !== id) return $.evolve({ busy: "", error }).run(LoadServers.make())
      const skipped = [...$.model.skipped, error]
      const queue = $.model.queue
        .slice(1)
        .filter((id) => $.model.servers?.some((s) => s.id === id && needsSignIn(s)))
      const server = $.model.servers?.find((s) => s.id === queue[0])
      return server
        ? $.evolve({ queue, skipped, returned: false, busy: server.id, error: "" }).run(
            RunAction.make({ action: "Connect", server }),
          )
        : $.evolve({ ...finished, busy: "", skipped, error: "" }).run(LoadServers.make())
    },
    ClickedSkip: ($) => {
      const queue = $.model.queue
        .slice(1)
        .filter((id) => $.model.servers?.some((s) => s.id === id && needsSignIn(s)))
      const server = $.model.servers?.find((s) => s.id === queue[0])
      return server
        ? $.evolve({ queue, returned: false, busy: server.id, error: "" }).run(
            RunAction.make({ action: "Connect", server }),
          )
        : $.evolve({ ...finished, error: "" })
    },
    ClickedContinue: ($) => {
      const server = $.model.servers?.find((s) => s.id === $.model.queue[0])
      return server
        ? $.evolve({ returned: false, busy: server.id, error: "" }).run(
            RunAction.make({ action: "Connect", server }),
          )
        : $.model
    },
    Ticked: ($) => $.run(LoadServers.make()),
    Moved: ($) => $.evolve({ editing: false, server: null, confirming: "", menu: null, error: "" }),
    Removed: ($) =>
      $.evolve({ busy: "", error: "" }).run(LoadServers.make()).emit(ServersEvents.Left()),
    Filtered: ($, { query }) => $.evolve({ query }),
    ToggledOff: ($) => $.evolve({ off: (off) => !off }),
    OpenedMenu: ($, { x, y }) => $.evolve({ menu: { x, y }, menus: (n) => n + 1 }),
    ClosedMenu: ($) => $.evolve({ menu: null }),
    PickedMenu: ($, { id }) => {
      const server = $.model.servers?.find((s) => s.id === $.props.at)
      if (!server || $.model.busy) return $.evolve({ menu: null })
      if (id === "Edit")
        return $.evolve({ menu: null, editing: true, server, confirming: "", error: "" })
      if (id === "Remove") return $.evolve({ menu: null, confirming: server.id })
      if (!S.is(Action)(id)) return $.evolve({ menu: null })
      return $.evolve({ menu: null, busy: server.id, error: "", confirming: "" }).run(
        RunAction.make({ action: id, server }),
      )
    },
    ClickedEdit: ($, { server }) => $.evolve({ editing: true, server, confirming: "", error: "" }),
    CancelledForm: ($) => $.evolve({ editing: false, server: null }),
    SavedForm: ($, { server }) => {
      const saved = $.evolve({ editing: false, server: null, query: "" })
      // Saving an OAuth server that holds no sign-in goes straight on to it.
      if (server.auth !== "oauth" || !server.enabled || server.secretSet || $.model.busy)
        return saved.run(LoadServers.make())
      return saved
        .evolve({ busy: server.id, error: "" })
        .run(LoadServers.make(), RunAction.make({ action: "Connect", server }))
    },
    ClickedRemove: ($, { id }) => $.evolve({ confirming: id }),
    Requested: ($, { action, server }) =>
      $.model.busy
        ? $.model
        : $.evolve({ busy: server.id, error: "", confirming: "" }).run(
            RunAction.make({ action, server }),
          ),
    ClickedRefreshAll: ($) =>
      $.evolve({ busy: "*", error: "" }).run(
        RefreshAll.make({ ids: $.model.servers?.filter((s) => s.enabled).map((s) => s.id) ?? [] }),
      ),
    Completed: ($, { error }) => $.evolve({ busy: "", error }).run(LoadServers.make()),
  },
  subscriptions: ({ model: m, props }) => [
    // A form or a question is about the page it was opened on.
    Subscription.make("at", props.at ?? "", () => Stream.succeed(M.Moved())),
    HtmlSubscription.onWindow("focus", () => M.Returned()),
    Subscription.make(
      "poll",
      // Short while a sign-in is out in another tab: nothing else says it finished.
      m.queue.length || m.authorizing.length || m.servers?.some((s) => s.status === "syncing")
        ? "3 seconds"
        : "20 seconds",
      (every) =>
        Stream.tick(every).pipe(
          Stream.drop(1),
          Stream.map(() => M.Ticked()),
        ),
    ),
  ],
  view: (h, m) => {
    const servers = m.servers
    if (!servers)
      return Panel(
        h,
        { title: "Apps" },
        m.loadError ? ErrorLine(h, m.loadError) : Loading(h, "Loading apps…"),
        // These work without the gateway.
        BuiltIns(h, { key: "built in", props: { query: "" } }),
      )
    if (m.editing)
      return Panel(
        h,
        { title: m.server ? `Edit ${m.server.id}` : "Add app" },
        ServerForm(h, {
          props: { server: m.server, ids: servers.map((s) => s.id), callback: m.callback },
          onEmit: {
            Saved: ({ server }) => M.SavedForm({ server }),
            Cancelled: () => M.CancelledForm(),
          },
        }),
      )
    const active = m.queue[0]
    const locked = !!m.busy || !!active
    const now = Date.now()
    const count = (status: GatewayView["status"]) =>
      servers.filter((s) => s.status === status).length
    const query = m.query.trim().toLowerCase()
    const found = servers.filter((s) =>
      `${s.id} ${s.name} ${s.description} ${s.url} ${s.command ?? ""} ${statusLabel(s.status)}`
        .toLowerCase()
        .includes(query),
    )
    const groups = [
      { title: "Needs you", servers: found.filter(needsPerson) },
      {
        title: "Connected",
        servers: found.filter((s) => s.status === "connected" || s.status === "syncing"),
      },
    ].filter((g) => g.servers.length)
    const off = found.filter((s) => s.status === "disabled")
    const selected = servers.find((s) => s.id === h.props.at)
    // A search looks among those turned off too, and one that is open shows in the list.
    const offOpen = m.off || query !== "" || selected?.status === "disabled"
    const note = (s: GatewayView) =>
      (s.status === "error" || (s.message !== s.status && s.message !== "Credentials required")) &&
      s.message
    /** What a server most needs, as its one button: sign in, try again, turn on, or sync. */
    const stateButton = (server: GatewayView, detail: boolean) => {
      const { id, status } = server
      const act = (action: typeof Action.Type, label: string, name: string, primary = false) =>
        Button(h, { kind: primary ? "primary" : "secondary", label, ariaLabel: name })
          .disabled(locked)
          .on("click", M.Requested({ server, action }))
      return needsSignIn(server)
        ? act("Connect", "Sign in", `Sign in to ${id}`, true)
        : status === "error" && server.enabled
          ? act("Refresh", "Retry", `Retry ${id}`)
          : !detail
            ? false
            : status === "disabled"
              ? act("Enable", "Enable", `Enable ${id}`)
              : status === "connected" && act("Refresh", "Refresh", `Refresh ${id}`)
    }
    const group = (title: string, rows: View.Children<typeof M.Type, never>) => [
      h.li
        .key(`group ${title}`)
        .class(
          "gw-group col-span-full pt-3 pb-1 text-11 font-medium tracking-wide text-muted uppercase",
        )
        .children(title),
      ...rows,
    ]
    const row = (server: GatewayView) => {
      const { id, lastSync } = server
      const wide = "gw-wide truncate-1 text-12 text-muted"
      return h.li
        .key(id)
        .class("gw-row")
        .children(
          h.span.class("flex min-w-0 items-center gap-2").children(
            Mark(h, markOf[server.status], false),
            h.a
              .class("gw-open truncate-1 text-13 font-medium text-strong no-underline")
              .attr("href", href(connectionsRoute("apps", id)))
              .attr("aria-label", opens(server))
              .children(server.name),
            m.busy === id && Spinner(h),
          ),
          h.code.class(wide).children(id),
          h.span
            .class(wide)
            .children(
              server.transport === "stdio"
                ? `stdio${server.host ? ` on ${server.host}` : ""}`
                : (URL.parse(server.url)?.host ?? ""),
            ),
          h.span.class(wide).children(authShort[server.auth]),
          h.span
            .class(wide, "text-right tabular-nums")
            .children(server.toolCount ? `${server.toolCount} tools` : "—"),
          h.span
            .class(wide)
            .attr("title", lastSync === null ? undefined : new Date(lastSync).toLocaleString())
            .children(lastSync === null ? "never" : ago(now, lastSync)),
          h.span
            .class("gw-end flex justify-end text-12 text-muted")
            .children(
              stateButton(server, false) ||
                (server.status !== "connected" && statusLabel(server.status)),
            ),
          note(server) &&
            h.p
              .class("gw-end col-span-full pb-2 text-12 wrap-anywhere text-bad")
              .children(note(server)),
        )
    }
    const sideRow = (server: GatewayView) =>
      h.li.key(server.id).children(
        h.a
          .class(
            "gw-side-row flex w-full min-w-0 items-center gap-2 rounded-control px-2 py-1 text-13 no-underline",
            server.id === h.props.at ? "bg-here text-strong" : "text-ink hover:text-strong",
          )
          .attr("href", href(connectionsRoute("apps", server.id)))
          .attr("aria-current", server.id === h.props.at ? "true" : undefined)
          .attr("aria-label", opens(server))
          .children(
            Mark(h, markOf[server.status], false),
            h.span.class("truncate-1").children(server.name),
          ),
      )
    const menuItems = (server: GatewayView): ReadonlyArray<MenuItem> => {
      const item = (id: string, label = id) => ({ id, label, danger: false })
      const shownAs = stateButton(server, true)
      return [
        item("Edit"),
        ...(server.enabled && server.status !== "connected" && server.status !== "error"
          ? [item("Refresh")]
          : []),
        ...(server.auth === "oauth" && server.enabled && !needsSignIn(server)
          ? [item("Connect", "Sign in again")]
          : []),
        ...(server.auth !== "none" && server.secretSet ? [item("Disconnect")] : []),
        ...(server.enabled ? [item("Disable")] : shownAs ? [] : [item("Enable")]),
        { id: "Remove", label: "Remove…", danger: true, apart: true },
      ]
    }
    const detail = (server: GatewayView) => {
      const { id, lastSync } = server
      return h.div
        .class("gw-detail flex min-w-0 flex-1 flex-col gap-3")
        .attr("role", "region")
        .attr("aria-label", `${server.name} details`)
        .children(
          h.div.children(
            ButtonLink(h, href(connectionsRoute()), {
              kind: "quiet",
              icon: "left",
              label: "All apps",
            }),
          ),
          h.div.class("flex flex-wrap items-center gap-x-3 gap-y-2").children(
            h.h3.class("text-16 font-medium text-strong").children(server.name),
            h.code.class("text-12 text-muted").children(id),
            h.span
              .class("inline-flex items-center gap-2 text-12 whitespace-nowrap text-muted")
              .children(Mark(h, markOf[server.status], false), statusLabel(server.status)),
            m.busy === id && Loading(h, "Working…"),
            h.div.class("ml-auto flex items-center gap-2").children(
              stateButton(server, true),
              Button(h, { kind: "icon", icon: "menu", ariaLabel: `Actions for ${id}` })
                .attr("aria-haspopup", "menu")
                .attr("title", "Actions")
                .disabled(locked)
                .on("click", ({ x, y }) => M.OpenedMenu({ x, y })),
            ),
          ),
          server.description && h.p.class("text-13 text-muted").children(server.description),
          note(server) && ErrorLine(h, note(server) || ""),
          ServerDetails(h, {
            key: `${id}-${lastSync}`,
            props: { server, principals: h.props.principals },
          }),
          // A dialog, so the question is where the eye is, not a line far from the menu.
          Modal(h, {
            key: "gateway-remove",
            open: m.confirming === id,
            onClose: M.ClickedRemove({ id: "" }),
            popupClass: "gw-remove-dialog p-6",
            content: (parts) =>
              h.div
                .class("flex flex-col gap-4")
                .children(
                  parts
                    .title(h.h2.class("text-16 font-medium text-strong wrap-anywhere"))
                    .children(`Remove ${id}, its credentials and grants?`),
                  h.div
                    .class("flex justify-end gap-2")
                    .children(
                      Button(h, { kind: "quiet", label: "Keep" }).on(
                        "click",
                        M.ClickedRemove({ id: "" }),
                      ),
                      Button(h, { kind: "primary", label: "Remove" }).on(
                        "click",
                        M.Requested({ server, action: "Remove" }),
                      ),
                    ),
                ),
          }),
          m.menu &&
            RowMenu(h, {
              key: `gateway-menu-${m.menus}`,
              x: m.menu.x,
              y: m.menu.y,
              label: `Actions for ${id}`,
              items: menuItems(server),
              onChose: (item) => M.PickedMenu({ id: item }),
              onDismissed: M.ClosedMenu(),
            }),
        )
    }
    const counts = [
      [count("connected"), "connected"],
      [count("needs_auth"), count("needs_auth") === 1 ? "needs sign-in" : "need sign-in"],
      [count("syncing"), "syncing"],
      [count("error"), count("error") === 1 ? "error" : "errors"],
      [count("disabled"), "off"],
    ] as const
    const offHead = h.button
      .class(
        "gw-off inline-flex cursor-pointer items-center gap-1 text-11 font-medium tracking-wide text-muted uppercase hover:text-strong",
      )
      .attr("type", "button")
      .attr("aria-expanded", offOpen ? "true" : "false")
      .on("click", M.ToggledOff())
      .children(Icon(h, offOpen ? "chevron" : "onward", { small: true }), `Off · ${off.length}`)
    return Panel(
      h,
      {
        title: "Apps",
        description: counts
          .filter(([n]) => n)
          .map(([n, word]) => `${n} ${word}`)
          .join(" · "),
        actions: [
          Button(h, { label: "Refresh all", pending: m.busy === "*" })
            .disabled(locked || !servers.some((s) => s.enabled))
            .on("click", M.ClickedRefreshAll()),
          Button(h, { kind: "primary", label: "Add app" })
            .disabled(locked)
            .on("click", M.ClickedEdit({ server: null })),
        ],
      },
      active
        ? h.div.class("flex flex-wrap items-center gap-2 text-13").children(
            h.span
              .attr("role", "status")
              .class("mr-auto wrap-anywhere")
              .children(`Sign in to ${active} · ${m.total - m.queue.length + 1} of ${m.total}`),
            !!m.error &&
              Button(h, { kind: "primary", label: "Continue" })
                .disabled(!!m.busy)
                .on("click", M.ClickedContinue()),
            Button(h, { label: "Skip" }).disabled(!!m.busy).on("click", M.ClickedSkip()),
            Button(h, { kind: "quiet", label: "Stop" })
              .disabled(!!m.busy)
              .on("click", M.ClickedStop()),
          )
        : servers.filter(needsSignIn).length > 1 &&
            h.div.children(
              Button(h, { label: "Sign in to all" })
                .disabled(locked)
                .on("click", M.ClickedSignInAll()),
            ),
      !active &&
        !!m.skipped.length &&
        h.div.children(
          h.strong.children("Could not start sign-in"),
          m.skipped.map((error) => ErrorLine(h, error)),
        ),
      m.loadError && ErrorLine(h, m.loadError),
      m.error && ErrorLine(h, m.error),
      !!servers.length &&
        h.div
          .class("gw-top flex-wrap items-center gap-3")
          .attr("data-detail", selected ? "" : undefined)
          .children(
            h.input
              .class(fieldClass("max-w-field min-w-0 flex-1"))
              .attr("placeholder", "Find an app")
              .attr("aria-label", "Find an app")
              .value(m.query)
              .on("input", ({ value }) => M.Filtered({ query: value })),
          ),
      selected
        ? h.div.class("gw-split flex min-w-0 gap-4").children(
            h.ul
              .class("gw-side flex-none flex-col gap-1 border-r border-line pr-3")
              .attr("aria-label", "Apps")
              .children(
                [...groups.flatMap((g) => g.servers), ...(offOpen ? off : [])].map(sideRow),
                !found.length && h.li.class("text-12 text-muted").children("No matching apps."),
              ),
            detail(selected),
          )
        : h.div.class("min-w-0").children(
            !servers.length
              ? Empty(h, "Add an app to start sharing its tools with your agents and bots.")
              : !found.length && Empty(h, "No matching apps."),
            h.ul
              .key("live")
              .class("gw-rows")
              .children(
                groups.flatMap((g) =>
                  group(`${g.title} · ${g.servers.length}`, g.servers.map(row)),
                ),
              ),
            BuiltIns(h, { key: "built in", props: { query: m.query } }),
            off.length > 0 && h.div.key("off head").class("pt-4 pb-1").children(offHead),
            off.length > 0 && offOpen && h.ul.key("off").class("gw-rows").children(off.map(row)),
          ),
      !selected &&
        h.div
          .class("flex flex-wrap gap-4 border-t border-line pt-3 text-13")
          .children(
            h.a
              .class("text-accent no-underline hover:underline")
              .attr("href", href(gatewayRoute))
              .children("Connect a client, and gateway settings"),
          ),
    )
  },
})
