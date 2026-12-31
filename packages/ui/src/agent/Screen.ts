import type { Html } from "effect/ui/html"
import type { Terminal } from "@throne/protocol"
import { touchKeyboard } from "../domain/sendKey.ts"
import { toSent } from "../domain/mentions.ts"
import { xtermTheme } from "../domain/themes.ts"
import { botOf, idOf } from "../domain/fleet.ts"
import { AppMessage } from "../messages.ts"
import {
  activeTheme,
  type AppModel,
  chatOnly,
  draftOf,
  hasClaudeSession,
  mentionsOf,
} from "../model.ts"
import { TerminalPane } from "../terminal/TerminalPane.ts"
import { TouchDock } from "../terminal/TouchDock.ts"

/**
 * A terminal on the page: xterm over its attach stream, taken over at this
 * pane's size and painted in the theme. Keyed by address, so a pane that
 * moves keeps its terminal. The box is a flex child with no minimum, so the
 * fit only ever shrinks to it. On a phone its keys and a text field are under it.
 */
export const Screen = (h: Html.H<AppMessage>, model: AppModel, terminal: Terminal) =>
  h.div.class("term flex min-h-0 min-w-0 flex-1 cursor-text flex-col bg-stage").children(
    TerminalPane(h, {
      key: terminal.address,
      props: {
        address: terminal.address,
        watching: false,
        cols: terminal.cols,
        rows: terminal.rows,
        painting: xtermTheme(activeTheme(model), model.appearance.text),
        program: terminal.program,
      },
    }),
    model.narrow && touchKeyboard() && Dock(h, model, terminal),
  )

const Dock = (h: Html.H<AppMessage>, model: AppModel, terminal: Terminal) => {
  // Where it has a Chat, both fields hold the one draft.
  const chats = !chatOnly() && (botOf(terminal) !== null || hasClaudeSession(terminal))
  const key = chats ? `chat:${idOf(terminal)}` : `term:${terminal.address}`
  const draft = draftOf(model, key)
  return TouchDock(h, {
    key: `dock-${terminal.address}`,
    props: {
      address: terminal.address,
      title: terminal.title,
      draft,
      text: toSent(draft, mentionsOf(model, key)),
      blocked: terminal.status?.state === "blocked",
      files: chats
        ? (model.chatFiles[idOf(terminal)] ?? []).filter((one) => one.state !== "failed").length
        : 0,
      // A shell has no status of its own, and no dialog.
      by: chats ? "caller" : terminal.status === null ? "stream" : "throne",
    },
    onEmit: {
      Edited: ({ value }) => AppMessage.UpdatedDraft({ key, value }),
      Sent: () => AppMessage.SentChat({ id: idOf(terminal), typed: true }),
      Took: () => AppMessage.TookDraft({ key }),
    },
  })
}
