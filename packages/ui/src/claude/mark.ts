// A channel's or project's mark: Claude's own icon and colour for it, in throne's drawing.
import type { Html } from "effect/ui/html"
import { Icon, type IconName } from "../icons.ts"
import type { Chat } from "./client.ts"

/** By Claude's names, a Duet channel's without their `Aibo2_`. */
const glyphs: Readonly<Record<string, IconName>> = {
  checklist: "chat-check",
  email: "chat-mail",
  edit: "chat-edit",
  plane: "chat-plane",
  chart: "chat-chart",
  Chart: "chat-chart",
  ChartLine: "chat-chart",
  people: "chat-people",
  Users: "chat-people",
  codeWindow: "chat-code",
  home: "chat-home",
  Home: "chat-home",
  megaphone: "chat-megaphone",
  TextHighlight: "chat-note",
  Star: "chat-star",
  Globe: "chat-globe",
  Image: "chat-image",
  Atom: "chat-atom",
  Orbit: "chat-orbit",
  Keyboard: "chat-keyboard",
  Ticket: "chat-ticket",
}

/** The main Duet channel: Claude itself. */
/** A chat's own page in claude.ai: a Duet channel's is not a project's. */
export const claudeUrl = (id: string, kind: "duet" | "project" | undefined): string =>
  `https://claude.ai/${kind === "duet" ? "duet" : "code/project"}/${id}`

export const isClaude = (chat: Pick<Chat, "kind" | "name">) =>
  chat.kind === "duet" && chat.name === "Claude"

export const chatMark = <M>(
  h: Html.H<M>,
  chat: Pick<Chat, "icon" | "color" | "archived" | "kind" | "name">,
) =>
  h.span
    .class("claude-mark grid place-items-center [&_svg]:size-3.5")
    .attr("data-tint", chat.archived || isClaude(chat) ? undefined : chat.color || undefined)
    .attr("aria-hidden", "true")
    .children(
      Icon(h, isClaude(chat) ? "claude" : (glyphs[chat.icon.replace(/^Aibo2_/, "")] ?? "chat")),
    )

/** The dot of one with something unread. */
export const unreadDot = <M>(h: Html.H<M>) =>
  h.span
    .class("claude-unread inline-block size-2 flex-none rounded-full")
    .attr("aria-label", "unread")
