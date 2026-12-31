import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { joined, talker, type TalkMode } from "./talk.ts"

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

const pressed = (mode: TalkMode) => {
  const seen = { spaces: 0, cuts: 0, on: false, unheard: 0 }
  let may = true
  const talk = talker({
    space: () => ((seen.spaces += 1), true),
    held: () => undefined,
    cut: () => void (seen.cuts += 1),
    changed: (on) => void (seen.on = on),
    unheard: () => void (seen.unheard += 1),
  })
  talk.start(mode, () => may)
  return { seen, talk, refuse: () => void (may = false) }
}

it("held, Space repeats until it is let go", () => {
  const { seen, talk } = pressed("hold")
  talk.notice(true)
  vi.advanceTimersByTime(400)
  expect(seen.spaces).toBe(11)
  talk.stop()
  vi.advanceTimersByTime(400)
  expect(seen).toEqual({ spaces: 11, cuts: 0, on: false, unheard: 0 })
})

it("held, it goes on when what listens stopped by itself", () => {
  const { seen, talk } = pressed("hold")
  talk.notice(true)
  vi.advanceTimersByTime(4000)
  talk.notice(false)
  const before = seen.spaces
  vi.advanceTimersByTime(400)
  expect(seen.on).toBe(true)
  expect(seen.spaces).toBe(before + 10)
  talk.notice(true)
  vi.advanceTimersByTime(4000)
  expect(seen).toMatchObject({ on: true, unheard: 0 })
  talk.stop()
  expect(seen.on).toBe(false)
})

it("held, it is not taken up again once it stopped after a long silence", () => {
  const { seen, talk } = pressed("hold")
  talk.notice(true)
  vi.advanceTimersByTime(15_000)
  talk.level(0.5)
  vi.advanceTimersByTime(15_000)
  talk.notice(false)
  expect(seen.on).toBe(true)
  talk.notice(true)
  vi.advanceTimersByTime(10_000)
  talk.notice(false)
  expect(seen.on).toBe(false)
})

it("says when a dialog keeps it from beginning", () => {
  const { talk } = pressed("hold")
  expect(talk.start("hold", () => false)).toBe(false)
})

it("tapped, one Space starts it and one ends it", () => {
  const { seen, talk } = pressed("tap")
  talk.notice(true)
  vi.advanceTimersByTime(4000)
  expect(seen.spaces).toBe(1)
  talk.stop()
  expect(seen).toEqual({ spaces: 2, cuts: 0, on: false, unheard: 0 })
})

it("a tapped recording a dialog comes over is ended without a key", () => {
  const { seen, talk, refuse } = pressed("tap")
  talk.notice(true)
  refuse()
  vi.advanceTimersByTime(100)
  expect(seen).toEqual({ spaces: 1, cuts: 1, on: false, unheard: 0 })
})

it("what nothing listens to stops, and says so", () => {
  const { seen } = pressed("hold")
  vi.advanceTimersByTime(3000)
  expect(seen.on).toBe(false)
  expect(seen.unheard).toBe(1)
})

it("two pieces are joined by one space, and none is made of nothing", () => {
  expect(joined("typed ", " said")).toBe("typed said")
  expect(joined("", "said")).toBe("said")
  expect(joined("typed", " ")).toBe("typed")
})
