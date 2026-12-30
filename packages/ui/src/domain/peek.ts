import { Schema } from "effect"

/**
 * What a peek (shell/Peek.ts) is of, by its row's menu target (`agent:<id>`,
 * `bot:<name>`), and how far along it is. `closed` is one put away with the
 * pointer still on its button: it does not come back until the pointer has left,
 * and is `away` once it has gone from the screen. `leaving` is on its way out,
 * still drawn while it dissolves.
 */
export const Peek = Schema.Struct({
  target: Schema.String,
  stage: Schema.Literals(["waiting", "shown", "kept", "closed", "away", "leaving"]),
  /** On its way out after it was kept: its backdrop goes with it. */
  held: Schema.optionalKey(Schema.Boolean),
  /** The folded rail's menu it was opened from, which stays open beside it. */
  from: Schema.optionalKey(Schema.String),
})
export type Peek = typeof Peek.Type

/** Whether a peek is on screen. */
export const peekOpen = (peek: Peek | null): peek is Peek & { readonly stage: "shown" | "kept" } =>
  peek !== null && (peek.stage === "shown" || peek.stage === "kept")

/** Whether a peek is dissolving: drawn, but over. */
export const peekEnding = (
  peek: Peek | null,
): peek is Peek & { readonly stage: "closed" | "leaving" } =>
  peek !== null && (peek.stage === "closed" || peek.stage === "leaving")

/** Whether a folded rail's menu is held open by the peek opened from it. */
export const peekHolds = (peek: Peek | null, menu: string): boolean =>
  peek?.from === menu && (peek.stage === "waiting" || peekOpen(peek))

/** A peek put away, still drawn while it dissolves. */
export const endPeek = (peek: Peek, stage: "closed" | "leaving"): Peek => ({
  target: peek.target,
  stage,
  held: peek.stage === "kept" || peek.held === true,
  ...(peek.from === undefined ? {} : { from: peek.from }),
})

/** A page's peek once the person goes elsewhere: one on screen leaves, any other is over. */
export const leavePeek = (peek: Peek | null): Peek | null =>
  peekOpen(peek) || peekEnding(peek) ? endPeek(peek, "leaving") : null

/**
 * The peek as the page changes: one put away with the pointer still on its button waits
 * for the pointer to leave it, any other is over.
 */
export const turnPeek = (peek: Peek | null): Peek | null =>
  peek?.stage === "closed" || peek?.stage === "away" ? peek : leavePeek(peek)

/** The target of a page's own peek, by the page's key (an agent's id, `bot:<name>`). */
export const peekTarget = (page: string): string =>
  page.startsWith("bot:") ? page : `agent:${page}`
