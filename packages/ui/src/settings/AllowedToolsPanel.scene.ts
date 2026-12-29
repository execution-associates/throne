import { HtmlLocator, HtmlScene } from "effect/ui/html/testing"
import { Locator } from "effect/ui/testing"
import { afterAll, assert, beforeAll, describe, it } from "@effect/vitest"
import { Effect } from "effect"
import {
  AllowedToolsPanel,
  AllowedToolsPanelMessage as M,
  LoadAllowedTools,
  SaveAllowedTools,
} from "./AllowedToolsPanel.ts"
import { setSaid } from "../machines/machines.ts"
import { SettingsSectionEvents } from "./events.ts"
import {
  LoadModelKey,
  ModelKeyPanel,
  ModelKeyPanelMessage as K,
  SaveModelKey,
} from "./ModelKeyPanel.ts"

// A throne on no machine, which says that it has these.
beforeAll(() => setSaid(["GET agents/allowed-tools", "PUT agents/model-key"]))
afterAll(() => setSaid(undefined))

const button = (name: string) => HtmlLocator.role("button", { name })
const loaded = {
  ask: true,
  tools: ["update_doc"],
  asked: [
    { name: "create_doc", about: "Create a doc." },
    { name: "update_doc", about: "Change a doc." },
  ],
}

describe("Settings › Agents › Ask before acting", () => {
  it.effect("is off until it is turned on, and only then has tools to choose", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(AllowedToolsPanel, { open: "allowed-tools" })
      s.resolve(LoadAllowedTools, M.Loaded({ loaded: { ...loaded, ask: false } }))
      s.expect(Locator.text("Off")).toExist()
      s.expect(HtmlLocator.role("switch", { name: /^create_doc/ })).toBeAbsent()
      s.click(HtmlLocator.role("switch", { name: "Ask before acting" })).expectExact(
        SaveAllowedTools,
      )
      assert.deepStrictEqual(s.pending[0]?.command.args, { ask: true, tools: ["update_doc"] })
      s.resolve(SaveAllowedTools, M.Saved({ ask: true, tools: ["update_doc"] }))
      s.expect(HtmlLocator.role("switch", { name: /^create_doc/ })).toExist()
    }),
  )
  it.effect("shows what is given away, and gives and takes back one at a time", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(AllowedToolsPanel, { open: "allowed-tools" })
      s.resolve(LoadAllowedTools, M.Loaded({ loaded }))
      s.expect(Locator.text("On, but for 1 tool")).toExist()
      s.click(HtmlLocator.role("switch", { name: /^create_doc/ })).expectExact(SaveAllowedTools)
      assert.deepStrictEqual(s.pending[0]?.command.args, {
        ask: true,
        tools: ["update_doc", "create_doc"],
      })
      s.resolve(SaveAllowedTools, M.Saved({ ask: true, tools: ["update_doc", "create_doc"] }))
      s.expect(Locator.text("On, but for 2 tools")).toExist()
      // Refused, it shows what is so, and why.
      s.click(HtmlLocator.role("switch", { name: /^update_doc/ })).expectExact(SaveAllowedTools)
      s.resolve(SaveAllowedTools, M.Failed({ reason: "Only the person allows this." }))
      s.resolve(LoadAllowedTools, M.Loaded({ loaded }))
      s.expect(HtmlLocator.role("alert")).toHaveText("Only the person allows this.")
      s.expect(Locator.text("On, but for 1 tool")).toExist()
    }),
  )
})

describe("Settings › Models › Your own key", () => {
  it.effect("is typed, kept, never shown, and removed", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ModelKeyPanel, { open: "model-key" })
      s.resolve(LoadModelKey, K.Loaded({ set: false }))
      s.expect(button("Save")).toHaveAttribute("disabled", "")
      s.type(HtmlLocator.label("API key"), " sk-ant-1 ")
      s.click(button("Save")).expectExact(SaveModelKey)
      assert.deepStrictEqual(s.pending[0]?.command.args, { key: "sk-ant-1" })
      s.resolve(SaveModelKey, K.SucceededSave({ set: true })).emitted(
        SettingsSectionEvents.Noticed({ text: "Agents now run on your key." }),
      )
      s.expect(Locator.text("In use")).toExist()
      s.expect(HtmlLocator.label("API key")).toHaveAttribute("type", "password")
      s.click(button("Remove it")).expectExact(SaveModelKey)
      assert.deepStrictEqual(s.pending[0]?.command.args, { key: "" })
      s.resolve(SaveModelKey, K.SucceededSave({ set: false })).emitted(
        SettingsSectionEvents.Noticed({ text: "Your key is removed." }),
      )
      s.expect(Locator.text("Not set")).toExist()
    }),
  )
})
