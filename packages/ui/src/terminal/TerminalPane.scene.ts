import { HtmlScene } from "effect/ui/html/testing"
import { Locator } from "effect/ui/testing"
import { describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { AttachTerminal, TerminalPane } from "./TerminalPane.ts"

describe("TerminalPane", () => {
  // That it goes once the screen is drawn is the pins journey's (packages/server/e2e).
  it.effect("says it is loading until its stream has joined", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(TerminalPane, {
        address: "t1",
        watching: false,
        cols: 0,
        rows: 0,
      })
      s.expectMount(AttachTerminal({ address: "t1", watching: false, cols: 0, rows: 0 }))
      s.expect(Locator.text("Loading the terminal…")).toExist()
    }),
  )
})
