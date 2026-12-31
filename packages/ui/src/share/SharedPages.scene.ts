import { HtmlLocator, HtmlScene } from "effect/ui/html/testing"
import { describe, it } from "@effect/vitest"
import { Effect } from "effect"
import {
  ChangeShared,
  CopyLink,
  LookAt,
  ReadShared,
  SharedMessage as M,
  SharedPage,
  SharedPanel,
} from "./SharedPages.ts"

const props = { page: "t1", id: "abc", title: "Tides", phone: false }
const url = "https://k3.pages.example/secret/"
const one = {
  page: "f00",
  title: "Tides",
  url,
  state: "shown" as const,
  scripts: "run" as const,
  at: 1,
  opened: { today: 1, all: 12 },
  pane: "t1",
  id: "abc",
}
const button = (name: string) => HtmlLocator.role("button", { name })

describe("a page shared by a link", () => {
  it.effect("goes out on a press, gives its link, and ends", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(SharedPage, props)
      s.resolve(ReadShared, M.Loaded({ data: { can: true, shared: [] } }))
      s.click(button("Share"))
      s.resolve(ReadShared, M.Loaded({ data: { can: true, shared: [] } }))
      // Nothing goes out before it was seen what that is.
      s.expect(button("Share this page")).toBeDisabled()
      const ready = {
        files: ["index.html", "look/a.css"],
        from: "/files/shop",
        left: [".env"],
        elsewhere: false,
        sum: "s1",
      }
      s.resolve(LookAt, M.Looked({ ready }))
      s.expect(HtmlLocator.role("dialog")).toHaveText(
        /2 files from \/files\/shop: index\.html, look\/a\.css/,
      )
      s.expect(HtmlLocator.role("dialog")).toHaveText(/may hold a key: \.env/)
      // It changed meanwhile: it is looked at anew.
      s.click(button("Share this page"))
      s.resolve(ChangeShared, M.Failed({ error: "The page changed." }))
      s.expect(button("Share this page")).toBeDisabled()
      s.resolve(LookAt, M.Looked({ ready: { ...ready, sum: "s2" } }))
      s.expect(HtmlLocator.role("dialog")).toHaveText(/Anybody who has the link will see this page/)
      s.click(button("Share this page"))
      s.resolve(ChangeShared, M.Loaded({ data: { can: true, shared: [one] } }))
      s.expect(HtmlLocator.role("status")).toHaveText("Opened 12 times, 1 of them today.")
      s.click(button("Copy link"))
      s.resolve(CopyLink, M.Copied({ url }))
      s.expect(button("Copied")).toExist()
      // Without its scripts: it counts as it is shared again, and then stands.
      const runs = HtmlLocator.role("switch", { name: /^Run its scripts/ })
      s.click(runs)
      s.click(button("Share it as it is now")).expectExact(ChangeShared)
      const off = { ...one, scripts: "off" as const }
      s.resolve(ChangeShared, M.Loaded({ data: { can: true, shared: [off] } }))
      s.expect(runs).toExist()
      const none = { ...one, scripts: "none" as const }
      s.click(button("Share it as it is now"))
      s.resolve(ChangeShared, M.Loaded({ data: { can: true, shared: [none] } }))
      s.expect(runs).toBeAbsent()
      s.click(button("End it"))
      s.resolve(ChangeShared, M.Loaded({ data: { can: true, shared: [] } }))
      s.expect(button("End it")).toBeAbsent()
    }),
  )
  it.effect("an uncertain publication says it is being checked and avoids a second upload", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(SharedPage, props)
      const data = { can: true, shared: [] }
      s.resolve(ReadShared, M.Loaded({ data }))
      s.click(button("Share"))
      s.resolve(ReadShared, M.Loaded({ data }))
      s.resolve(
        LookAt,
        M.Looked({
          ready: { files: ["index.html"], from: "test", left: [], elsewhere: false, sum: "s1" },
        }),
      )
      s.click(button("Share this page"))
      s.resolve(ChangeShared, M.Checking())
      s.resolve(ReadShared, M.Loaded({ data }))
      s.expect(HtmlLocator.role("status")).toHaveText(/checking whether the link was published/)
      s.expect(button("Share this page")).toBeDisabled()
    }),
  )
  it.effect("a publication that waits is named and cancelled, in the tab and in Connections", () =>
    Effect.gen(function* () {
      const waiting = { page: "f00", title: "Tides", private: false, pane: "t1", id: "abc" }
      const data = { can: true, shared: [], waiting: [waiting] }
      const gone = { can: true, shared: [], waiting: [] }
      const s = yield* HtmlScene.make(SharedPage, props)
      s.resolve(ReadShared, M.Loaded({ data }))
      s.click(button("Waiting"))
      s.resolve(ReadShared, M.Loaded({ data }))
      s.resolve(
        LookAt,
        M.Looked({
          ready: { files: ["index.html"], from: "test", left: [], elsewhere: false, sum: "s1" },
        }),
      )
      s.expect(HtmlLocator.role("status")).toHaveText(/Waiting to be published/)
      s.expect(button("Share this page")).toBeAbsent()
      // The site is down: it is cancelled, and why that isn't all stays.
      s.click(button("Cancel publishing"))
      s.resolve(ChangeShared, M.Failed({ error: "Publishing is cancelled. No answer." }))
      s.resolve(ReadShared, M.Loaded({ data: gone }))
      s.expect(HtmlLocator.role("dialog")).toHaveText(/Publishing is cancelled\. No answer\./)
      s.expect(button("Cancel publishing")).toBeAbsent()

      const panel = yield* HtmlScene.make(SharedPanel, {})
      panel.resolve(ReadShared, M.Loaded({ data }))
      panel.expect(HtmlLocator.role("status")).toHaveText(/Waiting to be published/)
      panel.click(button("Cancel publishing Tides"))
      panel.resolve(ChangeShared, M.Loaded({ data: gone }))
      panel.expect(button("Cancel publishing Tides")).toBeAbsent()
    }),
  )
  it.effect("offers nothing where nothing can be shared, and says when a link shows nothing", () =>
    Effect.gen(function* () {
      const none = yield* HtmlScene.make(SharedPage, props)
      none.resolve(ReadShared, M.Loaded({ data: { can: false, shared: [] } }))
      none.expect(button("Share")).toBeAbsent()
      const s = yield* HtmlScene.make(SharedPanel, {})
      s.resolve(
        ReadShared,
        M.Loaded({ data: { can: false, shared: [{ ...one, state: "stopped" as const }] } }),
      )
      s.expect(HtmlLocator.role("status")).toHaveText(/have stopped it\. The link opens nothing/)
      s.expect(button("Copy link")).toBeAbsent()
      s.expect(button("End Tides")).toExist()
    }),
  )
})
