// A Chat's microphone: Claude Code's own voice input, in its terminal behind the Chat. A
// stream to that terminal holds Space and carries the sound (terminal/talk.ts), and what
// it wrote at its prompt is taken from there into the Chat's field.
import type { TerminalNotice } from "@throne/protocol"
import { Mount } from "effect/ui"
import { Effect, Queue, Schema, Stream } from "effect"
import { editorDraft } from "../client.ts"
import { termSocket } from "../linux/shell.ts"
import { pageMicrophone } from "../terminal/microphone.ts"
import { showLevel, talker, talkPresses, unheard, writingMs } from "../terminal/talk.ts"

export type VoiceReport =
  | {
      readonly on: boolean
      /** From the press until the words are the field's own. */
      readonly busy: boolean
      readonly status: string
      /** What is heard so far. */
      readonly words: string
      /** The Chat was only just opened: what an earlier one was at is over. */
      readonly fresh?: boolean
      /** What was said could not be had: nothing is sent without it. */
      readonly failed?: boolean
    }
  | { readonly heard: string }

const readEveryMs = 400
/** How often its words are read as it listens. */
const followEveryMs = 150
/** How long what was said may take to be written at the prompt. */
const longestMs = 6000
const noteMs = 5000

const left = "What you said is still at Claude Code's prompt. Look in Terminal before you send."

/** What came of a dictation whose Chat was left meanwhile: its words, or none to be had. */
export type LeftVoice = { readonly heard: string } | "failed"
const leaving = new Map<string, Promise<LeftVoice | undefined>>()
/** Sent and then left before its words were in: they come here. Undefined when the Chat had them itself. */
export const leftVoice = (address: string): Promise<LeftVoice | undefined> =>
  leaving.get(address) ?? Promise.resolve(undefined)

/** On the button, whose data say the terminal's size, Claude Code's mode and a dialog that is open. */
export const ChatVoice = Mount.makeStream(
  "ChatVoice",
  { args: { address: Schema.String } },
  (node: HTMLElement, { address }) =>
    Stream.callback<VoiceReport>(
      Effect.fnUntraced(function* (queue) {
        yield* Effect.acquireRelease(
          Effect.sync(() => {
            const report = (value: VoiceReport) => {
              if (!gone) Queue.offerUnsafe(queue, value)
            }
            const space = new TextEncoder().encode(" ")
            let socket: ReturnType<typeof termSocket> | undefined
            /** From the press until what was said is in the field: what is on then is this press's. */
            let on = false
            let gone = false
            /** The Chat went after its Send: what was said is still waited for. */
            let finishing = false
            let settle: (left: LeftVoice | undefined) => void = () => undefined
            let turn = 0
            let note: ReturnType<typeof setTimeout> | undefined
            let busy = false
            let status = ""
            let words = ""
            const tell = () => report({ on, busy, status, words })
            const say = (now: string, stays = true) => {
              clearTimeout(note)
              status = now
              tell()
              if (!stays) note = setTimeout(() => say(""), noteMs)
            }
            /** Nothing is on its way to the field any more. */
            const over = (now: string, stays = true, failed = false) => {
              busy = false
              words = ""
              clearTimeout(note)
              if (gone) return settle(failed ? "failed" : { heard: "" })
              if (failed) report({ on, busy, status: now, words, failed })
              say(now, stays)
              settle(undefined)
            }
            const show = (text: string) => {
              if (text === words) return
              words = text
              tell()
            }
            const readPrompt = async () => {
              const read = await editorDraft(address)
              return read.ok && read.value.status === "ok" ? read.value.text : undefined
            }
            /** Without the Spaces that were typed as it began to listen again. */
            const wordsOf = (text: string) => text.trim().replace(/ {2,}/g, " ")
            /** Shows the words as Claude Code hears them. */
            const follow = async (mine: number) => {
              const listening = () => on && mine === turn && !gone
              const had = await before
              while (listening()) {
                // Sent as it is said: what was said until now goes.
                if (node.dataset["sending"] === "true") return stop()
                const text = await readPrompt()
                if (!listening()) return
                if (text !== undefined && text.trim() !== had.trim()) show(wordsOf(text))
                await new Promise((done) => setTimeout(done, followEveryMs))
              }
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
            /** Pressed again before the last words were in: they are taken with these. */
            let carried = false
            /** Why there is nothing to take. */
            let missed: string | undefined
            /** The stream went as it listened: what was said until then is still being written. */
            let dropped = false
            const mic = pageMicrophone.attach({
              send,
              buffered: () =>
                socket && "bufferedAmount" in socket ? Number(socket.bufferedAmount) : 0,
              level: (level) => {
                talk.level(level)
                showLevel(node, level)
              },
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
              if (carried) void take(turn)
              else over("")
            }

            /** Moves what is at the prompt into the Chat, once it is written there whole. */
            const take = async (mine: number) => {
              const current = () => mine === turn && (!gone || finishing)
              say(missed ?? "Writing it down", !missed)
              const had = await before
              // What Claude Code shows as it listens is not yet what it makes of it.
              const whole = performance.now() + (missed && !dropped ? 0 : writingMs)
              const until = whole + (missed && words === "" ? readEveryMs * 3 : longestMs)
              let last: string | undefined
              let seen = words !== ""
              while (current() && performance.now() < until) {
                await new Promise((done) => setTimeout(done, readEveryMs))
                const text = await readPrompt()
                if (!current()) return
                const settled = text !== undefined && text === last && performance.now() > whole
                last = text
                if (text === undefined || text === had) continue
                const said = text.trim() !== had.trim()
                if (said && text.trim() !== "") {
                  seen = true
                  show(wordsOf(text))
                }
                if (!settled || (said && text.trim() === "")) continue
                // Spaces alone, typed where nothing listened, are taken back.
                const left = said ? "" : had
                const change = { expected: text, text: left, cursor: left.length }
                const taken = await editorDraft(address, change)
                if (!taken.ok || taken.value.status !== "ok") continue
                if (!said) break
                if (gone && !finishing) {
                  // The Chat went meanwhile: they stay where they were said.
                  await editorDraft(address, { expected: "", text, cursor: text.length })
                  return
                }
                words = ""
                if (gone) {
                  close()
                  return settle({ heard: wordsOf(text) })
                }
                report({ heard: wordsOf(text) })
                if (current()) {
                  close()
                  over(missed ?? "", !missed)
                }
                return
              }
              if (!current()) return
              close()
              // The prompt could not be read, or its words not taken: they are still there.
              if (last === undefined || !["", had.trim()].includes(last.trim()))
                return over(seen ? left : (missed ?? left), true, true)
              // Set to send by itself, Claude Code has sent it, and its prompt is empty.
              const sent = seen || node.dataset["mode"] === "tap"
              over(missed ?? (sent ? "" : "Nothing was heard."), false)
            }

            const start = () => {
              // Sent, and its last words are still to come: the next message is not begun yet.
              if (node.dataset["sending"] === "true") return
              carried = busy
              turn += 1
              close()
              if (!carried) {
                const { promise, resolve } = Promise.withResolvers<LeftVoice | undefined>()
                leaving.set(address, promise)
                settle = resolve
              }
              on = busy = true
              missed = undefined
              dropped = false
              // In the press itself: a phone gives the microphone to nothing else.
              mic.press()
              say("Starting microphone")
              if (!carried) before = readPrompt().then((text) => text ?? "")
              void follow(turn)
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
                if (socket !== next || !on) return
                const began = talk.start(
                  node.dataset["mode"] === "tap" ? "tap" : "hold",
                  () => node.dataset["blocked"] !== "true",
                )
                if (began) return
                on = false
                close()
                over("Answer the card first, then talk.", false, true)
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
                if (!was) return
                missed = "The connection dropped. Try again."
                dropped = true
                void take(turn)
              }
            }
            // Left as it recorded, it is off now.
            report({ on, busy, status, words, fresh: true })
            const release = talkPresses(node, {
              on: () => on,
              turn: (now) => (now ? start() : stop()),
            })
            return () => {
              release()
              clearTimeout(note)
              gone = true
              finishing = busy && node.dataset["sending"] === "true"
              // Sent already: it stops here, and what was said goes with it (`leftVoice`).
              if (finishing) return stop()
              on = false
              talk.hush()
              close()
              settle(undefined)
            }
          }),
          (end) => Effect.sync(end),
        )
      }),
    ),
)
