// Tells throne each time a modal opens or closes here and what set it off, for
// its debug log (the server's debug-log.ts keeps it or drops it by the log level).
//
// Every modal is the kit's Dialog (ui/Modal.ts), and the UI's runtime can say of
// each change what fact it follows from: a DOM event, a subscription, a
// command's answer. So the cause is read from there, never guessed from what
// happened about then. The page's own listeners add which key or control it was.
import { MessageLog } from "effect/ui"
import { Dialog } from "effect/ui/kit"
import type { ModalInput, ModalReport } from "@throne/protocol"
import { Layer } from "effect"
import { inClaude } from "../embed/marker.ts"
import { isDesktop } from "../desktop.ts"
import { linked } from "../linked/marker.ts"
import { request } from "../api.ts"
import { steady } from "../machines/machines.ts"
import { screenId } from "./chrome.ts"

/** An input as held here: its key stays here unless a shortcut took it. */
interface Held extends Omit<ModalInput, "ago"> {
  readonly at: number
}

/** Something that reached the UI from outside it, and the messages it led to. */
interface Fact {
  readonly source: string
  /** The entry whose command this is the answer of. */
  readonly issued?: number
  readonly input?: Held
  readonly before?: Held
  readonly sent: Array<string>
}

export type Traced = Pick<
  ModalReport,
  "event" | "at" | "modal" | "path" | "trigger" | "input" | "before" | "chain" | "openFor"
>

const factsKept = 2000
const messagesKept = 8
const stepsKept = 8
/** Past this an earlier input is not worth naming beside a cause that is not one. */
const nearMs = 5000
const short = (text: string) => text.slice(0, 200)

const kinds: Readonly<Record<string, string>> = {
  keydown: "key",
  message: "page message",
}

/** An input beside its modal; its key only when it is what a shortcut took. */
const seen = (input: Held, now: number, named: boolean): ModalInput => {
  const { at, key, ...rest } = input
  return { ...rest, ...(named && key !== undefined ? { key } : {}), ago: Math.max(0, now - at) }
}

const nameOf = (component: unknown): string =>
  (component as { readonly definition?: { readonly name?: string } }).definition?.name ?? "?"

/**
 * The modal by its own key, and the components it is in without theirs: those
 * may be a folder's path or a name the person gave.
 */
const placeOf = (path: string) => {
  const own = Math.max(0, path.lastIndexOf("/Dialog"))
  return {
    modal: short(path.slice(own + 1)),
    path: path
      .slice(0, own)
      .replaceAll(/\[.*?\](?=\/|$)/g, "")
      .slice(-200),
  }
}

/** Reads the runtime's log and says when a modal opens or closes. */
export const traceModals = (
  /** The last input of a type, or of any. */
  lastInput: (type?: string) => Held | undefined,
  tell: (traced: Traced) => void,
): MessageLog.MessageLog => {
  const facts = new Map<number, Fact>()
  const open = new Map<number, { readonly at: number; readonly path: string }>()

  const keep = (seq: number, fact: Fact) => {
    facts.set(seq, fact)
    if (facts.size > factsKept) facts.delete(facts.keys().next().value!)
  }

  const factOf = (entry: MessageLog.Entry): Fact => {
    const sent: Array<string> = []
    const of = (source: string, type?: string, issued?: number): Fact => {
      const input = type === undefined ? undefined : lastInput(type)
      const before = input === undefined ? lastInput() : undefined
      return {
        source,
        sent,
        ...(issued === undefined ? {} : { issued }),
        ...(input === undefined ? {} : { input }),
        ...(before === undefined ? {} : { before }),
      }
    }
    if (entry._tag === "SessionStarted") return of("page load")
    if (entry._tag !== "Update") return of(entry._tag)
    const { source } = entry
    switch (source._tag) {
      case "DomEvent":
        return of(source.name, source.name)
      case "Subscription": {
        // A listener on the document or the window has the event's name for its dep.
        const event = /^effect\/ui\/html\/(?:document|window)$/.test(source.name)
          ? String(source.deps?.[0] ?? "")
          : undefined
        // A route that changed: the link pressed, or Back, is what was done before.
        if (source.name === "effect/ui/Router") return of("navigation")
        return event === undefined
          ? of(`subscription ${source.name}`)
          : of(event || source.name, event)
      }
      case "Command":
        return of(`command ${source.name}`, undefined, source.issued.seq)
      case "Mount":
        return of(`mount ${source.name}`)
      default:
        return of(source._tag)
    }
  }

  const causeOf = (entry: MessageLog.Entry) => {
    const steps: Array<Fact> = []
    let at = entry.causedBy
    // A command is the answer to something: back to what first asked.
    for (let n = 0; at !== undefined && n < stepsKept; n++) {
      const fact = facts.get(at)
      if (fact === undefined) break
      steps.unshift(fact)
      at = fact.issued
    }
    // One it has let go of, or too far back: the steps still known are not the beginning.
    const root = at === undefined ? steps[0] : undefined
    const before = root === undefined ? (steps[0]?.before ?? lastInput()) : root.before
    const chain = steps.map((one) => short([one.source, ...one.sent].join(" > ")))
    return {
      trigger: short(
        root === undefined
          ? "unknown"
          : root.input === undefined
            ? root.source
            : (kinds[root.input.type] ?? root.input.type),
      ),
      chain,
      ...(root?.input ? { input: seen(root.input, entry.at, true) } : {}),
      ...(before && entry.at - before.at < nearMs ? { before: seen(before, entry.at, false) } : {}),
    }
  }

  const change = (
    entry: MessageLog.Entry & { readonly instance: number; readonly path: string },
    next: boolean,
  ) => {
    const was = open.get(entry.instance)
    if ((was !== undefined) === next) return
    if (next) open.set(entry.instance, { at: entry.at, path: entry.path })
    else open.delete(entry.instance)
    tell({
      event: next ? "opened" : "closed",
      at: entry.at,
      ...placeOf(entry.path),
      ...causeOf(entry),
      ...(was === undefined ? {} : { openFor: entry.at - was.at }),
    })
  }

  return {
    enabled: true,
    record: (entry) => {
      const fact = entry.causedBy === undefined ? factOf(entry) : facts.get(entry.causedBy)
      if (entry._tag === "Update" && fact && fact.sent.length < messagesKept) {
        const tag = (entry.message as { readonly _tag?: unknown } | null)?._tag
        fact.sent.push(`${nameOf(entry.component)}.${typeof tag === "string" ? tag : "?"}`)
      }
      // Those a later entry may name: what began something, and what issued a command.
      if (
        fact &&
        (entry.causedBy === undefined || ("commands" in entry && entry.commands.length > 0))
      )
        keep(entry.seq, fact)
      if (!("component" in entry) || (entry.component as unknown) !== Dialog) return
      if (entry._tag === "Mounted" || entry._tag === "PropsChanged")
        change(entry, (entry.props as { readonly open?: unknown }).open === true)
      else if (entry._tag === "Unmounted") change(entry, false)
    },
  }
}

/** A control by its tags and hook classes, outermost first: never its words, which may be the person's. */
export const controlOf = (target: EventTarget | null): string => {
  if (!(target instanceof Element)) return target === null ? "nothing" : "page"
  const names: Array<string> = []
  const from = target.closest("button, a, input, textarea, select, [role]") ?? target
  for (let at: Element | null = from; at && names.length < 4; at = at.parentElement) {
    const hook = at.classList[0]
    if (hook === undefined && at !== from) continue
    names.unshift(`${at.localName}${hook === undefined ? "" : `.${hook}`}`)
  }
  return names.join(" ").slice(-200)
}

/** The keys of a press; a character typed into a field is only said to be one. */
const keysOf = (event: KeyboardEvent): string => {
  const held = [
    event.ctrlKey && "Ctrl",
    event.metaKey && "Meta",
    event.altKey && "Alt",
    event.shiftKey && "Shift",
  ].filter((one) => one !== false)
  const target = event.target
  const typing =
    target instanceof HTMLElement &&
    (target.isContentEditable || target.matches("input, textarea, select"))
  const typed = typing && event.key.length === 1 && !event.ctrlKey && !event.metaKey
  return [...held, typed ? "(a character)" : event.key].join("+").slice(0, 200)
}

const kept = new Map<string, Held>()

const follow = () => {
  const hold = (event: Event) => {
    kept.set(event.type, {
      type: event.type,
      at: Date.now(),
      focus: controlOf(document.activeElement),
      trusted: event.isTrusted,
      ...(event.target instanceof Element ? { on: controlOf(event.target) } : {}),
      ...(event instanceof KeyboardEvent
        ? { key: keysOf(event), ...(event.repeat ? { repeat: true } : {}) }
        : {}),
      ...(event.type === "click" && event.isTrusted && (event as MouseEvent).detail === 0
        ? { byKeyboard: true }
        : {}),
    })
  }
  // Ahead of every other listener, so that the focus is still where it was.
  for (const type of [
    "keydown",
    "click",
    "dblclick",
    "contextmenu",
    "pointerdown",
    "pointerup",
    "submit",
    "popstate",
    "hashchange",
    "message",
    "focus",
  ])
    window.addEventListener(type, hold, { capture: true, passive: true })
}

const lastInput = (type?: string): Held | undefined => {
  if (type !== undefined) return kept.get(type)
  let last: Held | undefined
  // A window's focus and its frames' messages are no one's doing, so they are named only as a cause.
  for (const one of kept.values())
    if (one.type !== "focus" && one.type !== "message" && (last === undefined || one.at >= last.at))
      last = one
  return last
}

const windowId = [...crypto.getRandomValues(new Uint32Array(2))]
  .map((n) => n.toString(16).padStart(8, "0"))
  .join("")

const page = (): ModalReport["page"] => ({
  app: inClaude()
    ? "claude"
    : linked()
      ? "linked"
      : isDesktop()
        ? "desktop"
        : navigator.userAgent.endsWith(" Throne")
          ? "phone"
          : "browser",
  browser: screenId.slice(0, 8),
  window: windowId,
  path: short(
    (inClaude() || linked() ? location.hash.slice(1) : location.pathname).split("?")[0] ?? "",
  ),
  visible: document.visibilityState === "visible",
  focused: document.hasFocus(),
  automated: navigator.webdriver === true,
  age: Math.round(performance.now()),
})

/** What throne has not taken yet, kept over a reload: a deploy restarts throne and reloads its pages. */
const waitingKey = "throne.modals"
const waiting: Array<ModalReport> = []
const keepWaiting = () => {
  // The linked page may open another machine next, whose log these are not for.
  if (linked()) return
  try {
    if (waiting.length === 0) sessionStorage.removeItem(waitingKey)
    else sessionStorage.setItem(waitingKey, JSON.stringify(waiting))
  } catch {
    // No storage here: they wait in memory alone.
  }
}
const takeWaiting = () => {
  if (linked()) return
  try {
    waiting.push(...(JSON.parse(sessionStorage.getItem(waitingKey) ?? "[]") as Array<ModalReport>))
  } catch {
    // None kept.
  }
}

let sending = false
let retry: ReturnType<typeof setTimeout> | undefined
let wait = 5000

/** In order, one at a time; what throne does not take is said again, less and less often. */
const send = async () => {
  if (sending || retry !== undefined) return
  sending = true
  while (waiting.length > 0) {
    const one = waiting[0]
    // To its end on the machine it was of, also as another comes to the front.
    const answer = await request("POST", "/api/debug/modals", one, true, steady())
    // A throne that does not know of these, or refuses this one, will not take it later either.
    if (!answer.ok && answer.status !== 400 && answer.status !== 404) {
      retry = setTimeout(() => {
        retry = undefined
        void send()
      }, wait)
      wait = Math.min(wait * 2, 60_000)
      break
    }
    wait = 5000
    if (waiting[0] === one) waiting.shift()
    keepWaiting()
  }
  sending = false
}

/** Another machine comes to the front: what the one before has not taken is not for its log. */
export const dropModalReports = (): void => void waiting.splice(0)

const tell = (traced: Traced) => {
  if (waiting.length >= 200) waiting.splice(1, 1)
  waiting.push({ ...traced, page: page() })
  keepWaiting()
  void send()
}

/** Follows this page's modals; provide it to the App's mount. */
export const modalLog = (): Layer.Layer<never> => {
  follow()
  takeWaiting()
  void send()
  // The browser's own dialogs, which are no component: a job's page asks with one.
  for (const name of ["alert", "confirm", "prompt"] as const) {
    const native = window[name].bind(window) as (...args: Array<unknown>) => unknown
    const told = (...args: Array<unknown>) => {
      const at = Date.now()
      const modal = `window.${name}`
      const last = lastInput()
      const before = last && at - last.at < nearMs ? { before: seen(last, at, false) } : {}
      const said = { modal, path: modal, chain: [] }
      tell({ ...said, event: "opened", at, trigger: "unknown", ...before })
      const answer = native(...args)
      const now = Date.now()
      tell({ ...said, event: "closed", at: now, trigger: "answered", openFor: now - at })
      return answer
    }
    Object.assign(window, { [name]: told })
  }
  return Layer.succeed(MessageLog.MessageLog, traceModals(lastInput, tell))
}
