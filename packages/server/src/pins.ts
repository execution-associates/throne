// What the person pinned to the sidebar, in the order they put it in, shared
// by every device of theirs: kv `pins` (`ownKey`), a list of keys. A terminal's key is its address
// (t7, macmini/t2); a bot's is `bot:<name>`. A terminal's pin goes when its
// terminal does (closed, or marked done). A finished agent's stays while it can
// be resumed, and moves to the new terminal it is resumed or restarted in. A
// bot's goes when the bot is deleted. What is pinned in the Library is pinned there
// alone (docs.ts, library.ts): here it has only its place among the others, once
// the person moved it or something past it, as `doc:<id>` or `page:<pane>/<id>`.
import type { Db } from "@throne/chat-server/pg"
import { Schema as S } from "effect"
import { ownKey } from "./people.ts"
import { action, ActionError, type ThroneAction } from "./actions.ts"

/** A bot's pin key. Addresses never hold a colon, so the two never meet. */
export const botPin = (name: string): string => `bot:${name}`

/** The bot a pin key names, or undefined for a terminal's. */
export const botOfPin = (key: string): string | undefined =>
  key.startsWith("bot:") ? key.slice(4) : undefined

/** The keys of a doc and of a page that are pinned in the Library. */
export const docPin = (id: string): string => `doc:${id}`
export const pagePin = (pane: string, id: string): string => `page:${pane}/${id}`

/** Whether a key is a Library pin's place. */
export const isLibraryPin = (key: string): boolean => /^(doc|page):/.test(key)

/** The keys of what is pinned in the Library now. */
export const libraryPins = async (db: Db): Promise<ReadonlySet<string>> => {
  const rows = await db.all<{ key: string }>(
    `SELECT 'doc:' || id AS key FROM docs WHERE pinned_at IS NOT NULL AND deleted=0
     UNION ALL SELECT 'page:' || page || '/' || page_id AS key FROM library_pages WHERE pinned_at IS NOT NULL`,
  )
  return new Set(rows.map((one) => one.key))
}

export class Pins {
  constructor(private readonly db: Db) {}

  all(): Promise<ReadonlyArray<string>> {
    return this.read(ownKey("pins"))
  }

  private async read(key: string): Promise<ReadonlyArray<string>> {
    const row = await this.db.get<{ value: string }>("SELECT value FROM kv WHERE key = ?", key)
    if (!row) return []
    try {
      const parsed: unknown = JSON.parse(row.value)
      return Array.isArray(parsed) ? parsed.filter((one) => typeof one === "string") : []
    } catch {
      return []
    }
  }

  /**
   * Pins one at the top, or unpins it; a pin already there keeps its place.
   * `gone` says which pins are of things that no longer exist, so they drop:
   * for a terminal, only one on a machine throne can see now, since a machine
   * that is out of reach for a moment still has its terminals.
   */
  set(
    key: string,
    pinned: boolean,
    gone: (key: string) => boolean = () => false,
  ): Promise<ReadonlyArray<string>> {
    return this.db.tx(async () => {
      const before = (await this.all()).filter((one) => one === key || !gone(one))
      return this.write(
        pinned
          ? before.includes(key)
            ? before
            : [key, ...before]
          : before.filter((one) => one !== key),
      )
    })
  }

  /** Hands a pin on to another key, in the same place, in everybody's: it is done for nobody. */
  replace(from: string, to: string): Promise<ReadonlyArray<string>> {
    return this.db.tx(async () => {
      const rows = await this.db.all<{ key: string }>(
        "SELECT key FROM kv WHERE key = 'pins' OR key LIKE 'pins:%'",
      )
      for (const { key } of rows)
        await this.write(
          [...new Set((await this.read(key)).map((one) => (one === from ? to : one)))],
          key,
        )
      return this.all()
    })
  }

  /**
   * Puts the pins in a new order: the keys given first, in that order, then
   * every pin they leave out (one made meanwhile) in the order it had. A key
   * that is not pinned is passed over: it pins nothing. `library` is what is
   * pinned in the Library, which takes a place here when it is given one.
   */
  reorder(
    keys: ReadonlyArray<string>,
    gone: (key: string) => boolean = () => false,
    library: ReadonlySet<string> = new Set(),
  ): Promise<ReadonlyArray<string>> {
    return this.db.tx(async () => {
      const before = (await this.all()).filter((one) => !gone(one))
      const given = [...new Set(keys)].filter((one) => before.includes(one) || library.has(one))
      return this.write([...given, ...before.filter((one) => !given.includes(one))])
    })
  }

  private async write(
    next: ReadonlyArray<string>,
    key = ownKey("pins"),
  ): Promise<ReadonlyArray<string>> {
    await this.db.run(
      "INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
      key,
      JSON.stringify(next),
    )
    return next
  }
}

/** The pins' routes and tools. */
export const pinActions = (deps: {
  readonly pins: Pins
  readonly live: (address: string) => boolean
  readonly bots: () => ReadonlyArray<string>
  /** Which pins are of things that are gone, as of now. */
  readonly gone: () => (key: string) => boolean
  /** What is pinned in the Library, by key. */
  readonly library: () => Promise<ReadonlySet<string>>
}): ReadonlyArray<ThroneAction> => {
  /** A Library pin's place goes with its pin; the rest as `gone` says. */
  const goneOf = (library: ReadonlySet<string>) => {
    const gone = deps.gone()
    return (key: string) => (isLibraryPin(key) ? !library.has(key) : gone(key))
  }
  return [
    action({
      name: "list_pins",
      description:
        "What is pinned to the sidebar, above Agents, in the person's order: agents and terminals by address, bots as bot:<name>. What is pinned in the Library (pin_doc, pin_page) is shown there too: one the person has moved is here for its place, as doc:<id> or page:<pane>/<id>, and the rest come after these. Shared by every device.",
      method: "GET",
      path: "pins",
      run: async () => ({ pins: await deps.pins.all() }),
    }),
    action({
      name: "pin_agent",
      description:
        "Pin an agent or terminal to the sidebar (pinned: true), at the top of what is pinned, or unpin it (false). A pin goes when its terminal does, and moves with an agent resumed or restarted.",
      method: "POST",
      path: "pins",
      input: S.Struct({
        terminal: S.String.annotate({ description: "Its address: t7, or macmini/t2." }),
        pinned: S.Boolean,
      }),
      run: async ({ terminal: address, pinned }) => {
        if (botOfPin(address) !== undefined || isLibraryPin(address) || address.startsWith("chat:"))
          throw new ActionError("no such terminal", 404)
        if (pinned && !deps.live(address)) throw new ActionError("no such terminal", 404)
        return { pins: await deps.pins.set(address, pinned, goneOf(await deps.library())) }
      },
    }),
    action({
      name: "pin_bot",
      description:
        "Pin a bot to the sidebar (pinned: true), at the top of what is pinned, or unpin it (false). Its pin is bot:<name>, and goes when the bot is deleted.",
      method: "POST",
      path: "pins/bot",
      input: S.Struct({ name: S.String, pinned: S.Boolean }),
      run: async ({ name, pinned }) => {
        if (pinned && !deps.bots().includes(name)) throw new ActionError("no such bot", 404)
        return { pins: await deps.pins.set(botPin(name), pinned, goneOf(await deps.library())) }
      },
    }),
    action({
      name: "reorder_pins",
      description:
        "Set the order of what is pinned to the sidebar (every device): the pins given first, in that order, then every pin left out, in the order it had. A key that is not pinned is passed over. Returns the pins in their new order.",
      method: "PUT",
      path: "pins",
      input: S.Struct({
        pins: S.Array(S.String).annotate({
          description:
            "Pin keys, as list_pins gives them; a Library pin as doc:<id> or page:<pane>/<id>.",
        }),
      }),
      run: async ({ pins: keys }) => {
        if (keys.length > 500) throw new ActionError("at most 500 pins")
        const library = await deps.library()
        return { pins: await deps.pins.reorder(keys, goneOf(library), library) }
      },
    }),
  ]
}
