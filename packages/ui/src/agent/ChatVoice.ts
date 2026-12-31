// A Chat's microphone: Claude Code's own voice input, in its terminal behind the Chat. A
// stream to that terminal holds Space and carries the sound (terminal/talk.ts), and what
// it wrote at its prompt is taken from there into the Chat's field.
import type { TerminalNotice } from "@throne/protocol"
import { Mount } from "effect/ui"
import { Effect, Queue, Schema, Stream } from "effect"
import { editorDraft } from "../client.ts"
import { termSocket } from "../linux/shell.ts"
import { pageMicrophone } from "../terminal/microphone.ts"
import { talker, talkPresses, unheard, writingMs } from "../terminal/talk.ts"

export type VoiceReport =
  | { readonly on: boolean; readonly status: string }
  | { readonly heard: string }

const readEveryMs = 400
/** How long what was said may take to be written at the prompt. */
const longestMs = 6000
const noteMs = 5000

/** On the button, whose data say the terminal's size, Claude Code's mode and a dialog that is open. */
export const ChatVoice = Mount.makeStream(
  "ChatVoice",
  { args: { address: Schema.String } },
  (node: HTMLElement, { address }) =>
    Stream.callback<VoiceReport>(
      Effect.fnUntraced(function* (queue) {
        yield* Effect.acquireRelease(
          Effect.sync(() => {
            const report = (value: VoiceReport) => Queue.offerUnsafe(queue, value)
            const space = new TextEncoder().encode(" ")
            let socket: ReturnType<typeof termSocket> | undefined
            /** From the press until what was said is in the field: what is on then is this press's. */
            let on = false
            let gone = false
            let turn = 0
            let note: ReturnType<typeof setTimeout> | undefined
            const say = (status: string, stays = true) => {
              clearTimeout(note)
              report({ on, status })
              if (!stays) note = setTimeout(() => report({ on, status: "" }), noteMs)
            }
            const close = () => {
              const open = socket
              socket = undefined
              mic.reset()
              open?.close()
            }
            const send = (message: object) => {
              if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message))
            }
            /** What was at the prompt before this press. */
            let before = Promise.resolve("")
            /** Why there is nothing to take. */
            let missed: string | undefined
            const mic = pageMicrophone.attach({
              send,
              buffered: () =>
                socket && "bufferedAmount" in socket ? Number(socket.bufferedAmount) : 0,
              show: (status) => {
                if (!on || !status) return
                if (status !== "Recording" && status !== "Starting microphone") missed = status
                talk.said(status)
                if (on) say(status)
              },
            })
            const talk = talker({
              space: () => {
                if (socket?.readyState !== WebSocket.OPEN) return false
                socket.send(space)
                return true
              },
              held: () => mic.held(),
              cut: () => mic.reset(),
              unheard: () => {
                missed = unheard
              },
              changed: (now) => {
                if (now || !on) return
                on = false
                // After `unheard`, which says so in the same breath.
                queueMicrotask(() => void take(turn))
              },
            })
            const stop = () => {
              if (!on) return
              talk.stop()
              // Let go before its stream was there: nothing was said.
              if (!on) return
              on = false
              close()
              say("")
            }

            /** Moves what is at the prompt into the Chat, once it is written there whole. */
            const take = async (mine: number) => {
              const current = () => mine === turn && !gone
              say(missed ?? "Writing it down", !missed)
              const had = await before
              // What Claude Code shows as it listens is not yet what it makes of it.
              const whole = performance.now() + (missed ? 0 : writingMs)
              const until = whole + (missed ? readEveryMs * 3 : longestMs)
              let last: string | undefined
              let seen = false
              while (current() && performance.now() < until) {
                await new Promise((done) => setTimeout(done, readEveryMs))
                const read = await editorDraft(address)
                if (!current()) return
                const text = read.ok && read.value.status === "ok" ? read.value.text : undefined
                const settled = text !== undefined && text === last && performance.now() > whole
                last = text
                if (text === undefined || text === had) continue
                const said = text.trim() !== had.trim()
                if (said && text.trim() !== "") seen = true
                if (!settled || (said && text.trim() === "")) continue
                // Spaces alone, typed where nothing listened, are taken back.
                const left = said ? "" : had
                const change = { expected: text, text: left, cursor: left.length }
                const taken = await editorDraft(address, change)
                if (!taken.ok || taken.value.status !== "ok") continue
                if (!said) break
                if (gone) {
                  // The Chat went meanwhile: they stay where they were said.
                  await editorDraft(address, { expected: "", text, cursor: text.length })
                  return
                }
                report({ heard: text.trim() })
                if (current()) {
                  close()
                  say("")
                }
                return
              }
              if (!current()) return
              close()
              // Set to send by itself, Claude Code has sent it, and its prompt is empty.
              const sent = seen || node.dataset["mode"] === "tap"
              if (!missed) say(sent ? "" : "Nothing was heard.", false)
            }

            const start = () => {
              turn += 1
              close()
              on = true
              missed = undefined
              // In the press itself: a phone gives the microphone to nothing else.
              mic.press()
              say("Starting microphone")
              before = editorDraft(address).then((read) =>
                read.ok && read.value.status === "ok" ? read.value.text : "",
              )
              const next = termSocket(
                new URLSearchParams({
                  t: address,
                  cols: node.dataset["cols"] ?? "80",
                  rows: node.dataset["rows"] ?? "24",
                  // It is not on screen here, so it keeps the size it has.
                  resumed: "1",
                }),
              )
              next.binaryType = "arraybuffer"
              socket = next
              next.onopen = () => {
                if (socket === next && on)
                  talk.start(
                    node.dataset["mode"] === "tap" ? "tap" : "hold",
                    () => node.dataset["blocked"] !== "true",
                  )
              }
              next.onmessage = (event) => {
                if (socket !== next || typeof event.data !== "string") return
                const notice = JSON.parse(event.data) as TerminalNotice
                if (notice.type !== "mic") return
                mic.notice(notice)
                talk.notice(notice.on)
              }
              next.onclose = () => {
                if (socket !== next) return
                const was = on
                on = false
                talk.hush()
                close()
                if (was) say("The connection dropped. Try again.", false)
              }
            }
            // Left as it recorded, it is off now.
            say("")
            const release = talkPresses(node, {
              on: () => on,
              turn: (now) => (now ? start() : stop()),
            })
            return () => {
              gone = true
              on = false
              release()
              clearTimeout(note)
              talk.hush()
              close()
            }
          }),
          (end) => Effect.sync(end),
        )
      }),
    ),
)
