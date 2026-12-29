// What the app does for its own page (desktop/src-tauri/src/link/mod.rs). No other page may ask.
import { Channel, invoke } from "@tauri-apps/api/core"
import { fromBase64url } from "@throne/link"
import { sixWords } from "@throne/link/words"
import type { Host, Machine, Seen } from "./host.ts"
import { onSite } from "./why.ts"
import type { OpenSession } from "./wire.ts"

interface AppTold {
  readonly site: string | null
  readonly signed_in: boolean
  readonly machines: ReadonlyArray<Machine>
  readonly in_keystore: boolean
  readonly holds_updates: boolean
}

const pair: Host["pair"] = async (typed) => {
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

/** Most of what goes to the app at once: a little of a large upload, all of what was typed. */
const batchBytes = 1024 * 1024

/** Sessions with one machine. */
const sessions =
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

export const app: Host = {
  name: "app",
  signIn: {
    at: "elsewhere",
    start: (address) => invoke<string>("link_sign_in", { address }),
    done: () => invoke<boolean>("link_signed_in"),
  },
  state: async () => {
    const { in_keystore, ...told } = await invoke<AppTold>("link_state")
    return {
      ...told,
      keys: in_keystore
        ? null
        : "This computer has no keystore that throne can use, so this app's keys are in files only you can read.",
    }
  },
  signOut: () => invoke("link_sign_out"),
  seen: () => invoke<ReadonlyArray<Seen>>("link_seen"),
  // In the person's own browser, where they are signed in to the site: this window shows no other page.
  visit: async (path) => {
    const { site } = await invoke<AppTold>("link_state")
    const url = site && onSite(path, site)
    if (url) window.open(url, "_blank")
  },
  forget: (id) => invoke("link_forget", { id }),
  holdUpdates: (hold) => invoke("link_hold_updates", { hold }),
  pair,
  answer: (same) => invoke("link_pair_answer", { same }),
  paired: () => invoke<Machine>("link_pair_end"),
  sessions,
}
