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
const chatTick = (terminal: Terminal) => `chat:${terminal.address}`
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

/** What the tick under a question stands for: its card, by the first of its questions. */
const askTick = (asks: ReadonlyArray<Ask>, ask: Ask) =>
  `ask:${groupMembers(asks, ask)[0]?.id ?? ask.id}`

/**
 * What the send of a chat's box says of the person's own Chrome: nothing without the line, else whether
 * the tick is on.
 */
export const letsByChat = (model: AppModel, terminal: Terminal): boolean | undefined =>
  opensChrome(terminal) ? model.chromeOff[chatTick(terminal)] !== true : undefined

/**
 * The same of an answer: `option` is the one that is pressed, null for the person's own words, and left
 * out for a whole card of several. Only an option that the machine marks says yes, so that no press
 * grants what its button doesn't show. Where the asker can't be seen it is a no, as the card says.
 */
export const letsByAnswer = (
  model: AppModel,
  asks: ReadonlyArray<Ask>,
  ask: Ask,
  option?: string | null,
): boolean | undefined => {
  if (!ofCloud(ask)) return undefined
  const asker = askerIn(model, ask)
  if (asker === undefined) return false
  if (!opensChrome(asker)) return undefined
  if (model.chromeOff[askTick(asks, ask)] === true) return false
  if (option === undefined || ask.options.length === 0) return true
  return ask.options.some((one) => one.id === option && one.grants === true)
}

/** What an option's button says beside its own words, while pressing it lets the agent act there. */
export const alsoActs = (
  model: AppModel,
  asks: ReadonlyArray<Ask>,
  ask: Ask,
  option: string,
): string | undefined =>
  letsByAnswer(model, asks, ask, option) === true ? "also acts in my Chrome" : undefined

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

export const OwnChromeChatLine = (h: Html.H<AppMessage>, model: AppModel, terminal: Terminal) =>
  opensChrome(terminal) &&
  Line(
    h,
    letsByChat(model, terminal) === true,
    chatTick(terminal),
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
  const words = groupMembers(asks, ask).every((one) => one.options.length === 0)
  return (
    opensChrome(asker) &&
    Line(
      h,
      letsByAnswer(model, asks, ask) === true,
      askTick(asks, ask),
      words
        ? "My answer also lets it act in my own Chrome, on the sites I allowed there."
        : "An answer marked “also acts in my Chrome” lets it act in my own Chrome, on the sites I allowed there.",
    )
  )
}
