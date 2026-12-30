import { HtmlLocator, HtmlScene } from "effect/ui/html/testing"
import { describe, it } from "@effect/vitest"
import { Effect } from "effect"
import {
  OwnChromeLine,
  OwnChromeLineMessage,
  ReadAgain,
  ReadLets,
  TurnLets,
} from "./OwnChromeLine.ts"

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
  it.effect(
    "a line that couldn't be read is asked for again, and a tick that wasn't taken stands",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(OwnChromeLine, { ask: "a1" })
        s.resolve(ReadLets, OwnChromeLineMessage.Failed({ was: null }))
        s.expect(HtmlLocator.role("checkbox")).toBeAbsent()
        s.resolve(ReadAgain, OwnChromeLineMessage.Read({ lets: true }))
        s.click(HtmlLocator.role("checkbox")).expectExact(TurnLets)
        s.resolve(TurnLets, OwnChromeLineMessage.Failed({ was: true }))
        s.expect(HtmlLocator.role("checkbox")).toBeChecked()
        s.expect(HtmlLocator.role("alert")).toHaveText("Throne didn't take that just now.")
        s.resolve(ReadAgain, OwnChromeLineMessage.Read({ lets: true }))
        s.expect(HtmlLocator.role("alert")).toBeAbsent()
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
