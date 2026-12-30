// The browser of the agents in the cloud, in the tab beside the one that has it
// (packages/cloud/src/browser/browser.ts): the page as a picture that moves, drawn here and not in a
// frame, so that a phone's keyboard comes up for a field on it. The person watches, or takes it over:
// what they tap and type goes to the page then, and nowhere else.
import { Effect, Schema, Stream } from "effect"
import { Mount } from "effect/ui"
import { byOwnClock } from "../domain/time.ts"
import { buttonClass } from "../ui/Button.ts"

interface State {
  readonly open: boolean
  /** It is on its way there. */
  readonly opens: boolean
  readonly url: string
  /** The person has it. */
  readonly held: boolean
  /** Another agent has it. */
  readonly other: boolean
  /** The agent was refused something that only the person does, and waits. */
  readonly waits: boolean
  /** Sign-ins are kept. */
  readonly kept: boolean
  /** Why it was closed. */
  readonly why: string | null
  readonly w: number
  readonly h: number
}
interface Field {
  readonly x: number
  readonly y: number
  readonly w: number
  readonly h: number
  readonly kind: string
}
const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className = "", text = "") => {
  const node = document.createElement(tag)
  node.className = className
  if (text) node.textContent = text
  return node
}
/** What stays in the hidden field, so that a phone's backspace has something to take. */
const filler = "\u00a0".repeat(8)

export const ShowBrowser = Mount.makeStream(
  "ShowBrowser",
  { args: { address: Schema.String } },
  (node: HTMLElement, { address }) =>
    Stream.callback<never>(() =>
      Effect.acquireRelease(
        Effect.sync(() => {
          let state: State | undefined
          let fields: ReadonlyArray<Field> = []
          let socket: WebSocket | undefined
          let over = false
          let wait = 500

          const button = (
            label: string,
            kind: "primary" | "secondary" | "quiet",
            press: () => void,
          ) => {
            const made = el("button", buttonClass(kind), label)
            made.type = "button"
            made.addEventListener("click", press)
            return made
          }
          const say = (what: object) => {
            if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(what))
          }
          const bar = el("div", "flex flex-none items-center gap-2 border-b border-line px-2 py-1")
          const back = button("Back", "quiet", () => say({ back: true }))
          const address_ = el(
            "input",
            "browser-address h-control min-w-0 flex-1 rounded-control bg-surface px-2 text-13 text-ink",
          )
          address_.type = "text"
          address_.inputMode = "url"
          address_.autocapitalize = "off"
          address_.spellcheck = false
          address_.setAttribute("aria-label", "Address")
          address_.addEventListener("keydown", (event) => {
            event.stopPropagation()
            if (event.key !== "Enter") return
            say({ go: address_.value })
            address_.blur()
          })
          const keys = button("Keyboard", "quiet", () => sink.focus())
          const take = button("Take over", "secondary", () => {
            say({ size: size() })
            say({ take: true })
          })
          bar.append(back, address_, keys, take)
          const forget = button("Forget sign-ins", "quiet", () => say({ forget: true }))
          forget.title =
            "Throne keeps the sign-ins made here, sealed, so that you need not sign in each time."
          const state_ = el(
            "div",
            "browser-held flex flex-none flex-wrap items-center gap-2 border-b border-line bg-surface px-3 py-2",
          )
          const says = el("p", "min-w-0 flex-1 text-13 text-strong")
          says.setAttribute("role", "status")
          says.textContent = "You have the browser. The agent neither sees nor touches it."
          /** They gave it back just now: what comes of it is in the chat, which a phone doesn't show beside. */
          let gave = false
          let gone: ReturnType<typeof setTimeout> | undefined
          const done = button("Give it back", "primary", () => {
            sink.blur()
            say({ done: true })
            gave = true
            clearTimeout(gone)
            gone = setTimeout(() => {
              gave = false
              show()
            }, 20_000)
          })
          state_.append(says, forget, done)
          const stage = el("div", "browser-stage relative min-h-0 flex-1 overflow-hidden bg-stage")
          const picture = el("canvas", "browser-picture block touch-none select-none")
          picture.setAttribute("role", "img")
          picture.setAttribute("aria-label", "The browser's page")
          const note = el("p", "browser-note absolute inset-x-0 top-0 p-4 text-13 text-muted")
          // Text of 16px: under it, Safari on a phone zooms the page in.
          const sink = el("input", "browser-sink pointer-events-none absolute opacity-0")
          sink.style.fontSize = "16px"
          sink.type = "text"
          sink.autocapitalize = "off"
          sink.autocomplete = "off"
          sink.spellcheck = false
          sink.setAttribute("autocorrect", "off")
          sink.setAttribute("aria-label", "What you type on the page")
          stage.append(picture, sink, note)
          node.replaceChildren(bar, state_, stage)

          // ---- the picture ----------------------------------------------------------------------

          const touch = matchMedia("(pointer: coarse)").matches
          const size = () => ({
            w: stage.clientWidth,
            h: stage.clientHeight,
            scale: Math.min(2, Math.ceil(devicePixelRatio)),
            touch,
          })
          /** How much smaller than the page the picture is. */
          const scale = () =>
            state ? Math.min(1, stage.clientWidth / state.w, stage.clientHeight / state.h) : 1
          const fit = () => {
            if (!state) return
            picture.style.width = `${state.w * scale()}px`
            // As the page is, should it not have taken the size it was given.
            const shape = picture.width > 0 ? picture.height / picture.width : state.h / state.w
            picture.style.height = `${state.w * scale() * shape}px`
          }
          const paint = picture.getContext("2d")!
          let drawing: Promise<void> = Promise.resolve()
          const draw = (bytes: ArrayBuffer) => {
            drawing = drawing
              .then(() => createImageBitmap(new Blob([bytes], { type: "image/jpeg" })))
              .then((bitmap) => {
                if (picture.width !== bitmap.width || picture.height !== bitmap.height) {
                  picture.width = bitmap.width
                  picture.height = bitmap.height
                  fit()
                }
                paint.drawImage(bitmap, 0, 0)
                say({ got: 1 })
                bitmap.close()
                note.hidden = true
              })
              .catch(() => {})
          }
          const show = () => {
            const mine = state?.held === true
            const waits = !mine && state?.waits === true
            const thanks = !mine && !waits && gave
            state_.hidden = !mine && !waits && !thanks
            done.hidden = !mine
            take.className = buttonClass(waits ? "primary" : "secondary")
            // While the browser and the page say different things of where it is.
            const lost = mine && state?.open === true && state.url === ""
            says.textContent = lost
              ? "Where this page is can't be told just now. Type nothing of yours into it."
              : waits
                ? "Your agent needs you here. Take over, do what it asked for, and give the browser back."
                : thanks
                  ? "Thank you. Your agent has the browser again, and answers in the chat."
                  : `You have the browser. The agent neither sees nor touches it.${
                      // Said until there is one; from then on the button that forgets stands here.
                      state?.kept === true
                        ? ""
                        : " Your agents can use a sign-in you make here until you forget it, in Settings › Connections."
                    }`
            says.classList.toggle("text-warn", lost)
            address_.placeholder = lost ? "Address unknown" : ""
            forget.hidden = !mine || state?.kept !== true
            take.hidden = mine || state === undefined || state.other
            back.hidden = !mine
            keys.hidden = !mine || !touch
            address_.readOnly = !mine
            if (document.activeElement !== address_) address_.value = state?.url ?? ""
            picture.hidden = state?.open !== true
            if (state && !state.open) {
              note.hidden = false
              note.textContent = state.other
                ? "Another agent has the browser. There is one, and it comes here once this agent uses it."
                : mine || state.opens
                  ? "Opening the page…"
                  : byOwnClock(
                      state.why ??
                        "The browser is closed, as nobody was using it. Your agent opens it when it needs it, or press Take over.",
                    )
            }
            fit()
          }

          /** Steps of a scroll or a drag are gathered, and told once for each turn of the screen. */
          let step: { wheel?: { x: number; y: number; dx: number; dy: number }; move?: object } = {}
          let turning = 0
          const flush = () => {
            cancelAnimationFrame(turning)
            turning = 0
            const { wheel, move } = step
            step = {}
            if (wheel) say({ wheel })
            if (move) say({ drag: move })
          }
          const gather = (next: typeof step) => {
            const { wheel } = step
            step = {
              ...step,
              ...next,
              ...(next.wheel && wheel
                ? {
                    wheel: {
                      ...next.wheel,
                      dx: wheel.dx + next.wheel.dx,
                      dy: wheel.dy + next.wheel.dy,
                    },
                  }
                : {}),
            }
            if (turning === 0) turning = requestAnimationFrame(flush)
          }

          // ---- the person's hands -----------------------------------------------------------------

          const at = (event: { clientX: number; clientY: number }) => {
            const box = picture.getBoundingClientRect()
            return {
              x: Math.round((event.clientX - box.x) / scale()),
              y: Math.round((event.clientY - box.y) / scale()),
            }
          }
          const fresh = () => {
            sink.value = filler
            sink.setSelectionRange(filler.length, filler.length)
          }
          let was = filler
          const clear = () => {
            fresh()
            was = filler
          }
          /** The keyboard for the field that is tapped: only inside the tap itself does a phone show it. */
          const keyboardFor = (x: number, y: number) => {
            const field = fields.find(
              (one) => x >= one.x && x <= one.x + one.w && y >= one.y && y <= one.y + one.h,
            )
            if (!field) {
              if (touch) sink.blur()
              else sink.focus({ preventScroll: true })
              return
            }
            sink.type = field.kind === "password" ? "password" : "text"
            sink.inputMode =
              field.kind === "number"
                ? "numeric"
                : field.kind === "password"
                  ? "text"
                  : (field.kind as "text")
            sink.style.left = `${field.x * scale()}px`
            sink.style.top = `${field.y * scale()}px`
            clear()
            sink.focus({ preventScroll: true })
          }
          let down:
            | {
                x: number
                y: number
                id: number
                moved: boolean
                at: number
                lastX: number
                lastY: number
              }
            | undefined
          let lastTap = { at: 0, x: 0, y: 0 }
          picture.addEventListener("pointerdown", (event) => {
            if (!state?.held || down) return
            event.preventDefault()
            picture.setPointerCapture(event.pointerId)
            const point = at(event)
            down = {
              ...point,
              id: event.pointerId,
              moved: false,
              at: Date.now(),
              lastX: point.x,
              lastY: point.y,
            }
          })
          picture.addEventListener("pointermove", (event) => {
            if (!down || event.pointerId !== down.id) return
            const point = at(event)
            if (!down.moved && Math.hypot(point.x - down.x, point.y - down.y) < 8) return
            if (event.pointerType === "touch") {
              // A finger moves the page. Held still first, it drags: what a slider captcha wants.
              if (!down.moved && Date.now() - down.at > 350) {
                say({ drag: { type: "down", x: down.x, y: down.y } })
                dragging = true
              }
              if (dragging) gather({ move: { type: "move", ...point } })
              else
                gather({
                  wheel: {
                    x: down.x,
                    y: down.y,
                    dx: down.lastX - point.x,
                    dy: down.lastY - point.y,
                  },
                })
            } else {
              if (!down.moved) {
                say({ drag: { type: "down", x: down.x, y: down.y } })
                dragging = true
              }
              gather({ move: { type: "move", ...point } })
            }
            down = { ...down, moved: true, lastX: point.x, lastY: point.y }
          })
          let dragging = false
          const up = (event: PointerEvent) => {
            if (!down || event.pointerId !== down.id) return
            const point = at(event)
            flush()
            if (dragging) say({ drag: { type: "up", ...point } })
            else if (!down.moved && event.type === "pointerup") {
              const twice =
                Date.now() - lastTap.at < 400 &&
                Math.hypot(point.x - lastTap.x, point.y - lastTap.y) < 12
              lastTap = { at: twice ? 0 : Date.now(), ...point }
              keyboardFor(point.x, point.y)
              say({ tap: { ...point, n: twice ? 2 : 1 } })
            }
            dragging = false
            down = undefined
          }
          picture.addEventListener("pointerup", up)
          picture.addEventListener("pointercancel", up)
          picture.addEventListener(
            "wheel",
            (event) => {
              if (!state?.held) return
              event.preventDefault()
              gather({ wheel: { ...at(event), dx: event.deltaX, dy: event.deltaY } })
            },
            { passive: false },
          )
          // What came into the hidden field is told as what changed: a phone's keyboard replaces
          // words as well as it adds letters.
          let composing = false
          const typed = () => {
            if (composing) return
            const now = sink.value
            let same = 0
            while (same < was.length && same < now.length && was[same] === now[same]) same++
            for (let n = same; n < was.length; n++) say({ key: "Backspace" })
            if (now.length > same) say({ text: now.slice(same) })
            was = now
            if (now.length < 3 || now.length > 200) clear()
          }
          sink.addEventListener("input", typed)
          sink.addEventListener("compositionstart", () => (composing = true))
          sink.addEventListener("compositionend", () => {
            composing = false
            typed()
          })
          const passed = new Set([
            "Enter",
            "Tab",
            "Escape",
            "Delete",
            "ArrowLeft",
            "ArrowRight",
            "ArrowUp",
            "ArrowDown",
            "Home",
            "End",
            "PageUp",
            "PageDown",
          ])
          sink.addEventListener("keydown", (event) => {
            // Throne's own shortcuts don't hear what is typed on a page.
            event.stopPropagation()
            if (
              !passed.has(event.key) ||
              event.metaKey ||
              event.ctrlKey ||
              event.altKey ||
              event.isComposing
            )
              return
            event.preventDefault()
            say({ key: event.shiftKey ? `Shift+${event.key}` : event.key })
            clear()
          })

          // ---- the line to it ---------------------------------------------------------------------

          /** Whether somebody can see it: no picture is made for a tab that isn't shown. */
          const looks = () => stage.clientWidth > 0 && !document.hidden
          const look = () => {
            if (looks()) return connect()
            const before = socket
            socket = undefined
            told = ""
            before?.close()
          }
          const connect = () => {
            if (over || socket || !looks()) return
            const url = new URL("/ws/browser", location.href)
            url.protocol = url.protocol === "https:" ? "wss:" : "ws:"
            url.searchParams.set("agent", address)
            const next = new WebSocket(url)
            next.binaryType = "arraybuffer"
            socket = next
            next.addEventListener("open", () => {
              wait = 500
              if (stage.clientWidth > 0) say({ size: size() })
            })
            next.addEventListener("message", ({ data }) => {
              if (data instanceof ArrayBuffer) return draw(data)
              const said = JSON.parse(String(data)) as Partial<State> & {
                fields?: ReadonlyArray<Field>
                trouble?: string
              }
              if (said.fields) fields = said.fields
              else if (said.trouble) {
                note.hidden = false
                note.textContent = said.trouble
              } else {
                state = said as State
                show()
              }
            })
            next.addEventListener("close", () => {
              if (socket !== next) return
              socket = undefined
              setTimeout(connect, wait)
              wait = Math.min(wait * 2, 15_000)
            })
          }
          // Its size is the page's: told once it stands still, and not for a keyboard that came up.
          let settle: ReturnType<typeof setTimeout> | undefined
          let told = ""
          const shown = new ResizeObserver(() => {
            look()
            fit()
            clearTimeout(settle)
            settle = setTimeout(() => {
              const now = size()
              if (now.w === 0 || now.h === 0 || (touch && document.activeElement === sink)) return
              const text = JSON.stringify(now)
              if (text === told) return
              if (socket?.readyState !== WebSocket.OPEN) return
              told = text
              say({ size: now })
            }, 200)
          })
          shown.observe(stage)
          document.addEventListener("visibilitychange", look)
          show()
          connect()
          return () => {
            over = true
            clearTimeout(settle)
            shown.disconnect()
            document.removeEventListener("visibilitychange", look)
            socket?.close()
          }
        }),
        (end) => Effect.sync(end),
      ),
    ),
)
