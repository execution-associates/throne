// What a browser keeps for the link: the machines it was let in to, each with this browser's own
// key for it. The keys are WebCrypto's and not extractable, so no script can read one, this page's
// own included: it can only be asked to agree on a secret. Whoever copies the browser's files may
// still get at them, which is why the machine asks for the passkey as well.
import { type HeldKey, heldKey } from "@throne/link"

export interface KeptMachine {
  /** The site's account it is in. */
  readonly user: string
  readonly id: string
  readonly name: string
  /** The machine's public key, pinned when the six words were compared. */
  readonly key: Uint8Array<ArrayBuffer>
  readonly own: CryptoKeyPair
}
/** This browser's leave to use the site's relay, for one account. It opens no machine. */
export interface KeptToken {
  readonly user: string
  readonly token: string
}

const database = () =>
  new Promise<IDBDatabase>((resolve, reject) => {
    const asked = indexedDB.open("throne-open", 2)
    asked.onupgradeneeded = ({ oldVersion }) => {
      if (oldVersion < 1) {
        asked.result.createObjectStore("machines", { keyPath: ["user", "id"] })
        asked.result.createObjectStore("tokens", { keyPath: "user" })
      }
      if (oldVersion < 2) asked.result.createObjectStore("tickets", { autoIncrement: true })
    }
    asked.onsuccess = () => resolve(asked.result)
    asked.onerror = () => reject(asked.error ?? new Error("this browser keeps nothing"))
  })

type Store = "machines" | "tokens" | "tickets"
const run = async <T>(
  name: Store,
  mode: IDBTransactionMode,
  ask: (store: IDBObjectStore) => IDBRequest,
): Promise<T> => {
  const db = await database()
  try {
    return await new Promise<T>((resolve, reject) => {
      const change = db.transaction(name, mode)
      const asked = ask(change.objectStore(name))
      change.oncomplete = () => resolve(asked.result as T)
      change.onerror = change.onabort = () => reject(change.error ?? asked.error)
    })
  } finally {
    db.close()
  }
}

export const machinesOf = async (user: string): Promise<ReadonlyArray<KeptMachine>> =>
  (await run<KeptMachine[]>("machines", "readonly", (store) => store.getAll())).filter(
    (one) => one.user === user,
  )
export const keepMachine = (machine: KeptMachine) =>
  run<unknown>("machines", "readwrite", (store) => store.put(machine))
export const dropMachine = (user: string, id: string) =>
  run<unknown>("machines", "readwrite", (store) => store.delete([user, id]))
export const tokenOf = (user: string) =>
  run<KeptToken | undefined>("tokens", "readonly", (store) => store.get(user))
export const keepToken = (token: KeptToken) =>
  run<unknown>("tokens", "readwrite", (store) => store.put(token))
export const dropToken = (user: string) =>
  run<unknown>("tokens", "readwrite", (store) => store.delete(user))

/**
 * What the machine gave this browser to come back with, for a page loaded anew: each good for
 * once, with this browser's own key, and only as long as the machine's own times allow.
 */
interface KeptTicket {
  readonly machine: string
  readonly ticket: string
}
/** Takes one out, so that no other tab finds the same; the rest too when `all`. */
const takeTickets = async (machine: string, all: boolean): Promise<string | undefined> => {
  const db = await database()
  try {
    return await new Promise((resolve, reject) => {
      let found: string | undefined
      const change = db.transaction("tickets", "readwrite")
      const walk = change.objectStore("tickets").openCursor(null, "prev")
      walk.onsuccess = () => {
        const at = walk.result
        if (!at) return
        const kept = at.value as KeptTicket
        if (kept.machine === machine) {
          found ??= kept.ticket
          at.delete()
          if (!all) return
        }
        at.continue()
      }
      change.oncomplete = () => resolve(found)
      change.onerror = change.onabort = () => reject(change.error ?? new Error("not read"))
    })
  } finally {
    db.close()
  }
}
export const takeTicket = (machine: string) => takeTickets(machine, false)
export const dropTickets = (machine: string) => takeTickets(machine, true)
export const keepTicket = (machine: string, ticket: string) =>
  run<unknown>("tickets", "readwrite", (store) => store.add({ machine, ticket }))

export const newOwnKey = async (): Promise<CryptoKeyPair> => {
  try {
    return (await crypto.subtle.generateKey("X25519", false, ["deriveBits"])) as CryptoKeyPair
  } catch {
    // No other way is taken: a key that a script can read is not one to open a machine with.
    throw new Error("old-browser")
  }
}

/** A kept key as the handshake uses it. */
export const usable = async ({ publicKey, privateKey }: CryptoKeyPair): Promise<HeldKey> =>
  heldKey(new Uint8Array(await crypto.subtle.exportKey("raw", publicKey)), async (remote) => {
    const theirs = await crypto.subtle.importKey("raw", remote, "X25519", false, [])
    // Refused by the browser when it comes out as nothing.
    return new Uint8Array(
      await crypto.subtle.deriveBits({ name: "X25519", public: theirs }, privateKey, 256),
    )
  })

/**
 * The name a machine goes by here, or why it is not taken. An id is one key's for good: another
 * key under it is another machine that would take its place. The app has the same rule
 * (desktop/src-tauri/src/link/mod.rs, `place`).
 */
export const place = (
  kept: ReadonlyArray<Pick<KeptMachine, "id" | "name" | "key">>,
  offered: { readonly id: string; readonly name: string; readonly key: Uint8Array },
): string => {
  if (!/^m_[\w-]{16}$/.test(offered.id)) throw new Error("not-a-machine")
  const known = kept.find((one) => one.id === offered.id)
  if (known) {
    if (known.key.every((byte, at) => byte === offered.key[at])) return known.name
    throw new Error(
      `This is not ${known.name}, though it says that it is. Nothing was connected, and ${known.name} is as it was.`,
    )
  }
  const plain =
    offered.name
      .normalize("NFKC")
      .replaceAll(/[^\p{L}\p{N} .,'()_-]/gu, "")
      .trim()
      .slice(0, 60) || "a machine with no name"
  const taken = (name: string) => kept.some((one) => one.name.toLowerCase() === name.toLowerCase())
  if (!taken(plain)) return plain
  for (let number = 2; ; number++) {
    const name = `${plain} (another, ${number})`
    if (!taken(name)) return name
  }
}
