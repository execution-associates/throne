import { assert, describe, it } from "@effect/vitest"
import type { UpdateState } from "@throne/protocol"
import { Effect } from "effect"
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing"
import {
  ThroneUpdatesMessage as M,
  ThroneUpdatesPanel,
  ThroneUpdatesRequest as Request,
} from "./ThroneUpdatesPanel.ts"

const release: UpdateState = {
  current: "13.9.0",
  latest: "13.10.0",
  notes: "Faster search.",
  url: "https://example.org/releases/v13.10.0",
  mode: "service",
  checks: true,
  unverified: null,
  enabled: false,
  days: [1, 2, 3, 4, 5],
  time: "04:00",
  zone: "UTC",
  waitDays: 0,
  dismissed: null,
  checkingError: null,
  verificationError: null,
  checkedAt: 1,
  busy: false,
  failed: false,
  result: null,
  owner: true,
}
const button = (name: string) => HtmlLocator.role("button", { name })
const automatic = HtmlLocator.role("switch", { name: /Automatic updates/ })
const row = HtmlLocator.role("region", { name: "Throne updates" })
const body = (args: unknown) => JSON.parse((args as { body: string }).body)

describe("Throne updates", () => {
  it.effect("dismissing the note names this release and keeps the next one visible", () =>
    Effect.gen(function* () {
      const note = HtmlLocator.role("link", { name: "View update" })
      const s = yield* HtmlScene.make(ThroneUpdatesPanel, { note: true })
      s.resolve(Request, M.Loaded({ view: release }))
      s.expect(note).toHaveAttribute("href", "/settings/server/updates")
      s.click(button("Dismiss update")).expectExact(Request)
      assert.deepStrictEqual(body(s.pending[0]!.command.args), {
        action: "dismiss",
        version: release.latest,
      })
      const view = { ...release, dismissed: release.latest }
      s.resolve(Request, M.Loaded({ view }))
      s.expect(note).toBeAbsent()
      const next = yield* HtmlScene.make(ThroneUpdatesPanel, { note: true })
      next.resolve(Request, M.Loaded({ view: { ...view, latest: "14.0.0", mode: "readonly" } }))
      next.expect(note).toExist()
    }),
  )

  it.effect("confirms a specific release and treats a lost update reply as a reconnect", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ThroneUpdatesPanel, { open: "updates" })
      s.resolve(Request, M.Loaded({ view: release }))
      s.expect(row).toHaveText(/Faster search/)
      s.expect(HtmlLocator.role("link", { name: "Release notes" })).toHaveAttribute(
        "href",
        release.url,
      )
      s.click(button("Update now"))
      assert.strictEqual(s.pending.length, 0)
      s.expect(row).toHaveText(/about a minute.*agents will keep running/)
      s.click(button("Update now")).expectExact(Request)
      assert.deepStrictEqual(body(s.pending[0]!.command.args), {
        action: "update",
        version: release.latest,
      })
      s.resolve(Request, M.Failed({ reason: "offline", offline: true }))
      s.expect(row).toHaveText(/Reconnecting/)
      s.expect(button("Update now")).toBeAbsent()
    }),
  )

  it.effect("a machine that waits says how old a release must be", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ThroneUpdatesPanel, { open: "updates" })
      s.resolve(Request, M.Loaded({ view: { ...release, waitDays: 3 } }))
      s.expect(row).toHaveText(/once it is 3 days old. Major releases always wait/)
    }),
  )

  it.effect("Sunday is zero and a major release always waits", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ThroneUpdatesPanel, { open: "updates" })
      s.resolve(Request, M.Loaded({ view: release }))
      s.click(automatic).expectExact(Request)
      assert.deepStrictEqual(body(s.pending[0]!.command.args), { action: "save", enabled: true })
      s.resolve(Request, M.Loaded({ view: { ...release, enabled: true, latest: "14.0.0" } }))
      s.expect(row).toHaveText(/major release/)
      s.click(button("Sun"))
      s.type(HtmlLocator.role("textbox", { name: "Timezone" }), "Europe/Berlin")
      s.submit(HtmlLocator.role("form", { name: "When Throne updates run" })).expectExact(Request)
      assert.deepStrictEqual(body(s.pending[0]!.command.args), {
        action: "save",
        days: [0, 1, 2, 3, 4, 5],
        time: "04:00",
        zone: "Europe/Berlin",
      })
      s.resolve(Request, M.Failed({ reason: "Could not save.", offline: false }))
      s.expect(HtmlLocator.role("alert")).toHaveText(/Could not save/)
    }),
  )

  it.effect("turning checks off hides cached releases and disables updates", () =>
    Effect.gen(function* () {
      const checks = HtmlLocator.role("switch", { name: /Check for new versions/ })
      const s = yield* HtmlScene.make(ThroneUpdatesPanel, { open: "updates" })
      s.resolve(Request, M.Loaded({ view: { ...release, enabled: true } }))
      s.click(checks).expectExact(Request)
      assert.deepStrictEqual(body(s.pending[0]!.command.args), { action: "save", checks: false })
      const view = { ...release, checks: false }
      s.resolve(Request, M.Loaded({ view }))
      s.expect(row).toHaveText(/won’t contact GitHub/)
      s.expect(button("Check now")).toBeDisabled()
      s.expect(automatic).toBeDisabled()
      s.expect(button("Update now")).toBeAbsent()
      s.expect(HtmlLocator.role("link", { name: "Release notes" })).toBeAbsent()
      const note = yield* HtmlScene.make(ThroneUpdatesPanel, { note: true })
      note.resolve(Request, M.Loaded({ view }))
      note.expect(HtmlLocator.role("link", { name: "View update" })).toBeAbsent()
      s.click(checks).expectExact(Request)
      assert.deepStrictEqual(body(s.pending[0]!.command.args), { action: "save", checks: true })
      s.resolve(Request, M.Loaded({ view: release }))
    }),
  )

  it.effect("Now and Settings let the owner retry automatic updates after a failed probe", () =>
    Effect.gen(function* () {
      for (const note of [true, false]) {
        const s = yield* HtmlScene.make(ThroneUpdatesPanel, { open: "updates", note })
        s.resolve(Request, M.Loaded({ view: release }))
        assert.strictEqual(s.pending.length, 0)
        s.click(automatic).expectExact(Request)
        const view = { ...release, verificationError: "Check the clock and try again." }
        s.resolve(Request, M.Loaded({ view }))
        s.expect(HtmlLocator.role("alert")).toHaveText(/Check the clock/)
        if (!note) s.expect(button("Update now")).toExist()
        s.click(automatic).expectExact(Request)
        assert.deepStrictEqual(body(s.pending[0]!.command.args), { action: "save", enabled: true })
        s.resolve(Request, M.Loaded({ view: { ...release, enabled: true } }))
        s.expect(HtmlLocator.role("alert")).toBeAbsent()
      }
    }),
  )

  it.effect("missing proof requires a fresh confirmation for that version", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ThroneUpdatesPanel, { open: "updates" })
      s.resolve(Request, M.Loaded({ view: release }))
      s.click(button("Update now"))
      s.expect(row).toHaveText(/Verify and install/)
      s.click(button("Update now")).expectExact(Request)
      assert.deepStrictEqual(body(s.pending[0]!.command.args), {
        action: "update",
        version: release.latest,
      })
      s.resolve(Request, M.Loaded({ view: { ...release, unverified: release.latest } }))
      assert.strictEqual(s.pending.length, 0)
      s.expect(row).toHaveText(/could run malicious code/)
      s.click(button("Cancel"))
      assert.strictEqual(s.pending.length, 0)
      s.click(button("Update now"))
      s.click(button(`Install unverified ${release.latest}`)).expectExact(Request)
      assert.deepStrictEqual(body(s.pending[0]!.command.args), {
        action: "update",
        version: release.latest,
        unverified: true,
      })
      s.resolve(Request, M.Loaded({ view: { ...release, busy: true } }))
    }),
  )

  it.effect("only an owner with a supported install can update", () =>
    Effect.gen(function* () {
      for (const view of [
        { ...release, owner: false },
        { ...release, mode: "source" as const },
        { ...release, mode: "readonly" as const },
        { ...release, mode: "legacy" as const },
        { ...release, mode: "unsupported" as const },
        { ...release, mode: "cloud" as const },
      ]) {
        const s = yield* HtmlScene.make(ThroneUpdatesPanel, { open: "updates" })
        s.resolve(Request, M.Loaded({ view }))
        s.expect(button("Update now")).toBeAbsent()
        s.expect(automatic).toBeAbsent()
        if (view.mode === "legacy") s.expect(row).toHaveText(/install.sh/)
        if (view.mode === "unsupported")
          s.expect(row).toHaveText(/service account name or home path/)
        if (view.mode === "cloud")
          s.expect(HtmlLocator.role("status")).toHaveText("Kept up to date for you")
      }
    }),
  )
})
