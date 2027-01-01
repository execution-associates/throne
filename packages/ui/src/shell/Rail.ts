import { ClipUnderHeads } from "./underHeads.ts"
import { stateMark } from "../claude/panel.ts"
import { type SectionKey, sectionDragKey, sectionKeys, sectionOrderOf } from "../domain/pinOrder.ts"
import type { Chat } from "../claude/client.ts"
import { chatMark, isClaude, unreadDot } from "../claude/mark.ts"
import { needsAnswer, waitReason } from "../jobs/spec.ts"
import { GroupName, Kicker } from "../ui/Kicker.ts"
import { ariaKeys, keyLabel, withKey, withKeyInBrackets } from "../domain/shortcuts.ts"
import type { View } from "effect/ui"
import { Icon, type IconName } from "../icons.ts"
import { Html } from "effect/ui/html"
import { botParentKey, nestLimit, type Bot, type Terminal, workingFor } from "@throne/protocol"
import { type Ask, askerOf, closedWords, openAsks, undoable } from "../domain/chat.ts"
import { doneItems, doneKey } from "../domain/done.ts"
import {
  attention,
  nestedOf,
  ownAgents,
  isTerminal,
  starterOf,
  botState,
  byProject,
  idOf,
  needsCount,
  pinnedApart,
  botPin,
  statusLine,
  markOf,
  rowTitleOf,
  besideTitleOf,
  byMachine,
  byPriority,
  runningAgents,
  shells,
} from "../domain/fleet.ts"
import { dropOf } from "../domain/pinOrder.ts"
import { ago, elapsed } from "../domain/time.ts"
import { AppMessage } from "../messages.ts"
import { type AppModel, orderSeen } from "../model.ts"
import { onMachine, shownName } from "../domain/machineId.ts"
import { isAway, labelOf, together } from "../domain/together.ts"
import {
  agentRoute,
  agentsRoute,
  type AppRoute,
  askRoute,
  botRoute,
  botsRoute,
  href,
  nowRoute,
  claudeRoute,
  docsRoute,
  inJobs,
  jobsRoute,
  runRoute,
  parkedAt,
  parkedRoute,
  type Place,
  settingsRoute,
  connectionsRoute,
} from "../routes.ts"
import { Mark, type MarkKind, MoreButton, NewMenuButton } from "../ui.ts"
import { InboxButton } from "./Inbox.ts"
import { MachineLabel, MachineNotes } from "./Machines.ts"
import { PeekButton } from "./Peek.ts"
import { StripMenu } from "./StripMenu.ts"
import { offers } from "../machines/machines.ts"
import { hasConnections } from "../settings/rows.ts"
import { type LibraryPin, libraryPinKey } from "../docs/client.ts"
import {
  chatPin,
  groupPin,
  libraryPinHere,
  libraryPinRoute,
  pinnedRows,
  type PinnedRow,
} from "../docs/pinned.ts"
import { Badge } from "../ui/Badge.ts"
import { Tip } from "../ui/Tip.ts"
import { BotPicture } from "../ui/BotPicture.ts"
import { SideWater } from "../spindrift/Tide.ts"
import { buttonClass } from "../ui/Button.ts"
import { cx } from "../ui/cx.ts"
import { List, type Movable, Row, rowFoldClass } from "../ui/Row.ts"

/** Where a list of rows sits: the rail's 8px inset, or a page's padding. */
export type Inset = "rail" | "page"

/** The time at the right of an agent's row: how long it has worked or waited, or when it stopped. */
const timeOf = (model: AppModel, terminal: Terminal): string => {
  const since = terminal.statusMs ?? terminal.createdMs
  const kind = attention(terminal)
  return kind === "working" || kind === "needs-you"
    ? elapsed(model.now - since)
    : ago(model.now, since)
}

/** What a bot asks the person, when it asks anything. */
export const botAsk = (model: AppModel, bot: Bot): string | undefined =>
  openAsks(model.world.asks).find((ask) => ask.bot === bot.name)?.question

/**
 * The ⋯ of a row: opens the same menu as a right click. It is itself hidden
 * until the row is hovered or focused (always shown on touch), so nothing
 * reads it as covering the time it takes the place of.
 */
const More = (h: Html.H<AppMessage>, title: string, target: string) =>
  MoreButton(
    h,
    `More for ${title}`,
    (x, y) => AppMessage.OpenedMenu({ target, x, y }),
    "row-more opacity-0 group-hover/row:opacity-100 group-focus-within/row:opacity-100 pointer-coarse:opacity-100 max-md:opacity-100",
  )

/**
 * A row's action. In the rail it is the peek, as a right click (a long press on
 * touch) has the menu; the row of the page on screen has none. A page's list keeps the ⋯.
 */
const rowActions = (
  h: Html.H<AppMessage>,
  o: {
    readonly title: string
    readonly target: string
    readonly href: string
    readonly inset: Inset
    readonly here: boolean
  },
) =>
  o.inset === "page"
    ? [More(h, o.title, o.target)]
    : o.here
      ? []
      : [PeekButton(h, o.title, o.target, o.href)]

/** The menu a right click on a row opens. */
const contextOf = (target: string) => (x: number, y: number) =>
  AppMessage.OpenedMenu({ target, x, y })

/**
 * An agent's row: one line, and a second only for what it asks. Its child
 * terminals nest beneath it, folded with a count, as herdr-core's
 * parent/child model has them. Every agent row has the 16px gutter, holding
 * the fold when it has children, so all titles line up.
 */
export const AgentRow = (
  h: Html.H<AppMessage>,
  model: AppModel,
  terminal: Terminal,
  place: Place,
  inset: Inset = "rail",
  /** In the flat list there are no project subheads: the row names its project. */
  withProject = false,
  /** In Pinned: how the row moves there. */
  pin?: PinRow,
) => {
  const kind = isTerminal(terminal) ? "terminal" : attention(terminal)
  const kids = nestedOf(model.world, terminal.address)
  const section = `kids:${terminal.address}`
  const open = model.folded[section] !== true
  const id = idOf(terminal)
  const title = rowTitleOf(terminal)
  const target = `agent:${id}`
  const here = place.kind === "agent" && place.id === id
  const asks = kind === "needs-you"
  const end = isTerminal(terminal) ? "" : timeOf(model, terminal)
  const label = MachineLabel(h, model, terminal.address)
  // One word beside a title is what there is room for: the machine, where it isn't the main one.
  const project = withProject && label === false ? besideTitleOf(terminal, title) : ""
  const away = isAway(model, terminal.address)
  // On a page, where it stays among its kind, a pinned one has a small pin after its title.
  const pinned = inset === "page" && model.pins.includes(terminal.address)
  const row = Row(h, {
    key: terminal.address,
    href: href(agentRoute(id)),
    mark: Mark(h, kind === "terminal" ? kind : markOf(terminal, model.seen)),
    title:
      (kids.length > 0 && !open) || project !== "" || pinned || label !== false
        ? h.span.class("flex min-w-0 items-baseline gap-2").children(
            // The title keeps its width and the project takes what is left:
            // a long project name never squeezes the title away.
            h.span
              .class("min-w-0 truncate-1", label === false && "max-w-full shrink-0")
              .children(title),
            pinned &&
              h.span
                .class("row-pin flex-none self-center text-muted [&_svg]:size-3")
                .attr("role", "img")
                .attr("title", "Pinned")
                .attr("aria-label", "pinned")
                .children(Icon(h, "pin")),
            kids.length > 0 &&
              !open &&
              Badge(h, String(kids.length), "outline", "row-kids").attr(
                "aria-label",
                `${kids.length} terminals`,
              ),
            label,
            project !== "" &&
              h.span
                .class("row-project min-w-0 shrink truncate-1 text-12 font-normal text-muted")
                .children(project),
          )
        : title,
    titleText:
      label === false
        ? title
        : [title, besideTitleOf(terminal, title), labelOf(model, terminal.address)].join(" · "),
    titleTone: asks ? "strong" : "ink",
    mono: kind === "terminal",
    second: asks ? statusLine(terminal) : undefined,
    meta: end !== "" ? h.span.class("row-time").children(end) : undefined,
    actions: rowActions(h, {
      title,
      target,
      href: href(agentRoute(id)),
      inset,
      here,
    }),
    gutter:
      kids.length > 0
        ? {
            fold: h.button
              .class(rowFoldClass)
              .attr("type", "button")
              .attr("aria-expanded", open ? "true" : "false")
              .attr("aria-label", `${open ? "Hide" : "Show"} the terminals of ${title}`)
              .on("click", AppMessage.ToggledRailSection({ section }))
              .children(Icon(h, "chevron")),
          }
        : pin
          ? { fold: pin.grip }
          : true,
    here,
    inset,
    hook: cx(
      here && "row-here",
      asks && "row-asks",
      kind === "terminal" && "row-terminal",
      away && "row-away opacity-50",
      kids.length > 0 && "row-parent",
      pin && "row-pinned",
    ),
    context: contextOf(target),
    ...(pin ? { movable: pin.movable } : {}),
  }).attr("data-peeked", here ? target : undefined)
  const pressed = pin ? row.on("pointerdown", pin.press) : row
  if (kids.length === 0 || !open) return [pressed]
  return [pressed, ...kids.flatMap((child) => NestedRow(h, model, child, place, inset, id))]
}

/**
 * A row nested under an agent or a bot: an agent working for it (create_agent's
 * parent or move_agent, a fork included), with a page of its own and its
 * status, or a split, which opens as a tab on the page of `host`, the agent it
 * hangs from. An agent working for it lists the agents working for it in turn,
 * one level deeper (nestLimit); its splits stay on its page.
 */
const NestedRow = (
  h: Html.H<AppMessage>,
  model: AppModel,
  child: Terminal,
  place: Place,
  inset: Inset,
  host: string,
  depth = 1,
): ReadonlyArray<ReturnType<typeof Row<AppMessage>>> => {
  const childTitle = rowTitleOf(child)
  const childTarget = `agent:${idOf(child)}`
  // An agent working for this one (create_agent's parent) shows its status as any agent's row does.
  const agentChild = !isTerminal(child)
  const here = agentChild && place.kind === "agent" && place.id === idOf(child)
  const childAsks = agentChild && attention(child) === "needs-you"
  const childTime = agentChild ? timeOf(model, child) : ""
  const grandkids =
    agentChild && depth < nestLimit
      ? nestedOf(model.world, child.address).filter((one) => workingFor(one))
      : []
  const row = Row(h, {
    key: child.address,
    // An agent working for this one has a page of its own, as any agent has;
    // a split opens as a tab on its parent's page.
    ...(agentChild
      ? {
          href: href(agentRoute(idOf(child))),
          here,
        }
      : {
          href: href(agentRoute(host)),
          press: AppMessage.OpenedChild({ id: host, address: child.address }),
        }),
    title: h.span
      .class("flex min-w-0 items-center gap-1")
      .children(
        h.span
          .class("row-glyph grid flex-none place-items-center")
          .children(agentChild ? Mark(h, markOf(child, model.seen)) : Icon(h, "prompt")),
        h.span.class("min-w-0 truncate-1").children(childTitle),
      ),
    titleText: childTitle,
    ...(agentChild
      ? { mono: false, titleTone: childAsks ? ("strong" as const) : ("ink" as const) }
      : {}),
    second: childAsks ? statusLine(child) : undefined,
    meta: agentChild
      ? childTime !== ""
        ? h.span.class("row-time").children(childTime)
        : undefined
      : h.span.class("row-time").children(starterOf(child) === "agent" ? "agent" : "you"),
    actions: rowActions(h, {
      title: childTitle,
      target: childTarget,
      href: href(agentRoute(agentChild ? idOf(child) : host)),
      inset,
      here,
    }),
    gutter: true,
    child: depth > 1 ? "deep" : true,
    inset,
    hook: cx(
      "row-child",
      depth > 1 && "row-grandchild",
      agentChild ? childAsks && "row-asks" : "row-terminal",
      here && "row-here",
    ),
    context: contextOf(childTarget),
  }).attr("data-peeked", here ? childTarget : undefined)
  return [
    row,
    ...grandkids.flatMap((kid) => NestedRow(h, model, kid, place, inset, idOf(kid), depth + 1)),
  ]
}

const needsFirst = <A>(items: ReadonlyArray<A>, needs: (a: A) => boolean): ReadonlyArray<A> =>
  items.toSorted((a, b) => Number(needs(b)) - Number(needs(a)))

/**
 * A group's head: a fold (its chevron in the marks' column) over its name, an
 * action at the right. A click folds it, kept like a section's fold; a right
 * click opens the group's menu when it has one.
 */
const GroupHead = (
  h: Html.H<AppMessage>,
  name: string,
  inset: Inset,
  fold: { readonly key: string; readonly open: boolean },
  action?: View.Input<AppMessage, never>,
  /** The menu target a right click opens, if the group has one. */
  menu?: string,
) => {
  const head = h.div
    .class(
      "group-head flex items-center gap-2",
      inset === "page" ? "min-h-row px-page pt-2" : "h-8 px-2",
    )
    .children(
      h.button
        .class(
          "group-fold flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-control text-left hover:text-strong focus-visible:-outline-offset-2",
        )
        .attr("type", "button")
        .attr("aria-expanded", fold.open ? "true" : "false")
        .attr("title", menu === undefined ? undefined : "Click to fold, right-click for more")
        .on("click", AppMessage.ToggledRailSection({ section: fold.key }))
        .children(
          h.span
            .class(
              "caret grid w-gutter flex-none scale-75 place-items-center text-muted transition-transform",
              fold.open && "caret-open rotate-90",
            )
            .attr("aria-hidden", "true")
            .children(Icon(h, "chevron")),
          h.span.class("min-w-0 flex-1").children(GroupName(h, name)),
        ),
      action ?? false,
    )
  return menu === undefined
    ? head
    : head.on("contextmenu", ({ x, y }) => AppMessage.OpenedMenu({ target: menu, x, y }), {
        preventDefault: true,
      })
}

/** A group's menu target: the group's name and its terminals, for "Close all". */
export const groupMenuTarget = (name: string, ids: ReadonlyArray<string>): string =>
  `group:${JSON.stringify({ name, ids })}`

/** The agents, grouped by project; groups and rows that need him come first. */
export const AgentGroups = (
  h: Html.H<AppMessage>,
  model: AppModel,
  place: Place,
  inset: Inset = "rail",
  /** The agents, or the plain terminals: each is its own section, grouped the same way. */
  which: "agents" | "terminals" = "agents",
) => {
  const asks = (t: Terminal) => attention(t) === "needs-you"
  // What the person pinned: in the rail it sits in Pinned, above Agents; on a
  // page it sits on top, in their order. The rest keep their order.
  const { pinned: kept, rest: listed } = pinnedApart(
    which === "agents" ? runningAgents(model.world) : shells(model.world),
    model.pins,
  )
  const pinned = inset === "rail" ? [] : kept
  // Under a head of its own: without one, an order the person chose reads as the list's.
  const pinnedFold = `pinned:${which}`
  const pinnedOpen = model.folded[pinnedFold] !== true
  const top =
    pinned.length === 0
      ? []
      : [
          h.section
            .key(pinnedFold)
            .class("group group-pinned pb-1")
            .attr("aria-label", "Pinned")
            .children(
              GroupHead(h, "Pinned", inset, { key: pinnedFold, open: pinnedOpen }),
              pinnedOpen &&
                List(
                  h,
                  { hook: "rows" },
                  ...pinned.flatMap((terminal) => AgentRow(h, model, terminal, place, inset, true)),
                ),
            ),
        ]
  // Most urgent first, flat: what a person switching between a few live sessions wants.
  if (which === "agents" && model.agentOrder === "priority")
    return [
      ...top,
      (listed.length > 0 || pinned.length === 0) &&
        h.section
          .key("priority")
          .class("group agents-priority", top.length > 0 && "border-t border-line")
          .attr("aria-label", "By priority")
          .children(
            List(
              h,
              { hook: "rows" },
              ...byPriority(listed, orderSeen(model)).flatMap((terminal) =>
                AgentRow(h, model, terminal, place, inset, true),
              ),
            ),
          ),
    ]
  // This machine's groups first, named by its hostname; what asks first within each machine.
  const groups = byMachine(
    needsFirst(byProject(listed, model.world.core), (group) => group.terminals.some(asks)),
  )
  return [
    ...top,
    ...groups.map((group) => {
      // The repo's own name, which a "New" agent starts in.
      const repo = group.name.split(" · ")[0]
      const project = model.world.projects.find((one) => one.name === repo)
      const foldKey = `group:${which}:${group.name}`
      const open = model.folded[foldKey] !== true
      return h.section
        .key(group.name)
        .class(
          "group group/grp",
          inset === "page" && "pb-1 not-first:border-t not-first:border-line",
        )
        .attr("aria-label", group.name)
        .children(
          GroupHead(
            h,
            group.name,
            inset,
            { key: foldKey, open },
            project &&
              h.button
                .class(
                  "group-new",
                  buttonClass("quiet"),
                  "opacity-0 group-hover/grp:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100 max-md:opacity-100",
                )
                .attr("type", "button")
                .attr("aria-label", `New agent in ${group.name}`)
                .on("click", AppMessage.ClickedNewAgent({ path: project.path }))
                .children("New"),
            // Plain terminals close in a batch from their group; agents stay one at a time,
            // since closing one can lose its uncommitted work and asks first.
            which === "terminals"
              ? groupMenuTarget(
                  group.name,
                  group.terminals.map((terminal) => idOf(terminal)),
                )
              : undefined,
          ),
          open &&
            List(
              h,
              { hook: "rows" },
              ...needsFirst(group.terminals, asks).flatMap((terminal) =>
                AgentRow(h, model, terminal, place, inset),
              ),
            ),
        )
    }),
  ]
}

/**
 * How the agents are listed, as herdr offers it: a word at the head of the
 * Agents section, "priority" or "grouped", that flips on a click.
 */
export const AgentOrderToggle = (h: Html.H<AppMessage>, model: AppModel) =>
  h.button
    .class(
      "agent-order flex-none cursor-pointer px-1 font-label text-11 lowercase text-muted hover:text-strong",
    )
    .attr("type", "button")
    .attr(
      "aria-label",
      model.agentOrder === "priority"
        ? "Agents by priority; list them by project"
        : "Agents by project; list them by priority",
    )
    .attr("title", "Order: by priority, or grouped by project")
    .on("click", AppMessage.ToggledAgentOrder())
    .children(model.agentOrder)

/** The rail's Done section: opening it scrolls the rail until all of it shows. */
export const doneSection = Html.ref("Rail.doneSection", "section")

/** A pinned row's link, by its pin key: focus follows it as it moves, and a drag measures it. */
export const pinLink = Html.ref("Rail.pinLink", "a")
/** A movable section's head, measured as its drag begins. */
export const sectionHeadRef = Html.ref("Rail.sectionHead", "div")

/** What a row in Pinned carries to move there: its grip, its keys and how a drag shows it. */
interface PinRow {
  readonly grip: View.Input<AppMessage, never>
  readonly movable: Movable<AppMessage>
  readonly press: (event: {
    readonly button: number
    readonly pointerType: string
    readonly y: number
    readonly alt: boolean
    readonly ctrl: boolean
    readonly meta: boolean
    readonly shift: boolean
  }) => AppMessage | undefined
}

/** The grip in a pinned row's gutter: what a touch drags (the rest of the row scrolls the list). */
const Grip = (h: Html.H<AppMessage>, key: string) =>
  h.span
    .class(
      "row-grip grid h-control w-gutter cursor-grab touch-none place-items-center text-muted",
      "opacity-0 group-hover/row:opacity-100 pointer-coarse:opacity-100 max-md:opacity-100",
    )
    .attr("aria-hidden", "true")
    .attr("title", key.startsWith("section:") ? "Drag to reorder" : "Drag to reorder · Alt+↑/↓")
    .on("pointerdown", ({ button, y }) =>
      button === 0 ? AppMessage.PressedPinRow({ key, y }) : undefined,
    )
    .children(h.span.class("row-grip-dots font-label text-11 leading-none").children("⋮⋮"))

/**
 * A bot's row: name and state; one that asks shows its ask beneath and its mark.
 * The agents working for it (its forks, create_agent's parent) are listed beneath it, as
 * an agent's are.
 */
const BotRow = (
  h: Html.H<AppMessage>,
  model: AppModel,
  bot: Bot,
  place: Place,
  inset: Inset,
  pin?: PinRow,
) => {
  const state = botState(model.world, bot)
  // A stopped bot reads as off: its name and picture dimmed, "stopped" beside it.
  const off = state === "stopped"
  const ask = botAsk(model, bot)
  const target = `bot:${bot.name}`
  const kids = nestedOf(model.world, botParentKey(bot.name))
  const here = place.kind === "bot" && place.name === bot.name
  // On a page, where it stays among the bots, a pinned one has a small pin after its name.
  const pinned = inset === "page" && model.pins.includes(botPin(bot.name))
  const row = Row(h, {
    key: bot.name,
    href: href(botRoute(bot.name)),
    mark: Mark(h, state),
    title: h.span
      .class("flex min-w-0 items-center gap-2")
      .children(
        h.span
          .class(off && "opacity-50 grayscale")
          .children(BotPicture(h, bot.name, { rev: model.pictureRev[bot.name] ?? 0 })),
        h.span.class("min-w-0 truncate-1").children(shownName(bot.name)),
        MachineLabel(h, model, bot.name),
        pinned &&
          h.span
            .class("row-pin flex-none text-muted [&_svg]:size-3")
            .attr("role", "img")
            .attr("title", "Pinned")
            .attr("aria-label", "pinned")
            .children(Icon(h, "pin")),
      ),
    titleText: shownName(bot.name),
    titleTone: off ? "muted" : ask !== undefined ? "strong" : "ink",
    second: ask === undefined ? undefined : `Asks: ${ask}`,
    meta: off ? h.span.class("row-time").children("stopped") : undefined,
    actions: rowActions(h, {
      title: shownName(bot.name),
      target,
      href: href(botRoute(bot.name)),
      inset,
      here,
    }),
    gutter: pin ? { fold: pin.grip } : true,
    here,
    inset,
    hook: cx(
      here && "row-here",
      ask !== undefined && "row-asks",
      pin && "row-pinned",
      isAway(model, bot.name) && "row-away opacity-50",
      kids.length > 0 && "row-parent",
    ),
    context: contextOf(target),
    ...(pin ? { movable: pin.movable } : {}),
  }).attr("data-peeked", here ? target : undefined)
  const pressed = pin ? row.on("pointerdown", pin.press) : row
  const agentRows = kids.flatMap((child) => NestedRow(h, model, child, place, inset, idOf(child)))
  return [pressed, ...agentRows]
}

/**
 * The bots, by name: in the rail, those not pinned (Pinned holds the rest);
 * on the Bots page, every bot, the pinned ones first in the person's order.
 */
export const BotRows = (
  h: Html.H<AppMessage>,
  model: AppModel,
  place: Place,
  inset: Inset = "rail",
) => {
  const isPinned = (bot: Bot) => model.pins.includes(botPin(bot.name))
  const pinned = model.pins.flatMap((key) =>
    model.world.bots.filter((bot) => botPin(bot.name) === key),
  )
  const rest = model.world.bots.filter((bot) => !isPinned(bot))
  return List(
    h,
    { hook: "rows", label: "Bots" },
    ...(inset === "rail" ? rest : [...pinned, ...rest]).flatMap((bot) =>
      BotRow(h, model, bot, place, inset),
    ),
  )
}

const libraryIcon = (pin: LibraryPin): IconName => (pin.page === undefined ? "docs" : "browser")

/** A doc or page pinned in the Library: its row opens it, its menu unpins it. */
const LibraryPinRow = (
  h: Html.H<AppMessage>,
  model: AppModel,
  pin: LibraryPin,
  place: Place,
  move: PinRow,
) => {
  const key = libraryPinKey(pin)
  const here = libraryPinHere(pin, place)
  const row = Row(h, {
    key,
    href: href(libraryPinRoute(pin)),
    mark: h.span
      .class("grid place-items-center text-muted [&_svg]:size-3")
      .attr("aria-hidden", "true")
      .children(Icon(h, libraryIcon(pin))),
    title: h.span
      .class("flex min-w-0 items-center gap-2")
      .children(
        h.span.class("min-w-0 truncate-1").children(pin.title),
        MachineLabel(h, model, pin.page?.replace(/^bot:/, "") ?? pin.id),
      ),
    titleText: pin.title,
    gutter: { fold: move.grip },
    here,
    hook: cx("row-library row-pinned", here && "row-here"),
    context: contextOf(`library:${key}`),
    movable: move.movable,
  })
  return row.on("pointerdown", move.press)
}

/**
 * Pinned, in the rail between Now and Agents: the bots, agents and terminals
 * the person pinned, in the order they put them in (dragged, or Alt+↑/↓ on a
 * row), kept by throne for every device. Each keeps its own row; an agent names
 * its project, as it has no group here. A row that asks keeps its place, since
 * a list that reorders itself would undo the person's own order. What is pinned
 * in the Library is among them, after the rest until it is moved.
 */
export const PinnedRows = (h: Html.H<AppMessage>, model: AppModel, place: Place) => {
  const items = pinnedRows(model)
  const drag = model.pinDrag
  const drop =
    drag?.active === true
      ? dropOf(
          items.map((one) => one.key),
          drag,
        )
      : null
  const pinOf = (key: string): PinRow => ({
    grip: Grip(h, key),
    movable: {
      ref: pinLink.at(key),
      move: (by) => AppMessage.MovedPin({ key, by }),
      lifted: drag?.active === true && drag.name === key,
      drop: drop?.at === key ? drop.side : undefined,
    },
    // A mouse or pen drags the whole row; a touch only the grip, so the list still scrolls.
    press: ({ button, pointerType, y, alt, ctrl, meta, shift }) =>
      button === 0 && pointerType !== "touch" && !alt && !ctrl && !meta && !shift
        ? AppMessage.PressedPinRow({ key, y })
        : undefined,
  })
  return List(
    h,
    { hook: "rows", label: "Pinned" },
    ...items.flatMap((one) =>
      one.kind === "chatgroup"
        ? ChatGroup(h, model, one.group.name, one.chats, place, {
            ...pinOf(one.key),
            key: one.key,
          })
        : one.kind === "chat"
          ? ChatRow(h, model, one.chat, place, pinOf(one.key))
          : one.kind === "library"
            ? LibraryPinRow(h, model, one.pin, place, pinOf(one.key))
            : one.kind === "bot"
              ? BotRow(h, model, one.bot, place, "rail", pinOf(one.key))
              : AgentRow(h, model, one.terminal, place, "rail", true, pinOf(one.key)),
    ),
  ).on("pointermove", ({ y }) => (drag !== null ? AppMessage.MovedPinDrag({ y }) : undefined))
}

/** Where a settled ask is taken up again: its bot, or the agent that asked. */
export const doneAskRoute = (ask: Ask): AppRoute => askRoute(ask)

/** The time at a Done row's right, or its action in its place on hover (always on touch). */
const DoneMeta = (h: Html.H<AppMessage>, time: string, action: View.Input<AppMessage, never>) =>
  h.span
    .class("flex items-center")
    .children(
      h.span
        .class(
          action === false
            ? "row-time"
            : "row-time group-hover/row:hidden group-focus-within/row:hidden pointer-coarse:hidden max-md:hidden",
        )
        .children(time),
      action !== false &&
        h.span
          .class(
            "hidden group-hover/row:flex group-focus-within/row:flex pointer-coarse:flex max-md:flex",
          )
          .children(action),
    )

/**
 * Done: the agents marked done, each with its Resume, and the asks settled
 * lately, each saying how it ended (Undo while a dismissal can be taken
 * back), newest first, all of them: the rail keeps it to eight rows and
 * scrolls the rest.
 */
export const DoneRows = (
  h: Html.H<AppMessage>,
  model: AppModel,
  inset: Inset = "rail",
  place?: Place,
) => {
  const shown = doneItems(model.world)
  const rowAction = (label: string, aria: string, message: AppMessage) =>
    h.button
      .class("row-action", buttonClass("secondary"))
      .attr("type", "button")
      .attr("aria-label", aria)
      .on("click", message)
      .children(label)
  // The rail keeps Done to eight rows and scrolls the rest; a page shows it whole.
  return h.div
    .class(
      "done-list flex flex-col",
      inset === "rail" && "max-h-done overflow-y-auto overflow-x-hidden overscroll-contain",
    )
    .children(
      List(
        h,
        { hook: "rows" },
        ...shown.map((item) => {
          if (item.kind === "agent") {
            const { parked, machine } = item
            // Another machine's: it is read, and resumed, on its page there.
            const there = machine === undefined ? undefined : onMachine(machine, String(parked.id))
            return Row(h, {
              key: doneKey(item),
              // Its page shows its conversation without resuming it.
              href: href(there === undefined ? parkedRoute(parked.id) : parkedAt(there)),
              here: there === undefined && place?.kind === "parked" && place.id === parked.id,
              mark: Mark(h, "parked"),
              title:
                there === undefined
                  ? parked.title
                  : h.span
                      .class("flex min-w-0 items-baseline gap-2")
                      .children(
                        h.span.class("min-w-0 truncate-1").children(parked.title),
                        MachineLabel(h, model, there),
                      ),
              titleText: `${parked.title}: ${parked.summary ?? "done"}`,
              meta: DoneMeta(
                h,
                ago(model.now, parked.parkedMs),
                there === undefined &&
                  rowAction(
                    "Resume",
                    `Resume ${parked.title}`,
                    AppMessage.ClickedResume({ id: parked.id }),
                  ),
              ),
              actions: there === undefined ? [More(h, parked.title, `parked:${parked.id}`)] : [],
              gutter: true,
              inset,
              hook: "row-parked row-done",
              ...(there === undefined ? { context: contextOf(`parked:${parked.id}`) } : {}),
            })
          }
          const ask = item.ask
          const how = closedWords(ask)
          return Row(h, {
            key: doneKey(item),
            href: href(doneAskRoute(ask)),
            mark: Mark(h, "ask"),
            title: ask.question,
            titleText: `${askerOf(ask)}: ${ask.question} · ${how}`,
            titleTone: "muted",
            meta: DoneMeta(
              h,
              ago(model.now, item.ms),
              undoable(ask, model.now) &&
                rowAction(
                  "Undo",
                  `Undo dismissing ${askerOf(ask)}'s ${ask.alert ? "alert" : "question"}`,
                  AppMessage.ClickedReopenAsk({ id: ask.id }),
                ),
            ),
            gutter: true,
            inset,
            hook: "row-ask-done row-done",
            context: contextOf(`ask:${ask.id}`),
          })
        }),
      ),
    )
}

/** A rail section's head: a fold (its chevron in the rows' gutter), its name and count, and an action. */
const SectionHead = (
  h: Html.H<AppMessage>,
  model: AppModel,
  section: string,
  label: string,
  /** Absent while its list has not been read: no count rather than a 0 that is not true yet. */
  count: number | undefined,
  extra?: View.Input<AppMessage, never>,
) => {
  const open = model.folded[section] !== true
  // One the person can move is dragged by its grip, or moved from its menu.
  const key = (sectionKeys as ReadonlyArray<string>).includes(section)
    ? sectionDragKey(section as SectionKey)
    : undefined
  const drag = model.pinDrag
  const drop =
    key !== undefined && drag?.active === true && drag.name.startsWith("section:")
      ? dropOf(sectionOrderOf(model.sectionOrder).map(sectionDragKey), drag)
      : null
  const head = h.div
    .class(
      // Its section's head stays at the top while the section scrolls under it, to say
      // which one is on screen and to fold it from there.
      "rail-head group/row sticky top-0 z-20 flex h-8 items-center gap-2 pr-2",
      drag?.active === true && drag.name === key && "opacity-50",
      drop?.at === key && drop?.side === "before" && "border-t-2 border-accent",
      drop?.at === key && drop?.side === "after" && "border-b-2 border-accent",
    )
    .children(
      h.button
        .class(
          "rail-fold flex h-control min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-control pl-2 text-muted hover:text-strong focus-visible:-outline-offset-2",
        )
        .attr("type", "button")
        .attr("aria-expanded", open ? "true" : "false")
        .on("click", AppMessage.ToggledRailSection({ section }))
        .children(
          h.span
            .class(
              "caret grid w-gutter flex-none scale-75 place-items-center transition-transform",
              open && "caret-open rotate-90",
            )
            .attr("aria-hidden", "true")
            .children(Icon(h, "chevron")),
          Kicker(h, label, count, "rail-head-label"),
        ),
      extra ?? false,
      key !== undefined && Grip(h, key),
    )
  return key === undefined
    ? head
    : head
        .ref(sectionHeadRef.at(key))
        .on("contextmenu", ({ x, y }) => AppMessage.OpenedMenu({ target: key, x, y }), {
          preventDefault: true,
        })
}

/** The rail's toggle, 28px. */
const RailToggle = (h: Html.H<AppMessage>, open: boolean) =>
  h.button
    .class("icon rail-toggle", buttonClass("icon"))
    .attr("type", "button")
    .attr("aria-label", open ? "Hide the sidebar" : "Show the sidebar")
    .attr("title", withKeyInBrackets(open ? "Hide the sidebar" : "Show the sidebar", "sidebar"))
    .on("click", AppMessage.ToggledRail())
    .children(Icon(h, "rail"))

/**
 * Now, throne's home, as an icon at the top of the folded strip (in the rail,
 * the wordmark is its link); lit while it is the page on screen.
 */
const NowLink = (h: Html.H<AppMessage>, needs: number, here: boolean) =>
  h.a
    .class(
      "strip-now grid size-control flex-none place-items-center rounded-control no-underline",
      here ? "row-here bg-here text-strong" : "text-ink hover:bg-hover hover:text-strong",
    )
    .attr("href", href(nowRoute))
    .attr("aria-label", needs > 0 ? `Now, ${needs} need you` : "Now")
    .attr("title", withKey("Now", "now"))
    .attr("aria-keyshortcuts", ariaKeys("now"))
    .attr("aria-current", here ? "page" : undefined)
    .children(Icon(h, "now"))

/**
 * What Jobs marks: the runs that failed in the last day and those waiting on
 * someone. Red while any failed, amber while only some wait; bare when calm.
 */
export const jobsMark = (model: AppModel): { readonly count: number; readonly failed: boolean } => {
  const runs = model.jobRuns
  if (runs === null) return { count: 0, failed: false }
  const waiting = runs.live.filter(needsAnswer).length
  return { count: runs.failed + waiting, failed: runs.failed > 0 }
}

/**
 * The places under the wordmark, one row of icons: Now, the Library, Connections and Jobs. Each
 * says its name to a screen reader and in its tooltip.
 */
const Places = (h: Html.H<AppMessage>, model: AppModel, place: Place) => {
  const jobs = jobsMark(together(model))
  const link = (
    hook: string,
    icon: IconName,
    label: string,
    to: string,
    here: boolean,
    title: string,
    count = 0,
    tone = "text-accent",
    /** Drawn as a dot, not a figure, with these words for it. */
    dot?: string,
  ) =>
    h.a
      .class(
        hook,
        "rail-place inline-flex h-control min-w-0 flex-1 items-center justify-center gap-1 rounded-control px-1 no-underline",
        here ? "row-here bg-here text-strong" : "text-ink hover:bg-hover hover:text-strong",
      )
      .attr("href", to)
      .attr("title", title)
      .attr(
        "aria-label",
        dot !== undefined
          ? `${label}, ${dot}`
          : count > 0
            ? `${label}, ${count} failed or waiting`
            : label,
      )
      .attr("aria-current", here ? "page" : undefined)
      .children(
        Icon(h, icon),
        dot !== undefined
          ? h.span.class("rail-place-dot size-mark flex-none rounded-full bg-warn")
          : count > 0 &&
              h.span
                .class("rail-place-count font-label text-11 tabular", tone)
                .children(String(count)),
      )
  return h.div
    .class("rail-places flex flex-none items-center gap-1 px-2 pb-2")
    .attr("aria-label", "Places")
    .children(
      link(
        "rail-place-now",
        "now",
        "Now",
        href(nowRoute),
        place.kind === "now",
        withKey("Now", "now"),
      ),
      link(
        "rail-docs",
        "library",
        "Library",
        href(docsRoute),
        place.kind === "docs" || place.kind === "doc" || place.kind === "page",
        "Library · g l",
      ),
      hasConnections() &&
        link(
          "rail-connections",
          "connections",
          "Connections",
          href(connectionsRoute()),
          place.kind === "connections",
          model.appsWaiting > 0 ? `Connections · ${appsNeed(model)}` : "Connections · g c",
          0,
          "",
          model.appsWaiting > 0 ? appsNeed(model) : undefined,
        ),
      link(
        "rail-jobs",
        "jobs",
        "Jobs",
        href(jobsRoute()),
        inJobs(place),
        jobs.count > 0 ? `Jobs · ${jobs.count} failed or waiting` : "Jobs",
        jobs.count,
        jobs.failed ? "text-bad" : "text-warn",
      ),
    )
}

/** What the mark on Connections says. */
const appsNeed = ({ appsWaiting: n }: AppModel) => `${n} ${n === 1 ? "app needs" : "apps need"} you`

/**
 * RUNNING: a row per run going or waiting, its step in place of a project;
 * the section is there only while one is.
 */
const RunningRows = (h: Html.H<AppMessage>, model: AppModel, place: Place) =>
  h.div.class("flex flex-col").children(
    (model.jobRuns?.live ?? []).map((run) =>
      Row(h, {
        key: run.id,
        hook: "rail-run",
        href: href(runRoute(run.id)),
        mark: Mark(h, needsAnswer(run) ? "needs-you" : "working"),
        title: h.span
          .class("flex min-w-0 items-baseline gap-2")
          .children(
            h.span.class("min-w-0 truncate-1").children(shownName(run.job)),
            MachineLabel(h, model, run.id),
          ),
        titleText: `${shownName(run.job)} #${run.n}`,
        second: waitReason(run) ?? run.step ?? "starting",
        secondTone: needsAnswer(run) ? "accent" : "muted",
        meta: elapsed(Math.max(0, model.now - run.started_at)),
        here: place.kind === "run" && place.id === run.id,
        gutter: true,
      }),
    ),
  )

/** Search, the palette, as ⌘K: beside New in the sidebar's foot. */
const JumpButton = (h: Html.H<AppMessage>, model: AppModel, strip = false) =>
  Tip(h, {
    id: "jump",
    shown: model.tip,
    onOpen: AppMessage.OpenedTip({ id: "jump" }),
    onClose: AppMessage.ClosedTip({ id: "jump" }),
    align: strip ? "start" : "end",
    trigger: (tooltip) =>
      tooltip
        .trigger(h.button.class("jump", buttonClass("icon")))
        .attr("type", "button")
        .attr("aria-label", withKey("Jump to", "palette"))
        .attr("aria-keyshortcuts", ariaKeys("palette"))
        .on("click", AppMessage.OpenedPalette())
        .children(Icon(h, "search")),
    content:
      keyLabel("palette") === ""
        ? ["Jump to"]
        : ["Jump to · ", h.kbd.children(keyLabel("palette"))],
  })

/** On Settings, the gear returns to the page it was opened from. */
const SettingsLink = (h: Html.H<AppMessage>, model: AppModel, place: Place) => {
  const here = place.kind === "settings"
  const label = here ? "Close Settings" : "Settings"
  return h.a
    .class("rail-settings", buttonClass("icon"), here && "row-here bg-here text-strong")
    .attr("href", href(here ? (model.beforeSettings ?? nowRoute) : settingsRoute()))
    .attr("aria-label", label)
    .attr("title", label)
    .attr("aria-current", here ? "page" : undefined)
    .children(Icon(h, "gear"))
}

/** A section of the rail: its head, and its body unless it is folded. */
const railSection = (
  h: Html.H<AppMessage>,
  model: AppModel,
  name: string,
  head: View.Input<AppMessage, never>,
  body: View.Input<AppMessage, never>,
  /** Done: pushed to the foot of the list, flush with it when folded. */
  atFoot = false,
) => {
  const folded = model.folded[name.toLowerCase()] === true
  const plate = atFoot ? h.section.ref(doneSection) : h.section
  return plate
    .class(
      "rail-section bg-plate-deep pt-1",
      folded && atFoot ? "pb-0" : "pb-2",
      atFoot && "mt-auto",
    )
    .attr("aria-label", name)
    .children(head, folded ? false : body)
}

/** The archived ones of a section, under a fold of their own that starts closed. */
const ArchivedChats = (
  h: Html.H<AppMessage>,
  model: AppModel,
  section: string,
  chats: ReadonlyArray<Chat>,
  place: Place,
) => {
  if (chats.length === 0) return false
  // A section is open unless folded, so what is kept of this one says it is open.
  const open = model.folded[section] === true
  return h.div.class("flex flex-col").children(
    h.button
      .class(
        "claude-archived mx-row flex min-h-row cursor-pointer items-center gap-2 rounded-control pl-8 text-12 text-muted hover:text-strong",
      )
      .attr("type", "button")
      .attr("aria-expanded", open ? "true" : "false")
      .on("click", AppMessage.ToggledRailSection({ section }))
      .children(
        `Archived ${chats.length}`,
        h.span
          .class("grid place-items-center transition-transform", open && "rotate-90")
          .attr("aria-hidden", "true")
          .children(Icon(h, "chevron", { small: true })),
      ),
    open && ChatRows(h, model, chats, place),
  )
}

/** Duet's channels or Claude's projects, under Claude: a fold of their own, the pinned gone up. */
const ClaudeGroup = (
  h: Html.H<AppMessage>,
  model: AppModel,
  place: Place,
  name: "Duet" | "Projects",
  kind: Chat["kind"],
) => {
  const chats = model.claudeChats.filter(
    (one) => one.kind === kind && !model.pins.includes(chatPin(one.id)),
  )
  if (chats.length === 0) return false
  const id = name === "Duet" ? "duet" : "projects"
  const open = model.folded[id] !== true
  const live = chats.filter((one) => !one.archived)
  return railSection(
    h,
    model,
    name,
    SectionHead(
      h,
      model,
      id,
      name,
      live.length,
      h.a
        .class(
          "claude-open grid size-control flex-none place-items-center rounded-control text-muted no-underline hover:text-strong",
          // Shown as the grip is: on hover or focus, and always where there is no hover.
          "opacity-0 group-hover/row:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100 max-md:opacity-100",
        )
        .attr("href", `https://claude.ai/${id === "duet" ? "duet" : "code/projects/browse"}`)
        .attr("target", "_blank")
        .attr("rel", "noreferrer")
        .attr("title", `Open ${name} in claude.ai`)
        .attr("aria-label", `Open ${name} in claude.ai`)
        .children(Icon(h, "external", { small: true })),
    ),
    h.div.class("flex flex-col gap-1").children(
      open &&
        ChatRows(
          h,
          model,
          live.filter(
            (one) =>
              kind !== "duet" || !model.claudeGroups.some((g) => g.channels.includes(one.id)),
          ),
          place,
        ),
      // His own groups of channels, after those in none, as claude.ai lists them.
      open &&
        kind === "duet" &&
        h.div.class("flex flex-col").children(
          ...model.claudeGroups.flatMap((group) => {
            // Pinned, it has gone up there.
            if (model.pins.includes(groupPin(group.id))) return []
            const of = live.filter((one) => group.channels.includes(one.id))
            return of.length === 0 ? [] : [ChatGroup(h, model, group.name, of, place)]
          }),
        ),
      open &&
        ArchivedChats(
          h,
          model,
          `${id}-archived`,
          chats.filter((one) => one.archived),
          place,
        ),
    ),
  )
}

/** A group of Duet channels under its own fold, its menu to rename or undo it. */
const ChatGroup = (
  h: Html.H<AppMessage>,
  model: AppModel,
  name: string,
  chats: ReadonlyArray<Chat>,
  place: Place,
  /** In Pinned: how it moves there. */
  pin?: PinRow & { readonly key: string },
) => {
  const section = `chatgroup:${name}`
  const open = model.folded[section] !== true
  const head = h.button
    .class(
      "claude-chatgroup flex min-h-row min-w-0 flex-1 cursor-pointer items-center gap-1 rounded-control text-13 text-ink hover:bg-hover",
      pin === undefined ? "mx-row pl-8" : "mr-row px-2",
    )
    .attr("type", "button")
    .attr("aria-expanded", open ? "true" : "false")
    .on("click", AppMessage.ToggledRailSection({ section }))
    .on("contextmenu", ({ x, y }) => AppMessage.OpenedMenu({ target: section, x, y }), {
      preventDefault: true,
    })
    .children(
      h.span
        .class("grid place-items-center text-muted")
        .children(Icon(h, "folder", { small: true })),
      h.span.class("min-w-0 truncate-1").children(name),
      h.span
        .class("grid flex-none place-items-center transition-transform", open && "rotate-90")
        .attr("aria-hidden", "true")
        .children(Icon(h, "chevron", { small: true })),
      // Closed, it still says something inside is unread.
      !open && chats.some((one) => one.unread) && unreadDot(h),
    )
  return h.div
    .key(section)
    .class("flex flex-col")
    .children(
      pin === undefined
        ? head
        : h.div
            .ref(sectionHeadRef.at(pin.key))
            .class("group/row flex items-center", pin.movable.lifted === true && "opacity-50")
            .children(pin.grip, head.on("pointerdown", pin.press)),
      open &&
        h.div.class("claude-grouped flex flex-col pl-4").children(ChatRows(h, model, chats, place)),
    )
}

/** One chat's row; in Pinned it says whether it is a channel or a project. */
const ChatRow = (
  h: Html.H<AppMessage>,
  model: AppModel,
  chat: Chat,
  place: Place,
  pin?: PinRow,
) => {
  const here = place.kind === "claude" && place.chat === chat.id
  const target = `chat:${chat.id}`
  const title = pin && isClaude(chat) ? "Claude Duet" : chat.name
  const row = Row(h, {
    key: chat.id,
    href: href(claudeRoute(chat.id)),
    mark: chatMark(h, chat),
    title: h.span.class("flex min-w-0 items-center gap-2").children(
      h.span.class("min-w-0 truncate-1").children(title),
      pin &&
        // Claude Duet says what it is by its name and mark.
        !isClaude(chat) &&
        h.span
          .class("claude-kind flex-none text-11 text-muted")
          .attr("role", "img")
          .attr("title", chat.kind === "duet" ? "Duet channel" : "Claude project")
          .attr("aria-label", chat.kind === "duet" ? "Duet channel" : "Claude project")
          .children(chat.kind === "duet" ? "#" : Icon(h, "folder", { small: true })),
    ),
    titleText: title,
    titleTone: chat.unread ? "strong" : chat.archived ? "muted" : "ink",
    meta: chat.busy !== "" ? stateMark(h, chat.busy) : chat.unread ? unreadDot(h) : undefined,
    actions: [More(h, title, target)],
    gutter: pin ? { fold: pin.grip } : true,
    here,
    hook: cx("row-claude", here && "row-here", pin && "row-pinned"),
    context: contextOf(target),
    ...(pin ? { movable: pin.movable } : {}),
  })
  return pin ? row.on("pointerdown", pin.press) : row
}

const ChatRows = (
  h: Html.H<AppMessage>,
  model: AppModel,
  chats: ReadonlyArray<Chat>,
  place: Place,
) =>
  List(
    h,
    { hook: "rows", label: "Claude chats" },
    ...chats.map((chat) => ChatRow(h, model, chat, place)),
  )

/** What is pinned, the agents, the bots and the terminals: of every machine, where there are several. */
const WorkSections = (h: Html.H<AppMessage>, model: AppModel, place: Place) => {
  const pinned = pinnedRows(model)
  // Each section counts what it lists: what is pinned has left it for Pinned.
  const unpinned = <A>(items: ReadonlyArray<A>, key: (a: A) => string) =>
    items.filter((one) => !model.pins.includes(key(one)))
  const bots = unpinned(model.world.bots, (bot) => botPin(bot.name))
  const running = unpinned(runningAgents(model.world), (one) => one.address)
  const plain = unpinned(shells(model.world), (one) => one.address)
  const section = (
    name: string,
    head: View.Input<AppMessage, never>,
    body: View.Input<AppMessage, never>,
  ) => railSection(h, model, name, head, body)
  const first = [
    pinned.length > 0 &&
      section(
        "Pinned",
        SectionHead(h, model, "pinned", "Pinned", pinned.length),
        PinnedRows(h, model, place),
      ),
  ]
  const movable: Record<SectionKey, View.Input<AppMessage, never>> = {
    agents:
      (running.length > 0 || offers("GET fleet")) &&
      section(
        "Agents",
        SectionHead(
          h,
          model,
          "agents",
          "Agents",
          model.world.fleetLoaded ? running.length : undefined,
          // Creation stays in the footer; the heading keeps only the order, while there
          // are rows to order.
          [model.folded.agents !== true && AgentOrderToggle(h, model)],
        ),
        h.div.class("flex flex-col gap-1").children(AgentGroups(h, model, place)),
      ),
    bots:
      (bots.length > 0 || offers("POST bots")) &&
      section(
        "Bots",
        SectionHead(h, model, "bots", "Bots", model.world.botsLoaded ? bots.length : undefined),
        BotRows(h, model, place),
      ),
    duet: ClaudeGroup(h, model, place, "Duet", "duet"),
    projects: ClaudeGroup(h, model, place, "Projects", "project"),
    terminals:
      plain.length > 0 &&
      section(
        "Terminals",
        SectionHead(
          h,
          model,
          "terminals",
          "Terminals",
          model.world.fleetLoaded ? plain.length : undefined,
        ),
        h.div
          .class("flex flex-col gap-1")
          .children(AgentGroups(h, model, place, "rail", "terminals")),
      ),
  }
  return [...first, ...sectionOrderOf(model.sectionOrder).map((key) => movable[key])]
}

export const Rail = (h: Html.H<AppMessage>, model: AppModel, place: Place) => {
  const all = together(model)
  return (
    h.nav
      .class(
        "rail ground relative isolate flex h-full w-rail flex-none flex-col border-r border-line bg-plate-deep max-md:hidden",
      )
      .attr("aria-label", "Throne")
      .attr("data-front", model.world.front?.id)
      // While a pinned row is dragged no row it passes over lights (app.css).
      .attr("data-dragging", model.pinDrag?.active === true ? "" : undefined)
      .children(
        SideWater(h),
        h.div.class("rail-band flex flex-none flex-col bg-plate-deep").children(
          h.div.class("rail-top flex h-bar items-center gap-2 pl-4 pr-2").children(
            // The wordmark is Now's link, throne's home.
            h.a
              .class(
                "wordmark rail-now font-display text-18 font-bold uppercase tracking-label text-strong no-underline",
              )
              .attr("href", href(nowRoute))
              .attr("aria-label", "Now")
              .attr("title", withKey("Now", "now"))
              .attr("aria-keyshortcuts", ariaKeys("now"))
              .attr("aria-current", place.kind === "now" ? "page" : undefined)
              .children("Throne"),
            InboxButton(h, model),
          ),
          Places(h, model, place),
        ),
        h.div
          .class("rail-scroll flex min-h-0 flex-1 flex-col overflow-y-auto overflow-x-hidden")
          .onMount(ClipUnderHeads())
          .children(
            ...WorkSections(h, all, place),
            MachineNotes(h, model),
            h.div
              .class("rail-foot-sections mt-auto flex flex-col")
              .children(
                (all.jobRuns?.live.length ?? 0) > 0 &&
                  railSection(
                    h,
                    all,
                    "Running",
                    SectionHead(h, all, "running", "Running", all.jobRuns?.live.length ?? 0),
                    RunningRows(h, all, place),
                  ),
                doneItems(all.world).length > 0 &&
                  railSection(
                    h,
                    all,
                    "Done",
                    SectionHead(h, all, "done", "Done", doneItems(all.world).length),
                    DoneRows(h, all, "rail", place),
                    true,
                  ),
              ),
          ),
        h.div
          .class("rail-foot flex h-footer flex-none items-center gap-2 bg-plate-deep px-2")
          .children(
            // The rail's fold, first in its foot; folded, it is the strip's last icon.
            RailToggle(h, true),
            SettingsLink(h, model, place),
            h.span.class("flex-1").attr("aria-hidden", "true"),
            JumpButton(h, model),
            NewMenuButton(h, model.tip, "rail"),
          ),
      )
  )
}

/** The keyboard shortcuts, beside the appearance in the rail's foot; ? and ⌘? open them too. */
export const KeysButton = (h: Html.H<AppMessage>, model: AppModel) =>
  Tip(h, {
    id: "keys",
    shown: model.tip,
    onOpen: AppMessage.OpenedTip({ id: "keys" }),
    onClose: AppMessage.ClosedTip({ id: "keys" }),
    trigger: (tooltip) =>
      tooltip
        .trigger(h.button.class("icon keys-button", buttonClass("icon")))
        .attr("type", "button")
        .attr("aria-label", withKey("Keyboard shortcuts", "help"))
        .attr("aria-keyshortcuts", ariaKeys("help"))
        .on("click", AppMessage.OpenedHelp())
        .children(Icon(h, "keys")),
    content:
      keyLabel("help") === ""
        ? ["Keyboard shortcuts"]
        : ["Keyboard shortcuts · ", h.kbd.children(keyLabel("help"))],
  })

/** What a pinned one's mark says in the strip: only what wants a look, so a calm strip stays calm. */
const loudMarks: ReadonlyArray<string> = ["needs-you", "working", "starting", "error"]

/**
 * A pinned one in the strip (and in Now's phone bar): its face in a 32px square, a bot's picture or an
 * agent's initial on a tile (a terminal's prompt glyph), with its mark at the
 * corner while it works, asks or fails. Its name is the tip.
 */
export const StripPin = (
  h: Html.H<AppMessage>,
  model: AppModel,
  one: PinnedRow,
  place: Place,
  /** Which strip it sits in: both are drawn at once (CSS shows one), so each tip needs its own id. */
  where: "rail" | "now" = "rail",
) => {
  if (one.kind === "library") return StripLibraryPin(h, model, one.pin, place, where)
  if (one.kind === "chatgroup") {
    const first = one.chats[0]
    return h.a
      .key(one.key)
      .class(
        "strip-pin relative grid size-8 flex-none place-items-center rounded-control text-muted no-underline hover:bg-hover",
      )
      .attr("href", href(claudeRoute(first?.id)))
      .attr("title", one.group.name)
      .attr("aria-label", one.group.name)
      .children(Icon(h, "folder"))
  }
  if (one.kind === "chat") {
    const name = isClaude(one.chat) ? "Claude Duet" : one.chat.name
    const here = place.kind === "claude" && place.chat === one.chat.id
    return h.a
      .key(one.key)
      .class(
        "strip-pin relative grid size-8 flex-none place-items-center rounded-control no-underline",
        here ? "row-here bg-here" : "hover:bg-hover",
      )
      .attr("href", href(claudeRoute(one.chat.id)))
      .attr("title", `${name} · ${one.chat.kind === "duet" ? "Duet channel" : "Claude project"}`)
      .attr("aria-label", name)
      .attr("aria-current", here ? "page" : undefined)
      .children(chatMark(h, one.chat))
  }
  const tip = `${where === "rail" ? "" : `${where}-`}pin:${one.key}`
  const label = one.kind === "bot" ? one.bot.name : rowTitleOf(one.terminal)
  const kind =
    one.kind === "bot"
      ? botState(model.world, one.bot)
      : isTerminal(one.terminal)
        ? "terminal"
        : markOf(one.terminal, model.seen)
  const here =
    one.kind === "bot"
      ? place.kind === "bot" && place.name === one.bot.name
      : place.kind === "agent" && place.id === idOf(one.terminal)
  const face =
    one.kind === "bot"
      ? h.span
          .class("grid place-items-center", kind === "stopped" && "opacity-50 grayscale")
          .children(
            BotPicture(h, one.bot.name, {
              rev: model.pictureRev[one.bot.name] ?? 0,
              size: "head",
            }),
          )
      : h.span
          .class(
            "grid size-6 place-items-center rounded-control border border-line bg-fill font-label text-11 font-bold uppercase text-strong",
          )
          .attr("aria-hidden", "true")
          .children(isTerminal(one.terminal) ? Icon(h, "prompt") : label.slice(0, 1))
  return Tip(h, {
    id: tip,
    shown: model.tip,
    onOpen: AppMessage.OpenedTip({ id: tip }),
    onClose: AppMessage.ClosedTip({ id: tip }),
    align: "start",
    trigger: (tooltip) =>
      tooltip
        .trigger(
          h.a.class(
            "strip-pin relative grid size-8 flex-none place-items-center rounded-control no-underline",
            here ? "row-here bg-here" : "hover:bg-hover",
          ),
        )
        .attr(
          "href",
          href(one.kind === "bot" ? botRoute(one.bot.name) : agentRoute(idOf(one.terminal))),
        )
        .attr("aria-label", label)
        .attr("aria-current", here ? "page" : undefined)
        .children(
          face,
          loudMarks.includes(kind) &&
            h.span.class("strip-pin-mark absolute right-0 top-0 grid").children(Mark(h, kind)),
        ),
    content: label,
  })
}

/** A doc or page pinned in the Library, in the same strips: its kind's icon on a tile. */
const StripLibraryPin = (
  h: Html.H<AppMessage>,
  model: AppModel,
  pin: LibraryPin,
  place: Place,
  where: "rail" | "now" = "rail",
) => {
  const tip = `${where === "rail" ? "" : `${where}-`}pin:library:${libraryPinKey(pin)}`
  const here = libraryPinHere(pin, place)
  return Tip(h, {
    id: tip,
    shown: model.tip,
    onOpen: AppMessage.OpenedTip({ id: tip }),
    onClose: AppMessage.ClosedTip({ id: tip }),
    align: "start",
    trigger: (tooltip) =>
      tooltip
        .trigger(
          h.a.class(
            "strip-pin relative grid size-8 flex-none place-items-center rounded-control no-underline",
            here ? "row-here bg-here" : "hover:bg-hover",
          ),
        )
        .attr("href", href(libraryPinRoute(pin)))
        .attr("aria-label", pin.title)
        .attr("aria-current", here ? "page" : undefined)
        .children(
          h.span
            .class(
              "grid size-6 place-items-center rounded-control border border-line bg-fill text-strong",
            )
            .attr("aria-hidden", "true")
            .children(Icon(h, libraryIcon(pin), { small: true })),
        ),
    content: pin.title,
  })
}

/**
 * The folded rail's Agents (plain terminals under them) and Bots, each there
 * while it lists anything.
 */
const StripWork = (h: Html.H<AppMessage>, model: AppModel, place: Place) => {
  const terminal = (one: Terminal, mark: MarkKind) => ({
    id: one.address,
    href: href(agentRoute(idOf(one))),
    label: rowTitleOf(one),
    mark,
    here: place.kind === "agent" && place.id === idOf(one),
    peek: `agent:${idOf(one)}`,
  })
  const agents = runningAgents(model.world).map((one) => terminal(one, markOf(one, model.seen)))
  const plain = shells(model.world).map((one) => terminal(one, "terminal"))
  const bots = model.world.bots.map((bot) => ({
    id: bot.name,
    href: href(botRoute(bot.name)),
    label: bot.name,
    mark: botState(model.world, bot),
    here: place.kind === "bot" && place.name === bot.name,
    peek: `bot:${bot.name}`,
  }))
  const asking = (items: ReadonlyArray<{ readonly mark: MarkKind }>) =>
    items.some((item) => item.mark === "needs-you") ? ("needs-you" as const) : undefined
  // In the fleet's order, not by priority: a row must not move under the pointer.
  // A menu left with nothing keeps its icon while open, so it can close.
  const label = (name: string, mark: string | undefined) =>
    mark === undefined ? name : `${name}, needs you`
  return [
    (agents.length + plain.length > 0 || model.tip === "strip:agents") &&
      StripMenu(
        h,
        model,
        "agents",
        label("Agents", asking(agents)),
        // As on a phone's Agents tab.
        "terminal",
        [
          { heading: "Agents", items: agents },
          { heading: "Terminals", items: plain },
        ],
        asking(agents),
      ),
    (bots.length > 0 || model.tip === "strip:bots") &&
      StripMenu(
        h,
        model,
        "bots",
        label("Bots", asking(bots)),
        "bots",
        [{ items: bots }],
        asking(bots),
      ),
  ]
}

/**
 * The folded rail's places behind one icon: the Library, Connections and Jobs, and the
 * runs going or waiting. Its mark is for a failed or waiting run.
 */
const StripPlaces = (h: Html.H<AppMessage>, model: AppModel, place: Place) => {
  const jobs = jobsMark(together(model))
  const library = place.kind === "docs" || place.kind === "doc" || place.kind === "page"
  const places = [
    // In the Library it returns to the page it was opened from, as the gear does.
    {
      id: "library",
      href: href(library ? (model.beforeLibrary ?? nowRoute) : docsRoute),
      label: library ? "Close the Library" : "Library",
      icon: "library" as const,
      here: library,
    },
    ...(model.claudeChats.length > 0
      ? [
          {
            id: "claude",
            href: href(claudeRoute()),
            label: "Claude",
            icon: "chat" as const,
            here: place.kind === "claude",
          },
        ]
      : []),
    ...(hasConnections()
      ? [
          {
            id: "connections",
            href: href(connectionsRoute()),
            label: "Connections",
            icon: "connections" as const,
            here: place.kind === "connections",
            ...(model.appsWaiting > 0
              ? { count: { n: model.appsWaiting, tone: "text-warn" } }
              : {}),
          },
        ]
      : []),
    {
      id: "jobs",
      href: href(jobsRoute()),
      label: "Jobs",
      icon: "jobs" as const,
      here: inJobs(place) && place.kind !== "run",
      ...(jobs.count > 0
        ? { count: { n: jobs.count, tone: jobs.failed ? "text-bad" : "text-warn" } }
        : {}),
    },
  ]
  const running = (together(model).jobRuns?.live ?? []).map((run) => ({
    id: run.id,
    href: href(runRoute(run.id)),
    label: `${shownName(run.job)} #${run.n}`,
    mark: needsAnswer(run) ? ("needs-you" as const) : ("working" as const),
    here: place.kind === "run" && place.id === run.id,
  }))
  return StripMenu(
    h,
    model,
    "places",
    [
      "Places",
      jobs.count > 0 && `${jobs.count} failed or waiting`,
      model.appsWaiting > 0 && appsNeed(model),
    ]
      .filter(Boolean)
      .join(", "),
    "more",
    [{ items: places }, { heading: "Running", items: running, scroll: "Nothing running" }],
    jobs.failed ? "error" : jobs.count > 0 || model.appsWaiting > 0 ? "needs-you" : undefined,
    library || inJobs(place) || place.kind === "connections",
  )
}

/** A rule between the folded rail's groups. */
const StripRule = (h: Html.H<AppMessage>) =>
  h.span.class("strip-rule w-4 flex-none border-t border-line").attr("aria-hidden", "true")

/** The folded rail keeps Now and the Inbox, then the pins, Agents and Bots, then the places,
 * Search, Settings, creation actions and the toggle. */
export const RailStrip = (h: Html.H<AppMessage>, model: AppModel, place: Place) => {
  const needs = needsCount(model.world)
  const all = together(model)
  const pinned = pinnedRows(all)
  return h.nav
    .class(
      "rail-strip ground relative isolate flex h-full flex-none flex-col items-center gap-2 border-r border-line bg-plate-deep p-2 max-md:hidden",
    )
    .attr("aria-label", "Throne")
    .children(
      SideWater(h),
      NowLink(h, needs, place.kind === "now"),
      InboxButton(h, model, true),
      StripRule(h),
      pinned.length > 0 &&
        h.div
          .class(
            "strip-pins flex min-h-0 flex-col items-center gap-1 overflow-y-auto overflow-x-hidden",
          )
          .attr("aria-label", "Pinned")
          .children(...pinned.map((one) => StripPin(h, all, one, place))),
      ...StripWork(h, all, place),
      StripRule(h),
      StripPlaces(h, model, place),
      h.span.class("strip-fill flex-1"),
      NewMenuButton(h, model.tip, "strip"),
      JumpButton(h, model, true),
      SettingsLink(h, model, place),
      RailToggle(h, false),
    )
}

/**
 * Below 860px: Now, Bots, Agents, the Library, Jobs and Settings along the
 * bottom, 56px, on every page, so any page can reach the others.
 */
export const TabBar = (h: Html.H<AppMessage>, model: AppModel, place: Place) => {
  const needs = needsCount(model.world)
  const { world } = together(model)
  const botsNeed = world.bots.filter((bot) => botState(world, bot) === "needs-you").length
  const hasBots = world.bots.length > 0 || offers("POST bots")
  const hasAgents = ownAgents(world).length > 0 || offers("GET fleet")
  const agentsNeed = ownAgents(world).filter((t) => attention(t) === "needs-you").length
  const tab = (to: string, label: string, icon: IconName, on: boolean, count: number) =>
    h.a
      .class(
        "tabbar-tab flex min-h-touch-2 min-w-0 flex-col items-center justify-center text-11 font-medium no-underline",
        on ? "tabbar-tab-on text-strong" : "text-muted hover:text-strong",
      )
      .attr("href", to)
      .attr("aria-current", on ? "page" : undefined)
      .attr("aria-label", count > 0 ? `${label}, ${count} need you` : label)
      .children(
        h.span
          .class("tabbar-icon relative")
          .children(
            Icon(h, icon),
            count > 0 && Badge(h, count > 99 ? "99+" : String(count), "accent", "tabbar-count"),
          ),
        h.span.class("tabbar-label max-w-full truncate-1").children(label),
      )
  return h.nav
    .class("tabbar hidden flex-none items-stretch border-t border-faint bg-plate-deep max-md:flex")
    .attr("aria-label", "Sections")
    .style({
      paddingInline: "env(safe-area-inset-bottom)",
    })
    .children(
      h.div
        .class("tabbar-tabs relative isolate grid min-w-0 flex-1 grid-flow-col auto-cols-fr")
        .style({
          "--tabs": String(
            4 + Number(hasBots) + Number(hasAgents) + Number(model.claudeChats.length > 0),
          ),
        })
        .children(
          tab(href(nowRoute), "Now", "now", place.kind === "now", needs),
          hasBots &&
            tab(
              href(botsRoute),
              "Bots",
              "bots",
              place.kind === "bots" || place.kind === "bot",
              botsNeed,
            ),
          hasAgents &&
            tab(
              href(agentsRoute),
              "Agents",
              "terminal",
              place.kind === "agents" || place.kind === "agent" || place.kind === "parked",
              agentsNeed,
            ),
          tab(
            href(docsRoute),
            "Library",
            "library",
            place.kind === "doc" || place.kind === "docs" || place.kind === "page",
            0,
          ),
          model.claudeChats.length > 0 &&
            tab(href(claudeRoute()), "Claude", "chat", place.kind === "claude", 0),
          tab(href(jobsRoute()), "Jobs", "jobs", inJobs(place), jobsMark(together(model)).count),
          tab(
            href(settingsRoute()),
            "Settings",
            "gear",
            // Connections is a row of Settings on a phone.
            place.kind === "settings" || place.kind === "connections",
            model.appsWaiting,
          ),
        ),
    )
}
