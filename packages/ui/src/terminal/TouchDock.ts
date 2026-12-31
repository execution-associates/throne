// A phone's keys and text field under a terminal. A phone's keyboard has no Esc,
// Ctrl or arrows, and dictation and autocorrect need a real text field, so text is
// written here and sent whole, and the keys are buttons. The keyboard types straight
// into the program only when it is switched to it (vim, a password, completion).
import { Command, Component, Mount, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Effect, Queue, Schema, Stream } from "effect"
import { Icon } from "../icons.ts"
import { Button, buttonClass } from "../ui/Button.ts"
import { cx } from "../ui/cx.ts"
import { Modal } from "../ui/Modal.ts"
import { writeClipboard } from "./clipboard.ts"
import { promptOnceWritten } from "./spoken.ts"
import { showLevel, talkPresses, writing } from "./talk.ts"
import {
  afterKey,
  type DockKeyId,
  dockKeys,
  heldBy,
  type Holding,
  isDockKey,
  offerDock,
  terminalAt,
  turned,
} from "./touchKeys.ts"

/** Held this long a key begins to repeat, and then this often. */
const repeatAfterMs = 400
const repeatEveryMs = 70

const Modifier = Schema.Literals(["ctrl", "alt", "shift"])
type Modifier = typeof Modifier.Type
const Held = Schema.Literals(["off", "once", "locked"])

export const TouchDockMessage = UiSchema.TaggedEnum({
  Pressed: { key: Schema.String },
  TurnedModifier: { modifier: Modifier },
  SpentModifiers: {},
  ToggledFull: {},
  ChangedTyping: { on: Schema.Boolean },
  ChangedTalking: { on: Schema.Boolean },
  ChangedSending: { on: Schema.Boolean },
  Typed: { value: Schema.String },
  Submitted: {},
  TookText: {},
  MissedText: { reason: Schema.String },
  ClickedCopy: {},
  ReadText: { text: Schema.String },
  ClosedCopy: {},
  ClickedCopyAll: {},
  CopiedAll: {},
})
const M = TouchDockMessage

export const TouchDockEvents = UiSchema.TaggedEnum({
  Edited: { value: Schema.String },
  /** The terminal has the text: the field's is done with. */
  /** The caller sends what the field holds. */
  Sent: {},
})

type DockReport =
  | { readonly spent: true }
  | { readonly typing: boolean }
  | { readonly talking: boolean }
  | { readonly sending: boolean }
  | { readonly key: DockKeyId }

/**
 * The dock's presses, and what its terminal tells it. The keys are heard here, and
 * not as clicks, because one held down repeats, and the keyboard's switch has to act
 * inside the tap itself or the phone shows no keyboard. A press moves no focus, so
 * the keyboard that is up stays up.
 */
export const DockPresses = Mount.makeStream(
  "DockPresses",
  { args: { address: Schema.String } },
  (node: HTMLElement, { address }) =>
    Stream.callback<DockReport>(
      Effect.fnUntraced(function* (queue) {
        yield* Effect.acquireRelease(
          Effect.sync(() => {
            const report = (value: DockReport) => Queue.offerUnsafe(queue, value)
            const withdraw = offerDock(address, {
              spent: () => report({ spent: true }),
              typing: (on) => report({ typing: on }),
              level: (level) => showLevel(node.querySelector("[data-talk]"), level),
              talking: (on) => {
                talking = on
                report({ talking: on })
              },
            })
            let talking = false
            const talk = (on: boolean) =>
              terminalAt(address)?.talk(
                on,
                node.dataset["mode"] === "tap" ? "tap" : "hold",
                () => node.dataset["blocked"] !== "true",
              )
            let sending = false
            let gone = false
            const unpress = talkPresses(node, {
              on: () => talking,
              // What is said next is for the next message, once this one went.
              turn: (on) => (on && sending ? undefined : talk(on)),
            })
            /**
             * Enter as it listens, or just after: Claude Code would send what it has so far and
             * hear no more, though Space is still held. So the talk ends here, and Enter comes
             * after its last words.
             */
            const enter = async () => {
              if (sending) return
              // In a dialog it is the answer.
              if (node.dataset["blocked"] === "true" || (!talking && !writing()))
                return report({ key: "enter" })
              sending = true
              report({ sending: true })
              await promptOnceWritten(address).catch(() => undefined)
              sending = false
              if (gone) return
              report({ sending: false })
              // A dialog that came meanwhile is not answered by it.
              if (node.dataset["blocked"] !== "true") report({ key: "enter" })
            }
            let timer: ReturnType<typeof setTimeout> | undefined
            const stop = () => {
              clearTimeout(timer)
              timer = undefined
            }
            const keyOf = (event: Event): DockKeyId | undefined => {
              const button =
                event.target instanceof Element
                  ? event.target.closest<HTMLElement>("button[data-dock-key]")
                  : null
              const id = button?.dataset["dockKey"]
              return isDockKey(id) ? id : undefined
            }
            const repeats = (id: DockKeyId) => "repeats" in dockKeys[id]
            const onDown = (event: PointerEvent) => {
              stop()
              const id = keyOf(event)
              if (id === undefined || !repeats(id) || event.button !== 0) return
              report({ key: id })
              const again = () => {
                report({ key: id })
                timer = setTimeout(again, repeatEveryMs)
              }
              timer = setTimeout(again, repeatAfterMs)
            }
            const onClick = (event: MouseEvent) => {
              if (event.target instanceof Element && event.target.closest("[data-dock-type]")) {
                const on = node.dataset["typing"] !== "true"
                terminalAt(address)?.typing(on)
                return
              }
              const id = keyOf(event)
              // One that repeats was pressed as the finger came down, unless no finger did (a
              // screen reader's press, the keyboard's).
              if (id === "enter") return void enter()
              if (id !== undefined && (!repeats(id) || event.detail === 0)) report({ key: id })
            }
            const onMouseDown = (event: MouseEvent) => {
              if (event.target instanceof Element && event.target.closest("button"))
                event.preventDefault()
            }
            const ends = ["pointerup", "pointercancel", "blur"] as const
            node.addEventListener("pointerdown", onDown)
            node.addEventListener("click", onClick)
            node.addEventListener("mousedown", onMouseDown)
            // Android's long press opens a menu, which would end the repeating.
            const onMenu = (event: Event) => {
              if (event.target instanceof Element && event.target.closest("button"))
                event.preventDefault()
            }
            node.addEventListener("contextmenu", onMenu)
            for (const kind of ends) window.addEventListener(kind, stop)
            return () => {
              gone = true
              stop()
              if (talking) talk(false)
              unpress()
              withdraw()
              node.removeEventListener("pointerdown", onDown)
              node.removeEventListener("click", onClick)
              node.removeEventListener("mousedown", onMouseDown)
              node.removeEventListener("contextmenu", onMenu)
              for (const kind of ends) window.removeEventListener(kind, stop)
            }
          }),
          (end) => Effect.sync(end),
        )
      }),
    ),
)

const Modifiers = Schema.Struct({
  ctrl: Schema.Boolean,
  alt: Schema.Boolean,
  shift: Schema.Boolean,
})

export const PressKey = Command.make(
  "dock/PressKey",
  { args: { address: Schema.String, key: Schema.String, held: Modifiers } },
  ({ address, key, held }) =>
    Effect.sync(() => {
      terminalAt(address)?.press(key, held)
      return Component.noop
    }),
)

const Holdings = Schema.Struct({ ctrl: Held, alt: Held, shift: Held })
const holdingOf = ({ ctrl, alt, shift }: Holding): Holding => ({ ctrl, alt, shift })

/** What the next character from the phone's own keyboard is typed with. */
export const HoldModifiers = Command.make(
  "dock/HoldModifiers",
  { args: { address: Schema.String, holding: Holdings } },
  ({ address, holding }) =>
    Effect.sync(() => {
      terminalAt(address)?.hold(holding)
      return Component.noop
    }),
)

/** Pastes a shell's text on its stream, after what is typed there already, and enters it. */
export const SubmitText = Command.make(
  "dock/SubmitText",
  { args: { address: Schema.String, text: Schema.String } },
  ({ address, text }) =>
    Effect.sync(() =>
      terminalAt(address)?.submit(text)
        ? M.TookText()
        : M.MissedText({ reason: "Not sent: reconnecting." }),
    ),
)

export const ReadTerminal = Command.make(
  "dock/ReadTerminal",
  { args: { address: Schema.String } },
  ({ address }) => Effect.sync(() => M.ReadText({ text: terminalAt(address)?.text() ?? "" })),
)

export const CopyAll = Command.make("dock/CopyAll", { args: { text: Schema.String } }, ({ text }) =>
  Effect.sync(() => {
    writeClipboard(text)
    return M.CopiedAll()
  }),
)

const TouchDockModel = Schema.Struct({
  ctrl: Held,
  alt: Held,
  shift: Held,
  /** Every key is shown, not the first row alone. */
  full: Schema.Boolean,
  /** The phone's keyboard types straight into the program. */
  typing: Schema.Boolean,
  /** The microphone's button holds Space. */
  talking: Schema.Boolean,
  /** Enter was pressed, and waits for the last words said. */
  sending: Schema.Boolean,
  /** The terminal's stream was not there to take the text. */
  /** Why the last text did not go; empty when it did. */
  missed: Schema.String,
  /** The terminal's text, while it is open to copy from. */
  text: Schema.NullOr(Schema.String),
  copied: Schema.Boolean,
})

const firstRow = [
  "esc",
  "tab",
  "ctrl",
  "left",
  "up",
  "down",
  "right",
  "interrupt",
  "enter",
] as const
const moreRows = [
  ["alt", "shift", "backtab", "home", "end", "pageup", "pagedown"],
  ["eof", "suspend", "clear", "history", "backspace", "copy"],
] as const
type Slot = DockKeyId | Modifier | "copy"

const modifierNames: Readonly<Record<Modifier, string>> = {
  ctrl: "Ctrl",
  alt: "Alt",
  shift: "Shift",
}
const isModifier = (slot: Slot): slot is Modifier => Object.hasOwn(modifierNames, slot)

export const waitingLine = "It is waiting for an answer. Use the keys, or answer in Chat."

export const TouchDock = Html.component({
  name: "TouchDock",
  props: Schema.Struct({
    address: Schema.String,
    /** What the field writes to, for its label. */
    title: Schema.String,
    /** What is written in the field; the caller keeps it. */
    draft: Schema.String,
    /** What goes to the terminal for it. */
    text: Schema.String,
    /** A dialog is open in it: text would answer that. */
    blocked: Schema.Boolean,
    /** Files attached in its Chat, which go along. */
    files: Schema.Union([Schema.Number, Schema.Literal("uploading")]),
    /** The caller sends it (`Sent`), checked, as a dialog may be open; else it goes on the terminal's stream. */
    ownSend: Schema.Boolean,
    /** How Claude Code's voice input is worked in it; null where it has none. */
    voice: Schema.NullOr(Schema.Literals(["hold", "tap"])),
  }),
  model: TouchDockModel,
  message: TouchDockMessage,
  events: TouchDockEvents,
}).make({
  init: () => ({
    ctrl: "off" as const,
    alt: "off" as const,
    shift: "off" as const,
    full: false,
    typing: false,
    talking: false,
    sending: false,
    missed: "",
    text: null,
    copied: false,
  }),
  update: {
    Pressed: ($, { key }) => {
      if (!isDockKey(key)) return $.model
      const pressed = dockKeys[key]
      const held = heldBy($.model)
      const next = { ...$.model, ...afterKey($.model) }
      return $.set(next)
        .run(
          PressKey.make({
            address: $.props.address,
            key: pressed.key,
            held: {
              ctrl: held.ctrl || "ctrl" in pressed,
              alt: held.alt,
              shift: held.shift || "shift" in pressed,
            },
          }),
        )
        .run(HoldModifiers.make({ address: $.props.address, holding: holdingOf(next) }))
    },
    TurnedModifier: ($, { modifier }) => {
      const next = { ...$.model, [modifier]: turned($.model[modifier]) }
      return $.set(next).run(
        HoldModifiers.make({ address: $.props.address, holding: holdingOf(next) }),
      )
    },
    SpentModifiers: ($) => {
      const next = { ...$.model, ...afterKey($.model) }
      return $.set(next).run(
        HoldModifiers.make({ address: $.props.address, holding: holdingOf(next) }),
      )
    },
    ToggledFull: ($) => $.evolve({ full: !$.model.full }),
    ChangedTyping: ($, { on }) => $.evolve({ typing: on }),
    ChangedTalking: ($, { on }) => $.evolve({ talking: on }),
    ChangedSending: ($, { on }) => $.evolve({ sending: on }),
    Typed: ($, { value }) => $.evolve({ missed: "" }).emit(TouchDockEvents.Edited({ value })),
    Submitted: ($) => {
      const { address, text, blocked, ownSend, files } = $.props
      if (blocked || files === "uploading" || (text.trim() === "" && files === 0)) return $.model
      return ownSend
        ? $.emit(TouchDockEvents.Sent())
        : $.evolve({ missed: "" }).run(SubmitText.make({ address, text }))
    },
    TookText: ($) => $.emit(TouchDockEvents.Edited({ value: "" })),
    MissedText: ($, { reason }) => $.evolve({ missed: reason }),
    ClickedCopy: ($) => $.run(ReadTerminal.make({ address: $.props.address })),
    ReadText: ($, { text }) => $.evolve({ text, copied: false }),
    ClosedCopy: ($) => $.evolve({ text: null }),
    ClickedCopyAll: ($) =>
      $.model.text === null ? $.model : $.run(CopyAll.make({ text: $.model.text })),
    CopiedAll: ($) => $.evolve({ copied: true }),
  },
  view: (h, model) => {
    const { address, title, draft, blocked, files } = h.props
    const keyClass = (on: boolean) =>
      cx(
        "control control-fill min-h-touch min-w-0 flex-1 cursor-pointer rounded-control px-0 text-13",
        on ? "control-on text-strong" : "text-ink",
      )
    const slot = (one: Slot) => {
      if (one === "copy")
        return h.button
          .key(one)
          .class(keyClass(false))
          .attr("type", "button")
          .attr("aria-label", "Copy the terminal's text")
          .on("click", M.ClickedCopy())
          .children("Copy")
      if (isModifier(one)) {
        const held = model[one]
        return h.button
          .key(one)
          .class(keyClass(held !== "off"), held === "locked" && "underline underline-offset-4")
          .attr("type", "button")
          .attr("data-dock-modifier", one)
          .attr("aria-pressed", held === "off" ? "false" : "true")
          .attr(
            "aria-label",
            held === "locked" ? `${modifierNames[one]}, locked` : modifierNames[one],
          )
          .on("click", M.TurnedModifier({ modifier: one }))
          .children(modifierNames[one])
      }
      const key = dockKeys[one]
      return h.button
        .key(one)
        .class(keyClass(false), one === "enter" && "inline-flex items-center justify-center")
        .attr("type", "button")
        .attr("data-dock-key", one)
        .attr("aria-label", "name" in key ? key.name : key.label)
        .children(one === "enter" ? Icon(h, "enter") : key.label)
    }
    // Beside Enter, which sends what is said: it is written at the program's own prompt,
    // not in the field below, and that field's Send has nothing of it.
    const talk =
      h.props.voice !== null &&
      h.button
        .key("talk")
        .class(
          keyClass(model.talking),
          "talk-button dock-talk inline-flex items-center justify-center disabled:opacity-50",
        )
        .attr("type", "button")
        .attr("data-talk", "")
        .attr("aria-pressed", model.talking ? "true" : "false")
        .attr("aria-label", "Talk: hold, or tap to start and stop")
        .disabled(blocked)
        .children(Icon(h, "microphone"))
    const row = (key: string, slots: ReadonlyArray<Slot>) =>
      h.div
        .key(key)
        .class("flex gap-1")
        .children(slots.map((one) => (one === "enter" ? [talk, slot(one)] : slot(one))).flat())
    const line =
      blocked && draft !== ""
        ? waitingLine
        : model.missed !== ""
          ? model.missed
          : model.sending
            ? "Sending once your last words are in."
            : files === "uploading"
              ? "A file attached in Chat is still uploading."
              : files > 0
                ? `${files === 1 ? "1 file" : `${files} files`} attached in Chat will go too.`
                : ""
    return h.div
      .class("touch-dock relative flex flex-none flex-col gap-1 border-t border-line bg-plate p-2")
      .attr("role", "group")
      .attr("aria-label", "Terminal keys")
      .attr("data-typing", model.typing ? "true" : "false")
      .attr("data-blocked", blocked ? "true" : "false")
      .attr("data-mode", h.props.voice ?? "hold")
      .onMount(
        DockPresses({ address }).pipe(
          Mount.map((report) =>
            "key" in report
              ? M.Pressed({ key: report.key })
              : "typing" in report
                ? M.ChangedTyping({ on: report.typing })
                : "talking" in report
                  ? M.ChangedTalking({ on: report.talking })
                  : "sending" in report
                    ? M.ChangedSending({ on: report.sending })
                    : M.SpentModifiers(),
          ),
        ),
      )
      .children(
        // Over the terminal's foot, so no key moves from under the thumb.
        line !== "" &&
          h.p
            .key("line")
            .class(
              "dock-line absolute right-2 bottom-full left-2 mb-2 rounded-control border border-line bg-surface-deep px-2 py-1 text-13 text-strong",
            )
            .attr("role", "status")
            .children(line),
        // The rest opens above the first row, which stays where it is.
        model.full && moreRows.map((slots, at) => row(`more-${at}`, slots)),
        row("first", firstRow),
        h.form
          .key("write")
          .class("flex items-end gap-1 pt-1")
          .on("submit", M.Submitted(), { preventDefault: true })
          .children(
            h.button
              .key("full")
              .class(buttonClass("icon", model.full), "min-h-touch")
              .attr("type", "button")
              .attr("aria-expanded", model.full ? "true" : "false")
              .attr("aria-label", "More keys")
              .on("click", M.ToggledFull())
              .children(Icon(h, "more")),
            h.button
              .key("type")
              .class(buttonClass("icon", model.typing), "min-h-touch")
              .attr("type", "button")
              .attr("data-dock-type", "")
              .attr("aria-pressed", model.typing ? "true" : "false")
              .attr("aria-label", "Type into the terminal")
              .children(Icon(h, "keys")),
            h.textarea
              .key("field")
              .class(
                "dock-field min-h-touch min-w-0 flex-1 resize-none rounded-box border border-line bg-surface-deep px-3 py-2 text-strong placeholder:text-muted focus:outline-none",
              )
              .attr("rows", "1")
              .attr("aria-label", `Send to ${title}`)
              .attr("placeholder", blocked ? "Waiting for an answer" : "Write or dictate")
              .attr("enterkeyhint", "enter")
              .value(draft)
              .on("input", ({ value }) => M.Typed({ value })),
            Button(h, {
              kind: "primary",
              hook: "dock-send min-h-touch",
              type: "submit",
              icon: "up",
              ariaLabel: "Send",
            }).disabled(
              blocked || files === "uploading" || (h.props.text.trim() === "" && files === 0),
            ),
          ),
        Modal(h, {
          key: "dock-copy",
          open: model.text !== null,
          onClose: M.ClosedCopy(),
          place: "sheet",
          initialFocus: false,
          popupClass: "flex h-dvh flex-col gap-3 px-3 pb-3",
          content: (dialog) => [
            h.div
              .class("flex items-center gap-2 pt-3")
              .children(
                dialog
                  .title(h.h2.class("min-w-0 flex-1 truncate-1 text-16 font-medium text-strong"))
                  .children("Terminal text"),
                Button(h, { label: model.copied ? "Copied" : "Copy all" }).on(
                  "click",
                  M.ClickedCopyAll(),
                ),
                Button(h, { label: "Close", kind: "quiet" }).on("click", M.ClosedCopy()),
              ),
            // Reversed, it opens at its end, where the newest is.
            h.div
              .class("flex min-h-0 flex-1 flex-col-reverse overflow-auto")
              .children(
                h.pre
                  .class(
                    "dock-text mb-auto font-mono text-13 whitespace-pre-wrap wrap-anywhere text-ink select-text",
                  )
                  .children(model.text ?? ""),
              ),
          ],
        }),
      )
  },
})
