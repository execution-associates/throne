// Under a question, and above the box of a chat: that what the person says now also lets the agent act in
// their own Chrome. Throne says it and not the agent, whose question may look harmless. It is there where
// somebody else has said something to the agent since they last let it (cloud/src/agents/turns.ts, `say`);
// the machine marks that on the agent itself, so it comes with the fleet, whichever machine is in front.
//
// The tick goes along with what is sent. The machine keeps nothing of it beforehand: what doesn't say
// so lets nothing. Under a question it starts on. Above a chat's box it starts off, as it stands there
// all day for a bot that gets mail, and this browser remembers what was chosen for that bot or agent.
import type { Terminal } from "@throne/protocol"
import type { View } from "effect/ui"
import type { Html } from "effect/ui/html"
import type { Ask } from "../domain/chat.ts"
import { botOf } from "../domain/fleet.ts"
import { offMachine } from "../domain/machineId.ts"
import { everyTerminal } from "../domain/others.ts"
import { groupMembers } from "@throne/protocol"
import { machines, noMachine } from "../machines/machines.ts"
import { AppMessage } from "../messages.ts"
import type { AppModel } from "../model.ts"
import { remembered } from "../storage.ts"

/** The machine's word for it (cloud/src/agents/agents.ts). */
const othersLabel = "throne.browser.others"
/**
 * What this browser remembers a chat's tick under: a bot by its name, an agent by the number on its
 * machine and when it was made, so that no other is ever taken for it.
 */
export const chatTick = (terminal: Terminal): string => {
  const { machine = machines()?.front()?.id ?? "", local } = offMachine(terminal.address)
  const bot = botOf(terminal)
  const who =
    bot === null ? `agent:${machine}/${local}:${terminal.createdMs}` : `bot:${machine}/${bot}`
  return `throne.own-chrome:${who}`
}
const onByChat = (model: AppModel, terminal: Terminal): boolean => {
  const key = chatTick(terminal)
  const off = model.chromeOff[key]
  return off === undefined ? remembered(key) === "1" : !off
}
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
  opensChrome(terminal) ? onByChat(model, terminal) : undefined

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
  keep = false,
): View.Content<AppMessage, never> =>
  h.label
    .key("own-chrome-line")
    .class("own-chrome-line flex items-start gap-2 pb-2 text-13 text-strong")
    .children(
      h.input
        .attr("type", "checkbox")
        .class("mt-1 flex-none")
        .checked(on)
        .on("change", () => AppMessage.TurnedOwnChrome({ key, on: !on, keep })),
      h.span.children(words),
    )

export const OwnChromeChatLine = (h: Html.H<AppMessage>, model: AppModel, terminal: Terminal) =>
  opensChrome(terminal) &&
  Line(
    h,
    letsByChat(model, terminal) === true,
    chatTick(terminal),
    "This also lets it act in my own Chrome, on the sites I allowed there. Somebody else has written to it meanwhile.",
    true,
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
