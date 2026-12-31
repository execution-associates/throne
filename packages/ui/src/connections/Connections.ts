// Connections: what throne's agents, bots and jobs reach the outside with. Apps (the MCP servers
// behind throne's gateway, and what throne itself connects to), Secrets (with the vaults that they
// are read from), Access (who gets which app and skill) and Skills.
import type { Html } from "effect/ui/html"
import { isTerminal, ownAgents } from "../domain/fleet.ts"
import { ClientsPanel } from "../gateway/ClientsPanel.ts"
import { GrantEditor } from "../gateway/Grants.ts"
import { Servers } from "../gateway/Servers.ts"
import { GatewaySkills } from "../gateway/Skills.ts"
import { Icon } from "../icons.ts"
import { bodyClass, pageClass } from "../jobs/parts.ts"
import { agentsInTerminals, noMachine } from "../machines/machines.ts"
import { AppMessage } from "../messages.ts"
import type { AppModel } from "../model.ts"
import {
  type BuiltIn,
  ConnectionsTab,
  connectionsRoute,
  href,
  type Place,
  settingsRoute,
} from "../routes.ts"
import { AgentSecretsPanel } from "../settings/AgentSecretsPanel.ts"
import { SharedPanel } from "../share/SharedPages.ts"
import { OwnChromePanel } from "../settings/OwnChromePanel.ts"
import { BrowserPanel } from "../settings/BrowserPanel.ts"
import { CalendarPanel } from "../settings/CalendarPanel.ts"
import { CloudflarePanel } from "../settings/CloudflarePanel.ts"
import { LinkedVaultsPanel } from "../settings/LinkedVaultsPanel.ts"
import { hasRow } from "../settings/rows.ts"
import { Empty } from "../settings/parts.ts"
import { onEmit } from "../settings/Settings.ts"
import { Bar } from "../ui.ts"
import { Intro, Panel, PanelStack } from "../ui/Panel.ts"
import { Segmented } from "../ui/Segmented.ts"

type At = Extract<Place, { kind: "connections" }>

const words: Record<ConnectionsTab, string> = {
  apps: "Apps",
  secrets: "Secrets",
  access: "Access",
  skills: "Skills",
}
const rowOf = { apps: "gateway", secrets: "secrets", access: "access", skills: "skills" } as const

const Tabs = <M>(h: Html.H<M>, at: At) => {
  const on = at.tab === "gateway" || at.tab === "throne" ? "apps" : at.tab
  return Segmented(h, {
    label: "Connections",
    hook: "connections-tabs",
    items: ConnectionsTab.literals
      .filter((tab) => tab === "apps" || hasRow("connections", rowOf[tab]))
      .map((tab) => ({ label: words[tab], on: tab === on, href: href(connectionsRoute(tab)) })),
  })
}

const BackToApps = <M>(h: Html.H<M>) =>
  h.a
    .class(
      "connections-back inline-flex items-center gap-1 self-start text-13 text-muted no-underline hover:text-strong",
    )
    .attr("href", href(connectionsRoute()))
    .children(Icon(h, "left", { small: true }), "Apps")

const Own = (h: Html.H<AppMessage>, model: AppModel, row: BuiltIn) =>
  !hasRow("connections", row)
    ? Panel(h, { title: "Connections" }, Empty(h, "Not available on this throne."))
    : row === "browser"
      ? BrowserPanel(h, { props: {} })
      : row === "shared-pages"
        ? SharedPanel(h, { props: {} })
        : row === "own-chrome"
          ? OwnChromePanel(h, { props: {} })
          : row === "calendar"
            ? CalendarPanel(h, { props: { now: model.now }, onEmit })
            : CloudflarePanel(h, { props: {}, onEmit })

const Body = (h: Html.H<AppMessage>, model: AppModel, at: At) => {
  const world = model.world
  /** Every bot and agent, by the name that the gateway has for it. */
  const principals = [
    ...world.bots.map((b) => ({ id: `bot:${b.name}`, label: b.name })),
    ...ownAgents(world)
      .filter((t) => !isTerminal(t))
      .map((t) => ({
        id: `agent:${t.address}`,
        label: `${t.name ?? t.title} (${t.address})`,
      })),
  ]
  switch (at.tab) {
    case "apps":
      return Servers(h, {
        props: { at: at.at, principals },
        onEmit: { Left: () => AppMessage.ClickedGo({ route: connectionsRoute() }) },
      })
    case "gateway":
      return PanelStack(h, BackToApps(h), ClientsPanel(h, { props: {} }))
    case "throne":
      return PanelStack(h, BackToApps(h), Own(h, model, at.at))
    case "secrets":
      return PanelStack(
        h,
        hasRow("connections", "vaults") && LinkedVaultsPanel(h, { props: {}, onEmit }),
        AgentSecretsPanel(h, {
          // One that a link names is searched for anew each time.
          key: at.at ?? "all",
          props: { machine: agentsInTerminals(), find: at.at ?? "" },
          onEmit,
        }),
      )
    case "access":
      return Panel(
        h,
        {
          title: "Access",
          description: "A tick saves at once. Restart a bot to apply it.",
        },
        Intro(
          h,
          agentsInTerminals()
            ? "Which apps, tools and skills each bot and agent gets. Secrets are not covered: any agent can use any secret."
            : "Which apps, tools and skills each bot and agent gets.",
        ),
        GrantEditor(h, { props: { bot: null, principals, show: "all" } }),
      )
    case "skills":
      return GatewaySkills(h, {
        props: { principals },
        onEmit: { OpenedImage: ({ src }) => AppMessage.OpenedChatImage({ src }) },
      })
  }
}

export const ConnectionsView = (h: Html.H<AppMessage>, model: AppModel, at: At) =>
  h.div.class(pageClass, "connections").children(
    Bar(h, {
      title: "Connections",
      // On a phone Connections is reached from Settings.
      back: model.narrow ? { href: href(settingsRoute()), label: "Settings" } : null,
      // Beside the way back there is no room for them on a phone: they come first in the page.
      controls: model.narrow ? [] : [Tabs(h, at)],
    }),
    h.div.class(bodyClass).children(
      model.narrow && h.div.key("tabs").children(Tabs(h, at)),
      h.div
        // What there is to set is known with the fleet (machines.ts): in the cloud it is drawn anew then.
        .key(`${at.tab}${at.tab === "throne" ? ` ${at.at}` : ""}${noMachine() ? " cloud" : ""}`)
        .class("min-w-0 max-w-page")
        .children(Body(h, model, at)),
    ),
  )
