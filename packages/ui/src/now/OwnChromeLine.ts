// Under a question, and above the box of a chat: that what the person says now also lets the agent act in
// their own Chrome. Throne says it and not the agent, whose question may look harmless. It is there where
// somebody else has said something to the agent since they last let it (cloud/src/agents/turns.ts, `say`);
// the machine marks that on the agent itself, so it comes with the fleet, whichever machine is in front.
//
// The tick goes along with what is sent. Nothing is kept of it: what doesn't say so lets nothing.
import type { Terminal } from "@throne/protocol"
import type { View } from "effect/ui"
import type { Html } from "effect/ui/html"
import type { Ask } from "../domain/chat.ts"
import { botOf } from "../domain/fleet.ts"
import { offMachine } from "../domain/machineId.ts"
import { everyTerminal } from "../domain/others.ts"
import { groupMembers } from "@throne/protocol"
import { noMachine } from "../machines/machines.ts"
import { AppMessage } from "../messages.ts"
import type { AppModel } from "../model.ts"

/** The machine's word for it (cloud/src/agents/agents.ts). */
const othersLabel = "throne.browser.others"
export const opensChrome = (terminal: Terminal | undefined): boolean =>
  terminal?.labels[othersLabel] !== undefined

/** Whose question it is, if that agent or bot is known here. */
const askerIn = (model: AppModel, ask: Ask): Terminal | undefined =>
  everyTerminal(model.world).find(
    (one) => one.live && (ask.agent ? one.address === ask.agent.address : botOf(one) === ask.bot),
  )
/** Whether it was asked in the cloud, where alone this can be. */
const ofCloud = (ask: Ask): boolean => {
  const { machine } = offMachine(ask.id)
  return machine === undefined ? noMachine() : machine.startsWith("c_")
}

/** What the tick stands for: a chat by its agent's id, or a question by the first of its card. */
export const chatTick = (id: string) => `chat:${id}`
const askTick = (asks: ReadonlyArray<Ask>, ask: Ask) =>
  `ask:${groupMembers(asks, ask)[0]?.id ?? ask.id}`

/** Whether what is sent now says that it lets the agent act: the line stands there, with its tick. */
export const letsByChat = (model: AppModel, terminal: Terminal, id: string): boolean =>
  opensChrome(terminal) && model.chromeOff[chatTick(id)] !== true
export const letsByAnswer = (model: AppModel, asks: ReadonlyArray<Ask>, ask: Ask): boolean =>
  opensChrome(askerIn(model, ask)) && model.chromeOff[askTick(asks, ask)] !== true

const Line = (
  h: Html.H<AppMessage>,
  on: boolean,
  key: string,
  words: string,
): View.Content<AppMessage, never> =>
  h.label
    .key("own-chrome-line")
    .class("own-chrome-line flex items-start gap-2 pb-2 text-13 text-strong")
    .children(
      h.input
        .attr("type", "checkbox")
        .class("mt-1 flex-none")
        .checked(on)
        .on("change", () => AppMessage.TurnedOwnChrome({ key, on: !on })),
      h.span.children(words),
    )

export const OwnChromeChatLine = (
  h: Html.H<AppMessage>,
  model: AppModel,
  terminal: Terminal,
  id: string,
) =>
  opensChrome(terminal) &&
  Line(
    h,
    letsByChat(model, terminal, id),
    chatTick(id),
    "This also lets it act in my own Chrome, on the sites I allowed there. Somebody else has written to it meanwhile.",
  )

/** For the whole card: where it holds several questions, the one tick is for all of them. */
export const OwnChromeAskLine = (
  h: Html.H<AppMessage>,
  model: AppModel,
  asks: ReadonlyArray<Ask>,
  ask: Ask,
): View.Content<AppMessage, never> | false => {
  if (!ofCloud(ask)) return false
  const asker = askerIn(model, ask)
  if (asker === undefined)
    return h.p
      .key("own-chrome-line")
      .class("own-chrome-line text-13 text-muted")
      .children(
        "Its agent can't be seen here just now. Your answer doesn't let it act in your own Chrome.",
      )
  return (
    opensChrome(asker) &&
    Line(
      h,
      letsByAnswer(model, asks, ask),
      askTick(asks, ask),
      "If I say yes, it may also act in my own Chrome, on the sites I allowed there.",
    )
  )
}
