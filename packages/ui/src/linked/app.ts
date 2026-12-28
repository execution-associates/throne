// What the app does for its own page (desktop/src-tauri/src/link/mod.rs). No other page may ask.
import { Channel, invoke } from "@tauri-apps/api/core"
import { fromBase64url } from "@throne/link"
import { sixWords } from "@throne/link/words"
import type { OpenSession } from "./wire.ts"

export interface Machine {
  readonly id: string
  readonly name: string
}
export interface Told {
  readonly site: string | null
  readonly signed_in: boolean
  readonly machines: ReadonlyArray<Machine>
  readonly in_keystore: boolean
}
export interface Seen {
  readonly id: string
  readonly online: boolean
  readonly since: number | null
}

export const state = () => invoke<Told>("link_state")
export const signIn = (address: string) => invoke<string>("link_sign_in", { address })
export const signedIn = () => invoke<boolean>("link_signed_in")
export const signOut = () => invoke("link_sign_out")
export const seen = () => invoke<ReadonlyArray<Seen>>("link_seen")
export const forget = (id: string) => invoke("link_forget", { id })

export const pair = async (typed: string) => {
  const met = await invoke<{
    name: string
    machine_key: string
    app_key: string
    binding: string
  }>("link_pair", { typed })
  return {
    name: met.name,
    words: sixWords({
      machineKey: fromBase64url(met.machine_key),
      appKey: fromBase64url(met.app_key),
      binding: fromBase64url(met.binding),
    }),
  }
}
export const answer = (same: boolean) => invoke("link_pair_answer", { same })
export const paired = () => invoke<Machine>("link_pair_end")

/** Most of what goes to the app at once: a little of a large upload, all of what was typed. */
const batchBytes = 1024 * 1024

/** Sessions with one machine. */
export const sessions =
  (id: string): OpenSession =>
  async ({ plain, over }) => {
    const heard = new Channel<ArrayBuffer | { over: true }>()
    heard.onmessage = (message) =>
      message instanceof ArrayBuffer ? plain(new Uint8Array(message)) : over()
    const number = await invoke<number>("link_open", { id, heard })
    // One call at a time, so that messages reach the app in the order they were said.
    const waiting: Uint8Array[] = []
    let sending = false
    const flush = async () => {
      if (sending) return
      sending = true
      try {
        while (waiting.length > 0) {
          let size = 0
          let count = 0
          while (count < waiting.length && (count === 0 || size < batchBytes))
            size += 4 + waiting[count++]!.byteLength
          const batch = new Uint8Array(size)
          const view = new DataView(batch.buffer)
          let at = 0
          for (const one of waiting.splice(0, count)) {
            view.setUint32(at, one.byteLength)
            batch.set(one, at + 4)
            at += 4 + one.byteLength
          }
          await invoke("link_send", batch, { headers: { link: String(number) } })
        }
      } catch {
        waiting.length = 0
        void invoke("link_shut", { number })
      } finally {
        sending = false
      }
    }
    return {
      send: (one) => {
        waiting.push(one)
        void flush()
      },
      // What was said last goes first: the word that a page is locked, say.
      close: () =>
        void flush().then(() => setTimeout(() => void invoke("link_shut", { number }), 50)),
    }
  }
