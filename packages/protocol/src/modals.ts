// What a page tells throne when one of its modals opens or closes, for the
// debug log (the server's debug-log.ts). It says which modal and what set it
// off, and never what a field holds, a title, or a key no shortcut took.
import { Schema } from "effect"

const Name = Schema.String.check(Schema.isMaxLength(200))

/** What the person, or a script, last did on the page. */
export const ModalInput = Schema.Struct({
  /** The DOM event: `keydown`, `click`, `popstate`, `message`… */
  type: Name,
  /** The keys, for a press that a shortcut took; never for one that none did. */
  key: Schema.optionalKey(Name),
  /** The control it was on, by its tags and hook classes. */
  on: Schema.optionalKey(Name),
  /** What had the keyboard just before. */
  focus: Name,
  /** False when a script made it, such as Claude driving throne's page. */
  trusted: Schema.Boolean,
  /** A held key repeating. */
  repeat: Schema.optionalKey(Schema.Boolean),
  /** A click made with Enter or Space on the control that had the keyboard. */
  byKeyboard: Schema.optionalKey(Schema.Boolean),
  /** How long before the modal, in milliseconds. */
  ago: Schema.Number,
})
export type ModalInput = typeof ModalInput.Type

export const ModalReport = Schema.Struct({
  event: Schema.Literals(["opened", "closed"]),
  /** The device's own clock. */
  at: Schema.Number,
  modal: Name,
  /** Where it is in the page's tree of components. */
  path: Name,
  /** What began it, or `unknown`. */
  trigger: Name,
  /** What the trigger was, when it was something done on the page. */
  input: Schema.optionalKey(ModalInput),
  /** The last thing done on the page, when that is not known to be the trigger. */
  before: Schema.optionalKey(ModalInput),
  /** From what began it to the modal: each source, and the messages it sent. */
  chain: Schema.Array(Name).check(Schema.isMaxLength(8)),
  /** How long it was open, once closed. */
  openFor: Schema.optionalKey(Schema.Number),
  page: Schema.Struct({
    app: Schema.Literals(["browser", "desktop", "phone", "claude", "linked"]),
    /** This browser, across its windows and reloads. */
    browser: Name,
    /** This window or tab, until it is loaded again. */
    window: Name,
    path: Name,
    visible: Schema.Boolean,
    focused: Schema.Boolean,
    /** Whether software drives the browser. */
    automated: Schema.Boolean,
    /** Since the page loaded, in milliseconds. */
    age: Schema.Number,
  }),
})
export type ModalReport = typeof ModalReport.Type
