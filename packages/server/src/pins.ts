// What the person pinned to the sidebar, in the order they put it in, shared
// by every device of theirs: kv `pins` (`ownKey`), a list of keys. A terminal's key is its address
// (t7, macmini/t2); a bot's is `bot:<name>`. A terminal's pin goes when its
// terminal does (closed, or marked done: a resumed one is a new terminal); a
// bot's when the bot is deleted.
import type { Db } from "@throne/chat-server/pg"
import { Schema as S } from "effect"
import { ownKey } from "./people.ts"
import { action, ActionError, type ThroneAction } from "./actions.ts"

/** A bot's pin key. Addresses never hold a colon, so the two never meet. */
export const botPin = (name: string): string => `bot:${name}`

/** The bot a pin key names, or undefined for a terminal's. */
export const botOfPin = (key: string): string | undefined =>
  key.startsWith("bot:") ? key.slice(4) : undefined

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
   * Pins one at the end, or unpins it; a pin already there keeps its place.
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
            : [...before, key]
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
          (await this.read(key)).map((one) => (one === from ? to : one)),
          key,
        )
      return this.all()
    })
  }

  /**
   * Puts the pins in a new order: the keys given first, in that order, then
   * every pin they leave out (one made meanwhile) in the order it had. A key
   * that is not pinned is passed over: it pins nothing.
   */
  reorder(
    keys: ReadonlyArray<string>,
    gone: (key: string) => boolean = () => false,
  ): Promise<ReadonlyArray<string>> {
    return this.db.tx(async () => {
      const before = (await this.all()).filter((one) => !gone(one))
      const given = [...new Set(keys)].filter((one) => before.includes(one))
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
}): ReadonlyArray<ThroneAction> => [
  action({
    name: "list_pins",
    description:
      "What is pinned to the sidebar, above Agents, in the person's order: agents and terminals by address, bots as bot:<name>. Shared by every device.",
    method: "GET",
    path: "pins",
    run: async () => ({ pins: await deps.pins.all() }),
  }),
  action({
    name: "pin_agent",
    description:
      "Pin an agent or terminal to the sidebar (pinned: true), at the end of what is pinned, or unpin it (false). A pin goes when its terminal does.",
    method: "POST",
    path: "pins",
    input: S.Struct({
      terminal: S.String.annotate({ description: "Its address: t7, or macmini/t2." }),
      pinned: S.Boolean,
    }),
    run: async ({ terminal: address, pinned }) => {
      if (botOfPin(address) !== undefined) throw new ActionError("no such terminal", 404)
      if (pinned && !deps.live(address)) throw new ActionError("no such terminal", 404)
      return { pins: await deps.pins.set(address, pinned, deps.gone()) }
    },
  }),
  action({
    name: "pin_bot",
    description:
      "Pin a bot to the sidebar (pinned: true), at the end of what is pinned, or unpin it (false). Its pin is bot:<name>, and goes when the bot is deleted.",
    method: "POST",
    path: "pins/bot",
    input: S.Struct({ name: S.String, pinned: S.Boolean }),
    run: async ({ name, pinned }) => {
      if (pinned && !deps.bots().includes(name)) throw new ActionError("no such bot", 404)
      return { pins: await deps.pins.set(botPin(name), pinned, deps.gone()) }
    },
  }),
  action({
    name: "reorder_pins",
    description:
      "Set the order of what is pinned to the sidebar (every device): the pins given first, in that order, then every pin left out, in the order it had. A key that is not pinned is passed over. Returns the pins in their new order.",
    method: "PUT",
    path: "pins",
    input: S.Struct({
      pins: S.Array(S.String).annotate({ description: "Pin keys, as list_pins gives them." }),
    }),
    run: async ({ pins: keys }) => {
      if (keys.length > 500) throw new ActionError("at most 500 pins")
      return { pins: await deps.pins.reorder(keys, deps.gone()) }
    },
  }),
]
