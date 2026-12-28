// The living ground behind the app, after Spindrift's (paint.ts): one canvas under everything, drawn in the theme's colours. It
// grows in as throne opens, then only drifts: `fps` frames a second, or not at
// all, when it is one settled picture that costs nothing.
import { Mount } from "effect/ui"
import type { Html } from "effect/ui/html"
import { Effect, Schema, Stream } from "effect"
import { attachField } from "./paint.ts"

const FieldArgs = Schema.Struct({
  /** How often the settled field moves; 0 holds it still. */
  fps: Schema.Number,
  /** How grainy it is, 0 to 1 (Appearance's Texture). */
  grain: Schema.Number,
  /** Whether it bends around the pointer while that moves. */
  pointer: Schema.Boolean,
})
type FieldArgs = typeof FieldArgs.Type

/** Draws the field; a scene acknowledges it with `expectMount`. */
export const PaintField = Mount.makeStream(
  "PaintField",
  { args: FieldArgs.fields },
  (node: HTMLCanvasElement, args, changes) =>
    Stream.callback<never>(() =>
      Effect.gen(function* () {
        const field = yield* Effect.acquireRelease(
          Effect.sync(() => attachField(node, { ...args, settled: "settled" in node.dataset })),
          (field) => Effect.sync(() => field.remove()),
        )
        yield* Stream.runForEach(changes, (next) =>
          Effect.sync(() => field.update({ ...next, settled: "settled" in node.dataset })),
        ).pipe(Effect.forkScoped)
      }),
    ),
)

/**
 * The field under the whole window, with the scrim that keeps text on it readable;
 * `settled` for one more of it, under what opens over the page (a peek).
 */
export const Field = <M>(h: Html.H<M>, scrim: string, args: FieldArgs, settled = false) =>
  h.div
    .key("backdrop-field")
    .class("field-ground")
    .attr("aria-hidden", "true")
    .children(
      h.canvas
        .class("field-canvas")
        .attr("data-settled", settled ? "" : undefined)
        .onMount(PaintField(args)),
      h.div.style({ backgroundColor: scrim }),
    )
