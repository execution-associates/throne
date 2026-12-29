// What a person does with the machines of this page.
import { Command, Component } from "effect/ui"
import { Effect, Schema } from "effect"
import { AppMessage } from "../messages.ts"
import { PageKept } from "../domain/others.ts"
import { pinOn } from "./follow.ts"
import { doFirst } from "./known.ts"
import { machines } from "./machines.ts"

/** How the page puts another machine in front: it starts the app anew on it (front.ts). */
type Switch = (machine: string, to: string, step: boolean) => void
let doSwitch: Switch | undefined
export const setSwitch = (how: Switch) => void (doSwitch = how)

/** Asks for the passkey of a locked machine, and says whether it opened. */
const opened = (id: string): Promise<boolean> =>
  new Promise((done) => {
    const all = machines()
    const reach = () => all?.get(id)?.reach.at
    if (!all || reach() === undefined) return done(false)
    if (reach() === "open") return done(true)
    let tried = false
    const deaf = all.hear(() => {
      const at = reach()
      // Turned away, or gone meanwhile; before it was tried, "locked" is only what it was.
      if (at === "opening") tried = true
      if (at === "open" || at === undefined || at === "refused" || (tried && at !== "opening"))
        end(at === "open")
    })
    const late = setTimeout(() => end(false), 120_000)
    const end = (open: boolean) => {
      deaf()
      clearTimeout(late)
      done(open)
    }
    all.get(id)?.unlock?.()
  })

export const BringForward = Command.make(
  "machines/BringForward",
  {
    args: {
      machine: Schema.String,
      to: Schema.String,
      /** A step of its own in the browser's history; else it takes the place of the one there. */
      step: Schema.optionalKey(Schema.Boolean),
      /** What the person came for: done as soon as that machine is in front. */
      first: Schema.optionalKey(Schema.Literals(["new-agent", "new-terminal"])),
      /** It is locked: opened first, by the press this came from. */
      unlock: Schema.optionalKey(Schema.Boolean),
    },
  },
  ({ machine, to, step, first, unlock }) =>
    Effect.promise(async () => {
      if (unlock && !(await opened(machine))) return Component.noop
      doFirst(first)
      // After this message is done with: the app that sends it is about to end.
      setTimeout(() => doSwitch?.(machine, to, step === true), 0)
      return Component.noop
    }),
)

let doAdd: (() => void) | undefined
/** Lets a page offer to add a machine; from a press, since a passkey is made or shown. */
export const setAdd = (how: () => void) => void (doAdd = how)
export const canAdd = (): boolean => doAdd !== undefined

export const AddMachine = Command.make("machines/AddMachine", {}, () =>
  Effect.sync(() => {
    doAdd?.()
    return Component.noop
  }),
)

export const ForgetMachine = Command.make(
  "machines/ForgetMachine",
  { args: { machine: Schema.String } },
  ({ machine }) =>
    Effect.sync(() => {
      // Never the one in front: the page would be of nothing.
      const all = machines()
      if (all?.front()?.id !== machine) all?.get(machine)?.forget?.()
      return Component.noop
    }),
)

export const RenameMachine = Command.make(
  "machines/RenameMachine",
  { args: { machine: Schema.String, name: Schema.String } },
  ({ machine, name }) =>
    Effect.sync(() => {
      machines()?.rename(machine, name)
      return Component.noop
    }),
)

/** Keeps something for the page as a whole: a fold, the order of pins, the main machine. */
export const KeepPage = Command.make(
  "machines/KeepPage",
  { args: { change: PageKept } },
  ({ change }) =>
    Effect.sync(() => {
      machines()?.change(change)
      return Component.noop
    }),
)

/** Pins something on a machine that isn't in front, or unpins it: that machine keeps its own pins. */
export const SavePinOn = Command.make(
  "machines/SavePinOn",
  { args: { machine: Schema.String, key: Schema.String, pinned: Schema.Boolean } },
  ({ machine, key, pinned }) =>
    Effect.promise(async () => {
      const bot = key.startsWith("bot:")
      const save = async () => {
        const said = await machines()
          ?.ask(machine, bot ? "/api/pins/bot" : "/api/pins", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ ...(bot ? { name: key.slice(4) } : { terminal: key }), pinned }),
          })
          .catch(() => undefined)
        return said?.ok === true
      }
      return (await pinOn(machine, key, pinned, save))
        ? Component.noop
        : AppMessage.Noticed({ text: "Could not keep the pin: the machine did not take it" })
    }),
)

export const UnlockMachine = Command.make(
  "machines/UnlockMachine",
  { args: { machine: Schema.String } },
  ({ machine }) =>
    Effect.sync(() => {
      machines()?.get(machine)?.unlock?.()
      return Component.noop
    }),
)
