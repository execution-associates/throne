// A pin made on a machine that isn't in front: what that machine said before, told again while the
// pin is being saved, must not take it off the screen.
import { expect, test } from "vitest"
import { followOthers, pinOn } from "./follow.ts"
import { Machines, type Way } from "./machines.ts"

const settle = () => new Promise((done) => setTimeout(done, 0))

/** A machine that keeps pins, and answers for them only as it is let. */
const machine = () => {
  const kept: string[] = []
  const waiting: Array<() => void> = []
  let held = false
  const way: Way = {
    open: () => ({ send: () => undefined, close: () => undefined }),
    request: async (request) => {
      const { pathname } = new URL(request.url)
      if (pathname === "/api/pins") {
        // What it has as it is asked, however late that arrives.
        const pins = [...kept]
        if (held) await new Promise<void>((done) => waiting.push(done))
        return Response.json({ pins })
      }
      return new Response("", { status: 404 })
    },
  }
  return {
    way,
    kept,
    hold: () => void (held = true),
    letGo: () => {
      held = false
      for (const done of waiting.splice(0)) done()
    },
  }
}

const page = async (one: ReturnType<typeof machine>) => {
  const all = new Machines()
  all.put({
    id: "m_frontfront",
    name: "front",
    kind: "own",
    way: one.way,
    reach: { at: "opening" },
  })
  all.put({ id: "m_otherother", name: "other", kind: "own", way: one.way, reach: { at: "open" } })
  all.bringForward("m_frontfront")
  let shown: ReadonlyArray<string> = []
  const stop = followOthers(all, (others) => {
    shown = others.find((other) => other.id === "m_otherother")!.pins
  })
  await settle()
  return { all, stop, shown: () => shown.length }
}

test("a pin stays while anything else of the page changes before the machine is read again", async () => {
  const one = machine()
  const { all, stop, shown } = await page(one)
  let saved = () => {}
  const saving = pinOn("m_otherother", "t1", true, async () => {
    await new Promise<void>((done) => (saved = done))
    one.kept.push("t1")
    return true
  })
  all.change({ pins: ["m_otherother!t1"] })
  await settle()
  expect(shown()).toBe(1)
  saved()
  expect(await saving).toBe(true)
  await settle()
  expect(shown()).toBe(1)
  stop()
})

test("an answer from before the pin says nothing of it", async () => {
  const one = machine()
  one.hold()
  const { stop, shown } = await page(one)
  await pinOn("m_otherother", "t1", true, async () => {
    one.kept.push("t1")
    return true
  })
  one.letGo()
  await settle()
  await settle()
  expect(shown()).toBe(1)
  stop()
})
