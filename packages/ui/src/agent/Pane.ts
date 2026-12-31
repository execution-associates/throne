import { hasTerminals, offers } from "../machines/machines.ts"
import { Html } from "effect/ui/html"
import { ariaKeys, withKeyInBrackets } from "../domain/shortcuts.ts"
import type { View as Drawn } from "effect/ui"
import { browserLabel, type Terminal } from "@throne/protocol"
import {
  addressOf,
  botPage,
  hostOf,
  horizontalOf,
  isView,
  pageIdOf,
  pageOf,
  pageTab,
  paneShare,
  shownTab,
  sideOpen,
  tabsOf,
  terminalTab,
  type View,
} from "../domain/pane.ts"
import { askOrder, openAsksOf } from "../domain/agentAsks.ts"
import type { Ask } from "../domain/chat.ts"
import { agentById, childrenOf, machineOf, starterOf, titleOf } from "../domain/fleet.ts"
import type { ChatEvent } from "../domain/transcript.ts"
import { leadsTo } from "../domain/turns.ts"
import { ShowBrowser } from "./Browser.ts"
import { FilesFace } from "../files/FilesFace.ts"
import { touchKeyboard } from "../domain/sendKey.ts"
import { Icon, type IconName } from "../icons.ts"
import { AppMessage } from "../messages.ts"
import { agentsRoute, botsRoute, href } from "../routes.ts"
import { type AppModel, shownWorld } from "../model.ts"
import { AskCard } from "../now/Cards.ts"
import { Badge } from "../ui/Badge.ts"
import { cx } from "../ui/cx.ts"
import { ShareDialog, ShareHost } from "../share/ShareDialog.ts"
import { PageView, type PageSaid } from "./PageView.ts"
import { Screen } from "./Screen.ts"
import { Segmented } from "../ui/Segmented.ts"

// An agent's or a bot's page is one pane. herdr-core has no layout: a terminal
// started from inside another is its child, and the page draws the agent's
// children as tabs of one side area beside it or below it, with its Files (its
// folder's tree, or what changed in it), the pages it opened and, while it has
// any open, its Asks among them. Beside from a laptop's width up, below under it,
// until the person turns it; one view at a time on a phone. The divider drags
// and takes the arrow keys, and the tabs drag along their bar to reorder. The
// header's pane button puts the side area away and shows it again. What the
// person arranges is kept by throne, per page.

const boxes = new Map<string, ReturnType<typeof makeBox>>()
const makeBox = (page: string) => Html.ref(`Pane.box.${page}`, "div")

/** The box a divider divides, measured when a drag starts. */
export const splitBox = (page: string) => {
  const held = boxes.get(page)
  if (held) return held
  const made = makeBox(page)
  boxes.set(page, made)
  return made
}

export interface PaneOptions<R = never> {
  /** The page's key: an agent's id, or `bot:<name>`. */
  readonly page: string
  /** The terminal its children hang from; none while a bot is stopped. */
  readonly host: Terminal | undefined
  /** What the agent's side is called on a phone's switch. */
  readonly mainLabel: string
  /** Which it shows of its Chat and its Terminal, where it has both: a phone's switch then has the two. */
  readonly view?: "chat" | "terminal"
  /** The agent's side: its chat or its terminal. */
  readonly main: Drawn.Input<AppMessage, R>
  /** Where its Files are rooted, on which machine; null while throne does not know the folder. */
  readonly files: { readonly host: string | null; readonly root: string } | null
  /** What changed in its folder, a view of its Files, where the folder is a repository. */
  readonly changes?: () => Drawn.Input<AppMessage, never>
  /** How many files changed, for its Files' Changes switch. */
  readonly changed?: number
}

/** Whether a page's Files can show what changed: an agent's, where its folder is a repository. */
export const paneHasChanges = (
  model: AppModel,
  page: string,
  host: Terminal | undefined,
): boolean =>
  !page.startsWith("bot:") &&
  !(host !== undefined && model.world.changes[host.address]?.repository === false)

/**
 * The asks a page's agent or bot has open, a plan first, then oldest first, as the screen shows
 * them (one answered here is gone at once): what its Asks tab holds and what
 * the Inbox's door counts as this one's.
 */
export const paneAsks = (model: AppModel, page: string): ReadonlyArray<Ask> => {
  const shown = shownWorld(model)
  if (page.startsWith("bot:")) {
    // Its chat's asks, and those its session asked from its terminal (ask_user, a hook's dialog).
    const name = page.slice(4)
    const terminal = hostOf(model.world, page)
    return [
      ...shown.asks.filter(
        (ask) => ask.state === "open" && ask.agent === undefined && ask.bot === name,
      ),
      ...(terminal ? openAsksOf(shown.asks, terminal) : []),
    ].toSorted(askOrder)
  }
  const terminal = agentById(model.world, page)
  return terminal ? openAsksOf(shown.asks, terminal) : []
}

/** The page whose Asks tab holds an ask: its asker's own, an agent's or a bot's. */
export const askPage = (model: AppModel, ask: Ask): string | undefined => {
  if (ask.agent === undefined) return botPage(ask.bot)
  const terminal = model.world.terminals.find(
    (one) => one.live && one.address === ask.agent?.address,
  )
  if (terminal === undefined) return undefined
  const page = pageOf(terminal)
  return paneAsks(model, page).some((one) => one.id === ask.id) ? page : undefined
}

/** Whether a page's side area is on screen: shown (a phone: picked). */
export const paneShown = (model: AppModel, page: string): boolean => {
  const pane = model.panes[page]
  return model.narrow ? pane?.phone === "side" : sideOpen(pane, paneTabs(model, page))
}

/** Whether a page's side area is on screen with its Asks tab shown: its chat then leaves them out. */
export const paneShowsAsks = (model: AppModel, page: string): boolean =>
  paneShown(model, page) && shownTab(paneTabs(model, page), model.panes[page]) === "asks"

/**
 * The terminal whose asks the page on screen shows in its Asks tab, for its
 * session to know (asksViewed.ts): an agent's, or the one a bot runs in.
 */
export const asksOnScreen = (model: AppModel, page: string | undefined): string | undefined =>
  page !== undefined && model.visible && paneShowsAsks(model, page)
    ? (page.startsWith("bot:") ? hostOf(model.world, page) : agentById(model.world, page))?.address
    : undefined

/** A page's views: its Files (unless closed), the browser once its agent has opened a page, and its Asks while it has any open. */
const viewsOf = (model: AppModel, page: string): ReadonlyArray<View> => [
  ...(model.panes[page]?.filesClosed ? [] : ["files" as const]),
  ...(hostOf(model.world, page)?.labels[browserLabel] === undefined ? [] : ["browser" as const]),
  ...(paneAsks(model, page).length > 0 ? ["asks" as const] : []),
]

/** A page's side-area tabs as drawn. */
export const paneTabs = (model: AppModel, page: string): ReadonlyArray<string> => {
  const host = hostOf(model.world, page)
  const kids = host === undefined ? [] : childrenOf(model.world, host.address)
  const pane = model.panes[page]
  return tabsOf(
    kids.map((kid) => kid.address),
    pane?.tabs,
    viewsOf(model, page),
    Object.keys(pane?.pages ?? {}),
  )
}

/**
 * The tab that the agent's last turn leads to, and what its button says; undefined where there is
 * none, or where it is on screen already.
 */
export const leadOf = (
  model: AppModel,
  page: string,
  events: ReadonlyArray<ChatEvent>,
): { readonly tab: string; readonly label: string } | undefined => {
  const lead = leadsTo(events)
  if (!lead) return undefined
  const tabs = paneTabs(model, page)
  const found = (): { tab: string; label: string } | undefined => {
    if (lead.to === "browser") return { tab: "browser", label: "Open the browser" }
    if (lead.to === "page") {
      const [id, one] =
        Object.entries(model.panes[page]?.pages ?? {})
          .filter(([, one]) => one.title === lead.title)
          .toSorted(([, a], [, b]) => (b.openedAt ?? 0) - (a.openedAt ?? 0))[0] ?? []
      return id === undefined ? undefined : { tab: pageTab(id), label: `Open ${one!.title}` }
    }
    const host = hostOf(model.world, page)
    const kids =
      host === undefined ? [] : childrenOf(model.world, host.address).filter((one) => one.live)
    const kid = kids.find((one) => one.address === lead.address) ?? kids.at(-1)
    return kid && { tab: terminalTab(kid.address), label: "Open the shell" }
  }
  const it = found()
  if (!it || !tabs.includes(it.tab)) return undefined
  return paneShown(model, page) && shownTab(tabs, model.panes[page]) === it.tab ? undefined : it
}

/** A view tab's name. */
const viewLabel = (tab: string) =>
  tab === "asks" ? "Asks" : tab === "browser" ? "Browser" : "Files"

/** Whether a tab has a ×: every one but the Asks and the browser. */
const closable = (tab: string) => !isView(tab) || tab === "files"

/** What + does: a new terminal, or with the Files closed, a menu of what it can open. */
const addOf = (model: AppModel, page: string, canTerminal: boolean) => {
  const reopens = model.panes[page]?.filesClosed === true
  if (!reopens && !canTerminal) return null
  return {
    label: reopens ? "New tab" : "New terminal",
    press: ({ x, y }: { readonly x: number; readonly y: number }) =>
      reopens
        ? AppMessage.OpenedMenu({ target: `pane-add:${page}`, x, y })
        : AppMessage.ClickedNewTerminal({ page }),
  }
}

/** A tab bar's buttons, as every icon button is: a glyph, and a fill under the pointer. */
const barButtonClass =
  "grid size-control flex-none cursor-pointer place-items-center rounded-control text-muted hover:bg-hover hover:text-strong"

/** A tab: rounded as the theme's controls are, the one showing tinted like a segmented control's. */
const tabClass = (on: boolean) =>
  cx(
    "pane-tab group flex h-8 max-w-trunc flex-none items-center gap-1 rounded-control pl-3 pr-2 text-13",
    on ? "pane-tab-on text-strong" : "text-muted hover:bg-hover hover:text-strong",
  )

/** A phone's switch item: a pill with the bar's space around it, the shown one lifted like a segment. */
const switchClass = (on: boolean) =>
  cx(
    "pane-switch-item flex h-8 flex-none items-stretch rounded-control text-13",
    on ? "pane-switch-on text-strong" : "text-muted hover:bg-hover hover:text-strong",
  )

/**
 * One item of a phone's switch: the agent's side or a tab. The tab shown
 * carries its ×, where it has one (its Asks and browser never close), as the
 * side area's tab bar gives each tab.
 */
const SwitchItem = (
  h: Html.H<AppMessage>,
  o: {
    readonly key: string
    readonly label: string
    readonly on: boolean
    readonly pick: AppMessage
    /** A count beside its label (its Asks'). */
    readonly count?: number
    /** What its × sends and says; absent, it has none. */
    readonly close?: { readonly message: AppMessage; readonly title: string }
  },
) => {
  const closes = o.on && o.close !== undefined
  return h.div
    .key(o.key)
    .class(switchClass(o.on))
    .children(
      h.button
        .class("flex max-w-trunc cursor-pointer items-center gap-1 pl-3", closes ? "pr-1" : "pr-3")
        .attr("type", "button")
        .attr("aria-pressed", o.on ? "true" : "false")
        .on("click", o.pick)
        .children(
          h.span.class("truncate-1").children(o.label),
          o.count !== undefined && Badge(h, String(o.count), "accent", "pane-asks-count"),
        ),
      closes &&
        h.button
          .class(
            "pane-switch-close grid flex-none cursor-pointer place-items-center px-2 text-muted hover:text-strong",
          )
          .attr("type", "button")
          .attr("aria-label", `Close ${o.label}`)
          .attr("title", o.close!.title)
          .on("click", o.close!.message)
          .children(Icon(h, "close", { small: true })),
    )
}

/**
 * The page's pane: the agent, and its side area when anything is open there.
 * The agent's side is always drawn in the same place, so opening the first tab
 * or closing the last never draws it again (a chat's scroll, a terminal's screen).
 */
export const PaneWork = <R = never>(h: Html.H<AppMessage>, model: AppModel, o: PaneOptions<R>) => {
  const { page } = o
  const pane = model.panes[page]
  const kids = o.host === undefined ? [] : childrenOf(model.world, o.host.address)
  const pages = pane?.pages ?? {}
  const asks = paneAsks(model, page)
  const tabs = tabsOf(
    kids.map((kid) => kid.address),
    pane?.tabs,
    viewsOf(model, page),
    Object.keys(pages),
  )
  const filesView = o.changes !== undefined ? (pane?.filesView ?? "tree") : "tree"
  const selected = shownTab(tabs, pane)
  const selectedPage = selected && pageIdOf(selected)
  const opened = selectedPage ? pages[selectedPage] : undefined
  const share = () =>
    selectedPage && opened && offers("GET shares")
      ? ShareDialog(h, {
          key: JSON.stringify([page, selectedPage]),
          onEmit: { Closed: () => undefined },
          props: {
            mode: "trigger",
            phone: model.narrow,
            page,
            id: selectedPage,
            title: opened.title,
            address: opened.url !== undefined,
          },
        })
      : false
  const phone = model.narrow
  const add = addOf(model, page, o.host !== undefined && hasTerminals())
  const horizontal = !phone && horizontalOf(pane, model.atLeast1024)
  // On a phone one side shows: the agent until a tab is picked. Put away, the agent alone.
  const sideShown = phone ? pane?.phone === "side" : sideOpen(pane, tabs)
  const expanded = sideShown && !phone ? (pane?.expanded ?? null) : null
  const mainShown = !sideShown || (phone ? pane?.phone !== "side" : expanded !== "side")
  const both = sideShown && mainShown
  const size = Math.round((pane?.size ?? paneShare.initial) * 1000) / 10
  const dragging = model.drag?.id === page
  const kidOf = (tab: string) => kids.find((kid) => kid.address === addressOf(tab))
  // A phone's terminal, the agent's own or a tab's, has no header or footer around it, and can have the page to itself (app.css hides the rest).
  const terminalShown =
    phone &&
    touchKeyboard() &&
    (sideShown
      ? selected !== null && selected !== undefined && kidOf(selected) !== undefined
      : (o.view ?? (o.mainLabel === "Terminal" ? "terminal" : "chat")) === "terminal")
  const full = terminalShown && model.terminalFull
  const labelOf = (tab: string) => {
    const kid = kidOf(tab)
    const id = pageIdOf(tab)
    return kid ? titleOf(kid) : id !== null ? (pages[id]?.title ?? "Page") : viewLabel(tab)
  }
  return h.div
    .key(`pane-${page}`)
    .class(
      "work relative flex min-h-0 min-w-0 flex-1 flex-col",
      terminalShown && "terminal-shown",
      full && "terminal-full",
    )
    .children(
      ShareHost(h, { key: page, props: { page } }),
      full &&
        h.button
          .key("restore")
          .class(
            "terminal-restore absolute top-0 right-0 z-10 flex min-h-touch cursor-pointer items-start gap-1 p-2 text-muted",
          )
          .attr("type", "button")
          .attr(
            "aria-label",
            asks.length > 0
              ? `Restore the page: ${asks.length} waiting for you`
              : "Restore the page",
          )
          .on("click", AppMessage.ToggledTerminalFull())
          .children(
            asks.length > 0 && Badge(h, String(asks.length), "accent", "terminal-restore-count"),
            h.span
              .class("grid size-7 place-items-center rounded-control bg-surface-deep opacity-70")
              .children(Icon(h, "restore")),
          ),
      phone &&
        !full &&
        h.nav
          .class(
            "pane-switch flex min-h-switch flex-none items-center gap-1 border-b border-line bg-surface-deep px-2",
          )
          .attr("aria-label", "Agent and its tabs")
          .children(
            // The header is away while a terminal shows, so its way back is here.
            terminalShown &&
              h.a
                .key("back")
                .class(
                  "pane-switch-back grid size-control flex-none place-items-center rounded-control text-muted hover:bg-hover hover:text-strong",
                )
                .attr("href", href(page.startsWith("bot:") ? botsRoute : agentsRoute))
                .attr("aria-label", page.startsWith("bot:") ? "Bots" : "Agents")
                .children(Icon(h, "left")),
            // The tabs scroll on their own; + stays put at the right.
            h.div
              .class(
                "pane-switch-tabs -m-1 flex min-w-0 flex-1 gap-1 overflow-x-auto p-1 scrollbar-none",
              )
              .children(
                ...(o.view === undefined
                  ? [
                      SwitchItem(h, {
                        key: "main",
                        label: o.mainLabel,
                        on: !sideShown,
                        pick: AppMessage.PickedPaneTab({ page, tab: null }),
                      }),
                    ]
                  : (["chat", "terminal"] as const).map((view) =>
                      SwitchItem(h, {
                        key: view,
                        label: view === "chat" ? "Chat" : "Terminal",
                        on: !sideShown && o.view === view,
                        pick: AppMessage.PickedPaneView({ page, view }),
                      }),
                    )),
                ...tabs.map((tab) => {
                  const label = labelOf(tab)
                  return SwitchItem(h, {
                    key: tab,
                    label,
                    on: sideShown && tab === selected,
                    pick: AppMessage.PickedPaneTab({ page, tab }),
                    ...(tab === "asks" ? { count: asks.length } : {}),
                    ...(closable(tab)
                      ? {
                          close: {
                            message: AppMessage.ClosedPaneTab({ page, tab }),
                            title: kidOf(tab)
                              ? `Close ${label}: ends its terminal`
                              : `Close ${label}`,
                          },
                        }
                      : {}),
                  })
                }),
              ),
            sideShown && share(),
            terminalShown &&
              h.button
                .key("maximize")
                .class(
                  "terminal-maximize grid size-control flex-none cursor-pointer place-items-center rounded-control text-muted hover:bg-hover hover:text-strong",
                )
                .attr("type", "button")
                .attr("aria-label", "Maximize the terminal")
                .on("click", AppMessage.ToggledTerminalFull())
                .children(Icon(h, "expand")),
            // Another shell under the agent, or the Files back, as the side area's + does.
            add !== null &&
              h.button
                .key("add")
                .class(
                  "pane-switch-add grid size-control flex-none cursor-pointer place-items-center rounded-control text-muted hover:bg-hover hover:text-strong",
                )
                .attr("type", "button")
                .attr("aria-label", add.label)
                .attr("title", add.label)
                .on("click", add.press)
                .children(Icon(h, "plus")),
          ),
      h.div
        .ref(splitBox(page))
        .class(
          "split flex min-h-0 min-w-0 flex-1",
          horizontal ? "split-row flex-row" : "split-column flex-col",
          dragging && "split-dragging select-none",
          expanded !== null && "split-expanded",
        )
        .children(
          h.div
            .key("main")
            .class(
              "split-main relative flex min-h-0 min-w-0 flex-1 flex-col",
              both && "grow-0",
              !mainShown && "hidden",
            )
            .style({ flexBasis: both ? `${size}%` : "auto" })
            .on("focusin", () =>
              o.host ? AppMessage.FocusedPane({ address: o.host.address }) : undefined,
            )
            .children(o.main),
          both && Divider(h, page, horizontal, size, dragging),
          h.section
            .key("side")
            .class(
              "pane-side flex min-h-0 min-w-0 flex-col bg-stage",
              "flex-1 basis-0",
              both && (horizontal ? "min-w-side" : "min-h-side"),
              !sideShown && "hidden",
            )
            .attr("aria-label", "Tabs")
            .children(
              !phone &&
                sideShown &&
                TabBar(h, {
                  share,
                  page,
                  tabs,
                  selected,
                  labelOf,
                  kidOf,
                  asks: asks.length,
                  horizontal,
                  expanded,
                  add,
                  drop: model.tabDrop?.page === page ? model.tabDrop : null,
                }),
              h.div
                .class("pane-body relative flex min-h-0 min-w-0 flex-1 flex-col")
                .attr("role", "tabpanel")
                .children(
                  // Each terminal stays drawn while another tab shows, hidden, so its screen is kept.
                  ...kids.map((kid) =>
                    h.section
                      .key(kid.address)
                      // data-pane: where a child's rail row puts the keys (FocusLanding).
                      .attr("data-pane", kid.address)
                      .class(
                        "pane flex min-h-0 min-w-0 flex-1 flex-col",
                        selected !== `t:${kid.address}` && "hidden",
                      )
                      .attr("aria-label", titleOf(kid))
                      .on("focusin", () => AppMessage.FocusedPane({ address: kid.address }))
                      .children(Screen(h, model, kid)),
                  ),
                  // Each page stays drawn while another tab shows, so it is not loaded again.
                  ...tabs.flatMap((tab) => {
                    const id = pageIdOf(tab)
                    return id === null || pages[id] === undefined
                      ? []
                      : [
                          h.section
                            .key(tab)
                            .class(
                              "pane-page flex min-h-0 min-w-0 flex-1 flex-col",
                              selected !== tab && "hidden",
                            )
                            .attr("aria-label", pages[id]!.title)
                            .children(
                              PageView(h as unknown as Html.H<PageSaid>, page, id, pages[id]!),
                            ),
                        ]
                  }),
                  // It stays joined while another tab shows, and is told to rest (ShowBrowser).
                  tabs.includes("browser") &&
                    o.host !== undefined &&
                    h.div
                      .key("browser")
                      .class(
                        "pane-browser flex min-h-0 min-w-0 flex-1 flex-col",
                        selected !== "browser" && "hidden",
                      )
                      .attr("aria-label", "Browser")
                      .children(
                        h.div
                          .key(o.host.address)
                          .class("flex min-h-0 min-w-0 flex-1 flex-col")
                          .onMount(ShowBrowser({ address: o.host.address })),
                      ),
                  // Its Asks, answerable here as in the Inbox; the tab goes once none are open.
                  tabs.includes("asks") &&
                    h.div
                      .key("asks")
                      .class(
                        "pane-asks flex min-h-0 min-w-0 flex-1 flex-col gap-2 overflow-y-auto p-2",
                        selected !== "asks" && "hidden",
                      )
                      .attr("aria-label", "Asks")
                      .children(
                        ...asks.map((ask) =>
                          h.div
                            .key(`ask-${ask.id}`)
                            .class("pane-ask")
                            .attr("data-pane-ask", ask.id)
                            .children(AskCard(h, model, ask, false)),
                        ),
                      ),
                  // Files stay drawn while their tab is open, so what they hold is kept;
                  // where the folder is a repository, a switch shows what changed instead.
                  tabs.includes("files") &&
                    h.div
                      .key("files")
                      .class(
                        "pane-files flex min-h-0 min-w-0 flex-1 flex-col",
                        selected !== "files" && "hidden",
                      )
                      .children(
                        o.changes !== undefined &&
                          h.div
                            .class(
                              "pane-files-switch flex flex-none items-center border-b border-line px-1 py-1",
                            )
                            .children(
                              Segmented(h, {
                                label: "Show",
                                hook: "files-view",
                                items: [
                                  {
                                    label: "Files",
                                    on: filesView === "tree",
                                    message: AppMessage.PickedFilesView({ page, view: "tree" }),
                                  },
                                  {
                                    label: "Changes",
                                    on: filesView === "changes",
                                    message: AppMessage.PickedFilesView({
                                      page,
                                      view: "changes",
                                    }),
                                    ...(o.changed !== undefined ? { count: o.changed } : {}),
                                  },
                                ],
                              }),
                            ),
                        filesView === "changes" &&
                          o.changes !== undefined &&
                          h.div
                            .key("changes")
                            .class(
                              "pane-changes flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto",
                            )
                            .children(o.changes()),
                        o.files === null
                          ? filesView === "tree" &&
                              h.p
                                .class("px-3 py-2 text-13 text-muted")
                                .children("Throne does not know its folder yet.")
                          : h.div
                              .key("tree")
                              .class(
                                "pane-tree flex min-h-0 min-w-0 flex-1 flex-col",
                                filesView === "changes" && "hidden",
                              )
                              .children(
                                FilesFace(h, {
                                  key: `files-${page}`,
                                  props: {
                                    host: o.files.host,
                                    root: o.files.root,
                                    request: pane?.file ?? null,
                                  },
                                  onEmit: {
                                    OpenedImage: ({ src }) => AppMessage.OpenedChatImage({ src }),
                                    Showed: ({ path }) => AppMessage.ShowedPaneFile({ page, path }),
                                  },
                                }),
                              ),
                      ),
                ),
            ),
        ),
    )
}

/** The divider between the agent and its side area: a 1px hairline, its ::before a 9px grip. */
const Divider = (
  h: Html.H<AppMessage>,
  page: string,
  horizontal: boolean,
  size: number,
  dragging: boolean,
) =>
  h.div
    .key("divider")
    .class(
      "split-divider relative z-1 flex-none touch-none before:absolute",
      horizontal
        ? "w-px cursor-col-resize before:inset-y-0 before:-inset-x-1"
        : "h-px cursor-row-resize before:inset-x-0 before:-inset-y-1",
      dragging ? "bg-accent" : "bg-line hover:bg-accent focus-visible:bg-accent",
      "focus-visible:outline-none",
    )
    .attr("role", "separator")
    .attr("tabindex", "0")
    .attr("aria-label", "Resize the pane")
    .attr("aria-orientation", horizontal ? "vertical" : "horizontal")
    .attr("aria-valuemin", String(paneShare.min * 100))
    .attr("aria-valuemax", String(paneShare.max * 100))
    .attr("aria-valuenow", String(Math.round(size)))
    .attr("title", "Drag to resize · double-click to reset")
    .on("pointerdown", () => AppMessage.StartedDrag({ id: page, horizontal }), {
      capturePointer: true,
    })
    .on("pointermove", ({ x, y }) => (dragging ? AppMessage.DraggedSplit({ x, y }) : undefined))
    .on("pointerup", AppMessage.EndedDrag())
    .on("pointercancel", AppMessage.EndedDrag())
    .on("dblclick", AppMessage.ResetPaneSize({ page }))
    .on(
      "keydown",
      ({ key }) =>
        key === "ArrowLeft" || key === "ArrowUp"
          ? AppMessage.NudgedSplit({ id: page, by: -0.05 })
          : key === "ArrowRight" || key === "ArrowDown"
            ? AppMessage.NudgedSplit({ id: page, by: 0.05 })
            : key === "Home"
              ? AppMessage.NudgedSplit({ id: page, by: -1 })
              : key === "End"
                ? AppMessage.NudgedSplit({ id: page, by: 1 })
                : undefined,
      { preventDefault: true },
    )

/** What a dragged tab carries: its page and itself, so a drop on another page's bar is refused. */
const tabType = "application/x-throne-pane-tab"

/**
 * The side area's bar, spaced as a phone's switch is: its tabs (each with its ×, dragged along the bar
 * to reorder), then + for another terminal or a view, the turn (beside or
 * below), and the tabs expanded. Esc restores.
 */
const TabBar = (
  h: Html.H<AppMessage>,
  o: {
    readonly page: string
    readonly share: () => Drawn.Input<AppMessage, never>
    readonly tabs: ReadonlyArray<string>
    readonly selected: string | null
    readonly labelOf: (tab: string) => string
    readonly kidOf: (tab: string) => Terminal | undefined
    /** How many asks its Asks tab holds. */
    readonly asks: number
    readonly horizontal: boolean
    readonly expanded: "side" | null
    /** Its +; null where there is nothing to add (a stopped bot has no terminal to hang one from). */
    readonly add: ReturnType<typeof addOf>
    /** Where a dragged tab would land on this bar. */
    readonly drop: { readonly onto: string; readonly after: boolean } | null
  },
) => {
  const { page, tabs, selected, labelOf, kidOf, asks, horizontal, expanded, add, drop } = o
  return h.div
    .class(
      "pane-tabs flex min-h-switch flex-none items-center gap-1 border-b border-line bg-surface-deep px-2",
    )
    .on("keydown", ({ key }) =>
      key === "Escape" && expanded !== null ? AppMessage.RestoredPane({ page }) : undefined,
    )
    .on("dblclick", AppMessage.ToggledPaneExpand({ page }))
    .children(
      // The tabs scroll on their own; the bar's buttons stay put at the right.
      h.div
        .class(
          "pane-tablist -m-1 flex min-w-0 flex-1 items-center gap-1 overflow-x-auto p-1 scrollbar-none",
        )
        .attr("role", "tablist")
        .attr("aria-label", "Tabs")
        .children(
          tabs.map((tab) => {
            const on = tab === selected
            const kid = kidOf(tab)
            const label = labelOf(tab)
            const opened = pageIdOf(tab) !== null
            const isAsks = tab === "asks"
            const icon: IconName = kid
              ? "prompt"
              : opened
                ? "artifact"
                : isAsks
                  ? "inbox"
                  : tab === "browser"
                    ? "browser"
                    : "folder"
            const title = kid
              ? `${label} · ${starterOf(kid) === "agent" ? "started by the agent" : "started by you"} · drag to move · right-click to rename or close`
              : opened
                ? `${label} · a page the agent opened · drag to move`
                : isAsks
                  ? `${asks} open ${asks === 1 ? "ask" : "asks"}`
                  : `${label} · drag to move`
            const marked = drop?.onto === tab ? (drop.after ? "after" : "before") : null
            // The Asks stay first: they don't move, and a tab dropped on them lands after.
            const after = (x: number, width: number) => isAsks || x > width / 2
            const one = h.div
              .key(tab)
              .class(
                tabClass(on),
                "relative",
                // Where the dragged tab would land: a 2px accent bar on that edge.
                marked !== null &&
                  "before:absolute before:inset-y-1 before:border-l-2 before:border-accent",
                marked === "before" && "before:-left-1",
                marked === "after" && "before:-right-1",
              )
              .attr("data-tab", tab)
            const movable = isAsks
              ? one
              : one
                  .draggable({ [tabType]: `${page}\n${tab}` }, { effectAllowed: "move" })
                  .on("dragend", AppMessage.EndedPaneTabDrag())
            return movable
              .dropTarget({ accepts: [tabType], dropEffect: "move" })
              .on("dragover", ({ x, width }) =>
                AppMessage.DraggedPaneTab({ page, onto: tab, after: after(x, width) }),
              )
              .on("dragleave", AppMessage.LeftPaneTab({ page, onto: tab }))
              .on("drop", ({ data, x, width }) => {
                const [from, moved] = (data[tabType] ?? "").split("\n")
                return from === page && moved !== undefined && moved !== ""
                  ? AppMessage.DroppedPaneTab({
                      page,
                      tab: moved,
                      onto: tab,
                      after: after(x, width),
                    })
                  : AppMessage.EndedPaneTabDrag()
              })
              .children(
                h.button
                  .class("flex h-full min-w-0 cursor-pointer items-center gap-2 pr-1")
                  .attr("type", "button")
                  .attr("role", "tab")
                  .attr("aria-selected", on ? "true" : "false")
                  .attr("title", title)
                  .on("click", AppMessage.PickedPaneTab({ page, tab }))
                  .on(
                    "contextmenu",
                    ({ x, y }) =>
                      kid
                        ? AppMessage.OpenedMenu({ target: `pane-tab:${kid.address}`, x, y })
                        : undefined,
                    { preventDefault: kid !== undefined },
                  )
                  .children(
                    Icon(h, icon),
                    h.span.class("truncate-1").children(label),
                    isAsks && Badge(h, String(asks), "accent", "pane-asks-count"),
                  ),
                // Its Asks are there while any are open, the browser while it has one: no ×.
                closable(tab) &&
                  h.button
                    .class(
                      "pane-tab-close grid size-6 flex-none cursor-pointer place-items-center rounded-control text-muted hover:bg-hover hover:text-strong",
                      !on && "opacity-0 group-hover:opacity-100 focus-visible:opacity-100",
                    )
                    .attr("type", "button")
                    .attr("aria-label", `Close ${label}`)
                    .attr("title", kid ? `Close ${label}: ends its terminal` : `Close ${label}`)
                    .on("click", AppMessage.ClosedPaneTab({ page, tab }))
                    .children(Icon(h, "close", { small: true })),
              )
          }),
        ),
      o.share(),
      add !== null &&
        h.button
          .class("pane-add", barButtonClass)
          .attr("type", "button")
          .attr("aria-label", add.label)
          .attr("aria-keyshortcuts", ariaKeys("pane-terminal"))
          .attr(
            "title",
            add.label === "New terminal"
              ? withKeyInBrackets(add.label, "pane-terminal")
              : add.label,
          )
          .on("click", add.press)
          .children(Icon(h, "plus")),
      h.button
        .class("pane-turn", barButtonClass)
        .attr("type", "button")
        .attr("aria-label", horizontal ? "Put the tabs below" : "Put the tabs beside")
        .attr("aria-keyshortcuts", ariaKeys("turn-tabs"))
        .attr(
          "title",
          withKeyInBrackets(horizontal ? "Put the tabs below" : "Put the tabs beside", "turn-tabs"),
        )
        .on("click", AppMessage.TurnedPane({ page, orientation: horizontal ? "below" : "beside" }))
        .children(Icon(h, horizontal ? "below" : "beside")),
      h.button
        .class("pane-expand", barButtonClass)
        .attr("type", "button")
        .attr("aria-label", expanded === "side" ? "Restore the pane" : "Expand the tabs")
        .attr("aria-pressed", expanded === "side" ? "true" : "false")
        .attr("aria-keyshortcuts", ariaKeys("expand"))
        .attr(
          "title",
          withKeyInBrackets(expanded === "side" ? "Restore the pane" : "Expand the tabs", "expand"),
        )
        .on(
          "click",
          expanded === "side"
            ? AppMessage.RestoredPane({ page })
            : AppMessage.ToggledPaneExpand({ page }),
        )
        .children(Icon(h, expanded === "side" ? "restore" : "expand")),
    )
}

/** Where a page's Files are rooted: the folder of its pane last focused (a child's own), on its machine. */
export const filesRoot = (
  model: AppModel,
  host: Terminal,
): { readonly host: string | null; readonly root: string } | null => {
  const focused = model.focusedPane
  const kid =
    focused !== null && focused !== host.address
      ? childrenOf(model.world, host.address).find((one) => one.address === focused)
      : undefined
  const at = kid ?? host
  return at.cwd === null || at.cwd === undefined || at.cwd === ""
    ? null
    : { host: machineOf(at.address), root: at.cwd }
}
