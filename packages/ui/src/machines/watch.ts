// The other machines as the app reads them, for as long as it is on screen.
import { Effect, Queue, Stream } from "effect"
import type { FrontMachine, OtherMachine, PageKept } from "../domain/others.ts"
import { namesOf, type Outcome, setHearOutcome } from "./known.ts"
import { followOthers } from "./follow.ts"
import { machines } from "./machines.ts"

export interface Beside {
  readonly front: FrontMachine | null
  readonly others: ReadonlyArray<OtherMachine>
  readonly order: ReadonlyArray<string>
  readonly names: Readonly<Record<string, string>>
  readonly page: PageKept
}

export const besideChanges: Stream.Stream<Beside> = Stream.callback<Beside>(
  Effect.fnUntraced(function* (changes) {
    const all = machines()
    if (!all) return
    yield* Effect.acquireRelease(
      Effect.sync(() =>
        followOthers(all, (others) => {
          const front = all.front()
          Queue.offerUnsafe(changes, {
            front: front ? { id: front.id, name: front.name, kind: front.kind } : null,
            others,
            order: all.list().map((one) => one.id),
            names: namesOf(all),
            page: all.page(),
          })
        }),
      ),
      (stop) => Effect.sync(stop),
    )
  }),
)

/** What came of what was sent before this app began. */
export const outcomes: Stream.Stream<Outcome> = Stream.callback<Outcome>((changes) =>
  Effect.acquireRelease(
    Effect.sync(() => setHearOutcome((one) => void Queue.offerUnsafe(changes, one))),
    () => Effect.sync(() => setHearOutcome(undefined)),
  ),
)
