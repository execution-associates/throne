import type { MessageLog } from "effect/ui"
import { Dialog } from "effect/ui/kit"
import { describe, expect, it } from "vitest"
import { type Traced, traceModals } from "./modalLog.ts"

const typed = {
  type: "keydown",
  at: 90,
  key: "s",
  focus: "textarea.prompt",
  trusted: true,
}

/** What is told of these entries, as the runtime would record them. */
const traced = (...entries: ReadonlyArray<Record<string, unknown>>) => {
  const told: Array<Traced> = []
  const log = traceModals(
    (type) => (type === undefined || type === "keydown" ? typed : undefined),
    (one) => told.push(one),
  )
  for (const entry of entries)
    log.record({ at: 100, session: "s", path: "/App", ...entry } as unknown as MessageLog.Entry)
  return told
}
const dialog = {
  component: Dialog,
  instance: 7,
  path: "/App/Picker[base:/home/me/repo]/Dialog[new]",
}
const update = {
  _tag: "Update",
  component: { definition: { name: "App" } },
  instance: 1,
  commands: [],
}
const opened = { ...dialog, _tag: "Mounted", props: { open: true }, commands: [] }

describe("traceModals", () => {
  it("says unknown, never nothing, when no cause was seen, and keeps the last key to itself", () => {
    const [one] = traced({ ...opened, seq: 5 })
    expect(one).toMatchObject({ event: "opened", trigger: "unknown", chain: [] })
    expect(one).toMatchObject({ modal: "Dialog[new]", path: "/App/Picker" })
    expect(one?.before).toMatchObject({ type: "keydown", ago: 10 })
    expect(one?.before).not.toHaveProperty("key")
    // The same for a cause this has let go of.
    expect(traced({ ...opened, seq: 5, causedBy: 1 })[0]?.trigger).toBe("unknown")
  })

  it("does not take a step on the way for the beginning", () => {
    const [one] = traced(
      {
        ...update,
        seq: 2,
        source: { _tag: "Command", name: "Load", issued: { seq: 1, index: 0 } },
        message: { _tag: "Loaded" },
      },
      { ...opened, seq: 3, causedBy: 2 },
    )
    expect(one).toMatchObject({ trigger: "unknown", chain: ["command Load > App.Loaded"] })
  })

  it("goes back from a command's answer to the key that asked", () => {
    const [one] = traced(
      {
        ...update,
        seq: 1,
        source: {
          _tag: "Subscription",
          name: "effect/ui/html/document",
          key: "",
          deps: ["keydown"],
        },
        message: { _tag: "Asked", text: "private" },
        commands: [{}],
      },
      {
        ...update,
        seq: 2,
        source: { _tag: "Command", name: "Load", issued: { seq: 1, index: 0 } },
        message: { _tag: "Loaded" },
      },
      { ...opened, seq: 3, causedBy: 2 },
    )
    expect(one).toMatchObject({
      trigger: "key",
      input: { key: "s" },
      chain: ["keydown > App.Asked", "command Load > App.Loaded"],
    })
    expect(JSON.stringify(one)).not.toContain("private")
  })

  it("tells of a modal that stays mounted only as it opens and closes", () => {
    const server = { ...update, seq: 1, source: { _tag: "Subscription", name: "fleet", key: "" } }
    const set = (seq: number, open: boolean) => ({
      ...dialog,
      _tag: "PropsChanged",
      seq,
      at: 100 + seq,
      causedBy: 1,
      props: { open },
    })
    const told = traced(
      server,
      { ...opened, props: { open: false }, seq: 2, causedBy: 1 },
      set(3, true),
      set(4, true),
      set(9, false),
      { ...dialog, _tag: "Unmounted", seq: 10 },
    )
    expect(told.map((one) => [one.event, one.trigger, one.openFor])).toEqual([
      ["opened", "subscription fleet", undefined],
      ["closed", "subscription fleet", 6],
    ])
  })
})
