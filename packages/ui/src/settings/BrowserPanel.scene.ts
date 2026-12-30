import { HtmlLocator, HtmlScene } from "effect/ui/html/testing"
import { describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { BrowserMessage, BrowserPanel, ForgetSignIns, ReadBrowser } from "./BrowserPanel.ts"

describe("Settings › Connections › Your agents' browser", () => {
  it.effect("says how long it was open today, and forgets the sign-ins it keeps", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(BrowserPanel, {})
      const about = { minutes: 12, most: 60, kept: true }
      s.resolve(ReadBrowser, BrowserMessage.Read({ about }))
      s.expect(HtmlLocator.role("status")).toHaveText(/^It was open for 12 of the 60 minutes/)
      s.click(HtmlLocator.role("button", { name: "Forget sign-ins" })).expectExact(ForgetSignIns)
      // Nothing is said to be gone that may be there still.
      s.resolve(ForgetSignIns, BrowserMessage.Read({ about: null }))
      s.expect(HtmlLocator.role("alert")).toHaveText(/did not answer/)
      s.click(HtmlLocator.role("button", { name: "Forget sign-ins" })).expectExact(ForgetSignIns)
      s.resolve(ForgetSignIns, BrowserMessage.Read({ about: { ...about, kept: false } }))
      s.expect(HtmlLocator.role("button", { name: "Forget sign-ins" })).toBeAbsent()
    }),
  )
})
