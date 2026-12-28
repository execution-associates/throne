import { Schema } from "effect"

/**
 * What a peek (shell/Peek.ts) is of, by its row's menu target (`agent:<id>`,
 * `bot:<name>`), and how far along it is. `closed` is one put away with the
 * pointer still on its button: it does not come back until the pointer has left.
 */
export const Peek = Schema.Struct({
  target: Schema.String,
  stage: Schema.Literals(["waiting", "shown", "kept", "closed"]),
})
export type Peek = typeof Peek.Type
