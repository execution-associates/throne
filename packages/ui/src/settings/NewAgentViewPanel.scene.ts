import { HtmlLocator, HtmlScene } from "effect/ui/html/testing"
import { assert, it } from "@effect/vitest"
import { Effect } from "effect"
import {
  LoadDefaultHarness,
  LoadDefaultMachine,
  LoadNewAgentView,
  LoadOwnModel,
  LoadOwnServer,
  NewAgentViewPanel,
  NewAgentViewPanelMessage as M,
  SaveDefaultHarness,
  SaveDefaultMachine,
  SaveOwnServer,
} from "./NewAgentViewPanel.ts"

it.effect(
  "the default machine saves independently of the view and rolls back a failed change",
  () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(NewAgentViewPanel, {
        core: "local",
        machines: [
          { name: "laptop", state: "connected", target: "laptop", via: false, temporary: false },
        ],
      })
      s.resolve(LoadDefaultMachine, M.ReceivedMachine({ machine: "" })).resolve(
        LoadNewAgentView,
        M.SucceededLoad({ view: "chat" }),
      )
      s.resolve(LoadDefaultHarness, M.ReceivedHarness({ harness: "omp" }))
      s.resolve(LoadOwnServer, M.ReceivedServer({ on: true }))
      s.resolve(LoadOwnModel, M.ReceivedOwnModel({ model: "" }))
      s.click(HtmlLocator.role("radio", { name: "Off" }))
      assert.deepStrictEqual(s.pending[0]?.command.args, { on: false })
      s.resolve(SaveOwnServer, M.ReceivedServer({ on: false }))
      const agent = HtmlLocator.role("combobox", { name: "Default agent" })
      s.expect(agent).toHaveValue("omp")
      s.change(agent, "claude")
      assert.deepStrictEqual(s.pending[0]?.command.args, { harness: "claude" })
      s.resolve(SaveDefaultHarness, M.ReceivedHarness({ harness: "claude" }))
      s.expect(agent).toHaveValue("claude")
      const field = HtmlLocator.role("combobox", { name: "Default machine" })
      s.change(field, "laptop")
      assert.deepStrictEqual(s.pending[0]?.command.args, { machine: "laptop" })
      s.resolve(SaveDefaultMachine, M.ReceivedMachine({ machine: "laptop" }))
      s.expect(field).toHaveValue("laptop")
      s.change(field, "")
      assert.deepStrictEqual(s.pending[0]?.command.args, { machine: null })
      s.resolve(SaveDefaultMachine, M.MachineFailed({ reason: "Offline" }))
      s.expect(field).toHaveValue("laptop")
      s.expect(HtmlLocator.role("alert")).toHaveText("Offline")
    }),
)

it.effect("where the agents are throne's own, the model that they run on is named", () =>
  Effect.gen(function* () {
    const s = yield* HtmlScene.make(NewAgentViewPanel, { core: "cloud", machines: [], open: "new" })
    s.resolve(LoadDefaultMachine, M.ReceivedMachine({ machine: "" }))
      .resolve(LoadNewAgentView, M.SucceededLoad({ view: "chat" }))
      .resolve(LoadDefaultHarness, M.ReceivedHarness({ harness: "claude-sdk" }))
      .resolve(LoadOwnModel, M.ReceivedOwnModel({ model: "model-tide" }))
      .resolve(LoadOwnServer, M.ReceivedServer({ on: true }))
    s.expect(HtmlLocator.role("group", { name: "Default agent" })).toHaveText(
      "Throne's own agent, on model-tide",
    )
    s.expect(HtmlLocator.role("link", { name: /New agents/ })).toHaveText(
      /model-tide on cloud, opens on Chat/,
    )
    s.expect(HtmlLocator.role("combobox", { name: "Default agent" })).toBeAbsent()
  }),
)

it.effect("a cloud machine's page speaks of no program that it can't run", () =>
  Effect.gen(function* () {
    const held = globalThis as { __throneLink?: unknown }
    held.__throneLink = { cloud: true }
    yield* Effect.addFinalizer(() => Effect.sync(() => void delete held.__throneLink))
    const s = yield* HtmlScene.make(NewAgentViewPanel, { core: "cloud", machines: [] })
    s.resolve(LoadDefaultMachine, M.ReceivedMachine({ machine: "" }))
      .resolve(LoadNewAgentView, M.SucceededLoad({ view: "chat" }))
      .resolve(LoadDefaultHarness, M.ReceivedHarness({ harness: "claude-sdk" }))
      .resolve(LoadOwnModel, M.ReceivedOwnModel({ model: "model-tide" }))
      .resolve(LoadOwnServer, M.ReceivedServer({ on: true }))
    s.expect(
      HtmlLocator.role("radiogroup", { name: "Whether agents get Throne's own MCP server" }),
    ).toBeAbsent()
  }),
)
