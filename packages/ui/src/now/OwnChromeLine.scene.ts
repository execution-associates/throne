import { HtmlLocator, HtmlScene } from "effect/ui/html/testing"
import { describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { OwnChromeLine, OwnChromeLineMessage, ReadLets, TurnLets } from "./OwnChromeLine.ts"

describe("Under a question of an agent's", () => {
  it.effect(
    "the person hears that their answer opens their own Chrome, and can leave that out",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(OwnChromeLine, { ask: "a1" })
        s.resolve(ReadLets, OwnChromeLineMessage.Read({ lets: true }))
        const box = HtmlLocator.role("checkbox", {
          name: "My answer also lets it act in my own Chrome, on the sites I allowed there.",
        })
        s.expect(box).toBeChecked()
        s.click(box).expectExact(TurnLets)
        s.resolve(TurnLets, OwnChromeLineMessage.Read({ lets: false }))
      }),
  )
  it.effect("nothing is said where the answer changes nothing", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(OwnChromeLine, { ask: "a1" })
      s.resolve(ReadLets, OwnChromeLineMessage.Read({ lets: null }))
      s.expect(HtmlLocator.role("checkbox")).toBeAbsent()
    }),
  )
})
