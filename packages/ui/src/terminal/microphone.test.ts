import { afterEach, expect, it, vi } from "vitest"
import type { TerminalControl } from "@throne/protocol"
import { microphone, refusal } from "./microphone.ts"
import { resampler } from "./resample.ts"

function setup() {
  vi.useFakeTimers()
  const granted = vi.fn(async () => true)
  const tracks: Array<{
    signal: AbortSignal
    emit: (byte: number, start?: number) => void
    end: () => void
  }> = []
  const page = microphone(
    {
      granted,
      async open(signal, sound, end) {
        tracks.push({
          signal,
          end,
          emit(byte, start = Date.now()) {
            sound({ pcm: Uint8Array.of(byte).buffer, start })
          },
        })
      },
    },
    Date.now,
  )
  function attach() {
    const sent: TerminalControl[] = []
    const show = vi.fn()
    const buffered = vi.fn(() => 0)
    const pane = page.attach({ send: (frame) => sent.push(frame), show, buffered })
    const key = (repeat = false, isTrusted = true) =>
      pane.input({ type: "keydown", key: " ", isTrusted, repeat } as KeyboardEvent)
    const request = (id: string, on = true) => pane.notice({ type: "mic", id, on })
    return { ...pane, show, buffered, sent, key, request }
  }
  return { page, granted, tracks, attach, ...attach() }
}
afterEach(() => vi.useRealTimers())

it("requires a recent trusted event in the requesting pane, counting repeats", () => {
  const p = setup()
  p.attach().key()
  p.key(false, false)
  p.input(new InputEvent("input", { inputType: "insertText", data: " " }))
  p.input({ type: "input", isTrusted: true, inputType: "insertFromPaste" } as InputEvent)
  p.request("other")
  expect(p.sent[0]).toMatchObject({ state: "refused" })
  p.key()
  vi.advanceTimersByTime(3001)
  p.request("late")
  expect(p.tracks).toHaveLength(0)
  p.key(true)
  vi.advanceTimersByTime(2900)
  p.request("ok")
  expect(p.tracks).toHaveLength(1)
  expect(p.show).toHaveBeenLastCalledWith("Starting microphone")
  vi.advanceTimersByTime(300)
  expect(p.sent.at(-1)).toMatchObject({ state: "asking" })
  p.tracks[0]!.emit(1)
  expect(p.sent.slice(-2)).toEqual([
    { type: "mic", id: "ok", state: "live" },
    { type: "audio", id: "ok", pcm: "AQ==" },
  ])
})

it.each(["beforeinput", "input"])("accepts trusted phone %s and revokes on reset", (type) => {
  const p = setup()
  p.input({ type, isTrusted: true, data: " ", inputType: "insertText" } as InputEvent)
  p.request("a")
  p.reset()
  expect(p.tracks[0]!.signal.aborted).toBe(true)
  p.tracks[0]!.emit(1)
  vi.advanceTimersByTime(500)
  expect(p.sent).toEqual([{ type: "mic", id: "a", state: "ended" }])
  p.request("b")
  expect(p.sent.at(-1)).toMatchObject({ state: "refused" })
})

it("keeps at most 1.5 s since the first Space locally and releases after 60 s", () => {
  const p = setup()
  p.key()
  p.request("first")
  const track = p.tracks[0]!
  track.emit(1)
  p.request("first", false)
  track.emit(2)
  vi.advanceTimersByTime(100)
  p.key()
  track.emit(3)
  vi.advanceTimersByTime(100)
  p.key(true)
  track.emit(4)
  expect(p.sent).toHaveLength(3)
  p.request("next")
  expect(p.sent.slice(-2).map((f) => f.type === "audio" && f.pcm)).toEqual(["Aw==", "BA=="])
  p.request("first", false)
  track.emit(5)
  expect(p.sent.at(-1)).toMatchObject({ type: "audio", id: "next" })
  p.request("next", false)
  p.request("first")
  expect(p.show).toHaveBeenLastCalledWith("")
  p.key()
  for (let i = 0; i < 100; i++) {
    track.emit(i)
    vi.advanceTimersByTime(20)
  }
  p.request("long")
  expect(p.sent.filter((f) => f.type === "audio" && f.id === "long")).toHaveLength(75)
  p.request("long", false)
  vi.advanceTimersByTime(59_999)
  expect(track.signal.aborted).toBe(false)
  vi.advanceTimersByTime(1)
  expect(track.signal.aborted).toBe(true)
})

it("lets a waiting microphone go with the pane it recorded for, or once the page is hidden", () => {
  const p = setup()
  const other = p.attach()
  const record = (id: string) => {
    p.key()
    p.request(id)
    p.tracks.at(-1)!.emit(1)
  }
  record("first")
  p.request("first", false)
  other.reset()
  expect(p.tracks[0]!.signal.aborted).toBe(false)
  p.reset()
  expect(p.tracks[0]!.signal.aborted).toBe(true)
  record("second")
  p.request("second", false)
  p.page.visible(false)
  expect(p.tracks[1]!.signal.aborted).toBe(true)
  p.page.visible(true)
  record("third")
  p.page.visible(false)
  expect(p.tracks[2]!.signal.aborted).toBe(false)
  p.request("third", false)
  expect(p.tracks[2]!.signal.aborted).toBe(true)
})

it("preopens only after use and a grant, once per hold, then times out", async () => {
  const p = setup()
  p.key(true)
  await vi.advanceTimersByTimeAsync(1)
  expect(p.granted).not.toHaveBeenCalled()
  expect(p.tracks).toHaveLength(0)
  p.request("first")
  p.tracks[0]!.emit(1)
  p.request("first", false)
  vi.advanceTimersByTime(60000)
  p.granted.mockResolvedValueOnce(false)
  p.key(true)
  await vi.advanceTimersByTimeAsync(1)
  expect(p.tracks).toHaveLength(1)
  p.key()
  p.key(true)
  await vi.advanceTimersByTimeAsync(1)
  expect(p.tracks).toHaveLength(2)
  vi.advanceTimersByTime(4100)
  expect(p.tracks[1]!.signal.aborted).toBe(true)
})

it("isolates panes, ends on a lost track, backpressure and pagehide, and ignores stale callbacks", () => {
  const p = setup()
  const other = p.attach()
  p.key()
  p.request("one")
  other.key()
  other.request("two")
  expect(other.sent[0]).toMatchObject({ state: "refused" })
  p.tracks[0]!.end()
  expect(p.sent.at(-1)).toMatchObject({ state: "ended" })
  other.request("three")
  p.tracks[0]!.emit(2)
  expect(other.sent).toHaveLength(1)
  other.buffered.mockReturnValue(500000)
  p.tracks[1]!.emit(2)
  expect(other.sent.at(-1)).toMatchObject({ state: "ended" })
  p.request("four")
  p.page.pagehide()
  expect(p.tracks.every((t) => t.signal.aborted)).toBe(true)
  p.request("five")
  expect(p.sent.at(-1)).toMatchObject({ state: "refused" })
})

it("explains permission, device, iframe and insecure-page failures", async () => {
  expect(refusal(new DOMException("", "NotAllowedError"), false)).toContain("Allow")
  expect(refusal(new DOMException("", "NotAllowedError"), true)).toContain("containing")
  expect(refusal(new DOMException("", "NotFoundError"), false)).toContain("No microphone")
  vi.useFakeTimers()
  const show = vi.fn()
  const send = vi.fn()
  const pane = microphone().attach({ show, send, buffered: () => 0 })
  vi.stubGlobal("navigator", {})
  try {
    pane.input({ type: "keydown", isTrusted: true } as KeyboardEvent)
    pane.notice({ type: "mic", id: "a", on: true })
    await vi.advanceTimersByTimeAsync(1)
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({ state: "refused", reason: expect.stringContaining("HTTPS") }),
    )
    vi.advanceTimersByTime(5000)
    expect(show).toHaveBeenLastCalledWith("")
  } finally {
    vi.unstubAllGlobals()
  }
})

it.each([44100, 48000])(
  "resamples %i Hz continuously, preserving speech and rejecting aliases",
  (rate) => {
    function tone(hz: number, size: number) {
      const input = Float32Array.from(
        { length: rate },
        (_, i) => 0.5 * Math.sin((2 * Math.PI * hz * i) / rate),
      )
      const samples: number[] = []
      const push = resampler(rate, (frame) => {
        expect(frame.byteLength).toBe(640)
        const view = new DataView(frame)
        for (let i = 0; i < 640; i += 2) samples.push(view.getInt16(i, true))
      })
      for (let i = 0; i < input.length; i += size) push(input.subarray(i, i + size))
      return samples
    }
    const signal = tone(1000, 128)
    expect(signal).toHaveLength(16000)
    expect(signal).toEqual(tone(1000, rate))
    expect(Math.max(...signal)).toBeGreaterThan(15500)
    expect(signal.filter((x, i) => x > 0 && signal[i - 1]! <= 0).length).toBeCloseTo(1000, -1)
    expect(Math.max(...tone(12000, 128).slice(100).map(Math.abs))).toBeLessThan(100)
  },
)
