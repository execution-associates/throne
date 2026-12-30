import { HtmlLocator, HtmlScene } from "effect/ui/html/testing"
import { describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { BrowserMessage, BrowserPanel, ForgetSignIns, ReadBrowser } from "./BrowserPanel.ts"

describe("Settings › Connections › Your agents' browser", () => {
  it.effect("says how long it was open today, and forgets the sign-ins it keeps", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(BrowserPanel, {})
      const about = { minutes: 12, most: 60, month: null, kept: true }
      s.resolve(ReadBrowser, BrowserMessage.Read({ about }))
      s.expect(HtmlLocator.role("status")).toHaveText(/^It was open for 12 of the 60 minutes/)
      s.click(HtmlLocator.role("button", { name: "Forget sign-ins" })).expectExact(ForgetSignIns)
      // Nothing is said to be gone that may be there still.
      s.resolve(ForgetSignIns, BrowserMessage.Read({ about: null }))
      s.expect(HtmlLocator.role("alert")).toHaveText(/did not answer/)
      s.click(HtmlLocator.role("button", { name: "Forget sign-ins" })).expectExact(ForgetSignIns)
      s.resolve(ForgetSignIns, BrowserMessage.Read({ about: { ...about, kept: false } }))
      s.expect(HtmlLocator.role("button", { name: "Forget sign-ins" })).toBeAbsent()
      // A month of its own, or a time that is given once.
      const until = Date.UTC(2026, 1, 1)
      for (const [month, says] of [
        [{ minutes: 100, most: 1200, until }, /This month it was 100 of 1200\.$/],
        [{ minutes: 1200, most: 1200, until }, /this month\. It works again on February 1\.$/],
        [{ minutes: 120, most: 120, until: null }, /in all\. A plan has more\.$/],
      ] as const) {
        const t = yield* HtmlScene.make(BrowserPanel, {})
        t.resolve(ReadBrowser, BrowserMessage.Read({ about: { ...about, month } }))
        t.expect(HtmlLocator.role("status")).toHaveText(says)
      }
    }),
  )
})
