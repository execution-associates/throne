import { HtmlLocator, HtmlScene } from "effect/ui/html/testing"
import { describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { LookAgain, LookAtChrome, OwnChromeMessage, OwnChromePanel } from "./OwnChromePanel.ts"

describe("Settings › Connections › Your own Chrome", () => {
  it.effect("says where the extension is had, and how it stands once it is there", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(OwnChromePanel, {})
      const get = "https://chromewebstore.google.com/detail/abc"
      s.resolve(LookAtChrome, OwnChromeMessage.Looked({ own: { stands: "missing", get } }))
      s.expect(HtmlLocator.role("link", { name: "Get the extension" })).toHaveAttribute("href", get)
      s.resolve(LookAgain, OwnChromeMessage.Looked({ own: { stands: "off", get } }))
      s.expect(HtmlLocator.role("status")).toHaveText(/^Off in this browser/)
      s.resolve(LookAgain, OwnChromeMessage.Looked({ own: { stands: "on", get } }))
      s.expect(HtmlLocator.role("status")).toHaveText(/^On in this browser/)
      s.resolve(LookAgain, OwnChromeMessage.Looked({ own: null }))
    }),
  )
})
