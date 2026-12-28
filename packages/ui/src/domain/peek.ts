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

/** The target of a page's own peek, by the page's key (an agent's id, `bot:<name>`). */
export const peekTarget = (page: string): string =>
  page.startsWith("bot:") ? page : `agent:${page}`
