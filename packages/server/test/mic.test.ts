import { expect, test } from "bun:test"
import { Microphones } from "../src/mic.ts"

function setup(mics = new Microphones()) {
  const notices: { id: string; on: boolean }[] = []
  const viewer = mics.attach("t1", (notice) => {
    notices.push(notice)
    return true
  })
  viewer.typed()
  const controller = new AbortController()
  const begin = () => mics.begin("t1", controller.signal)
  const id = () => notices.at(-1)!.id
  const state = (status: "asking" | "live" | "ended" | "refused") =>
    viewer.receive({ type: "mic", id: id(), state: status, reason: "denied" })
  const sound = (pcm: string) => viewer.receive({ type: "audio", id: id(), pcm })
  return { mics, viewer, notices, controller, begin, id, state, sound }
}

test("only the last typist on that terminal can answer and deliver sound for the current id", async () => {
  const { mics, viewer, notices, begin, id, state, sound } = setup()
  const other = mics.attach("t1", () => false)
  other.typed()
  viewer.typed()
  expect((await mics.begin("t2", new AbortController().signal)).status).toBe(503)
  const pending = begin()
  const first = id()
  expect(notices).toEqual([{ type: "mic", id: first, on: true }])
  other.receive({ type: "mic", id: first, state: "ended" })
  sound("AAAA")
  state("live")
  const response = await pending
  expect(response.headers.get("content-type")).toBe("application/octet-stream")
  other.typed()
  other.receive({ type: "audio", id: first, pcm: "AAAA" })
  viewer.receive({ type: "audio", id: "old", pcm: "AAAA" })
  sound("AQI=")
  state("ended")
  expect([...(await response.bytes())]).toEqual([1, 2])
  expect(notices.at(-1)).toEqual({ type: "mic", id: first, on: false })
})

test("no answer, refusal, lost viewer and failed notice fail the pending request", async () => {
  const { mics, begin, state, viewer } = setup(new Microphones(15))
  expect((await begin()).status).toBe(503)
  const refused = begin()
  state("refused")
  expect(await (await refused).text()).toBe("denied")
  const lost = begin()
  viewer.detach()
  expect((await lost).status).toBe(503)
  for (const send of [
    () => false,
    () => {
      throw new Error("closed")
    },
  ]) {
    mics.attach("t1", send).typed()
    expect((await begin()).status).toBe(503)
  }
})

test("asking produces paced silence until permission arrives or times out", async () => {
  const { begin, state, sound, notices } = setup(new Microphones(1000, 150))
  const pending = begin()
  state("asking")
  const reader = (await pending).body!.getReader()
  const start = performance.now()
  const quiet = await reader.read()
  expect(performance.now() - start).toBeGreaterThan(20)
  expect(quiet.value).toEqual(new Uint8Array(1280))
  state("live")
  sound("AQI=")
  expect([...(await reader.read()).value!]).toEqual([1, 2])
  await reader.cancel()
  expect(notices.at(-1)?.on).toBe(false)
  const next = begin()
  state("asking")
  state("asking")
  const bytes = await (await next).bytes()
  expect(bytes.length).toBeGreaterThan(0)
  expect(bytes.every((b) => b === 0)).toBe(true)
  expect(notices.at(-1)?.on).toBe(false)
})

test("replacement retires the old id, and losing either end stops capture", async () => {
  const { begin, id, notices, controller, state, viewer } = setup()
  const pending = begin()
  const first = id()
  const next = begin()
  expect(id()).not.toBe(first)
  expect((await pending).status).toBe(503)
  state("live")
  const last = begin()
  expect((await (await next).bytes()).length).toBe(0)
  viewer.receive({ type: "mic", id: first, state: "ended" })
  state("live")
  controller.abort()
  expect((await (await last).bytes()).length).toBe(0)
  expect(notices.map((n) => n.on)).toEqual([true, false, true, false, true, false])
  const lost = setup()
  const answer = lost.begin()
  lost.state("live")
  lost.viewer.detach()
  expect((await (await answer).bytes()).length).toBe(0)
})

test("malformed base64, half samples and oversized frames end recording", async () => {
  for (const pcm of ["", "AQI=!", "AQI", "AQ==", Buffer.alloc(65538).toString("base64")]) {
    const { begin, state, sound, notices } = setup()
    const pending = begin()
    state("live")
    sound(pcm)
    expect(notices.at(-1)?.on).toBe(false)
    expect((await (await pending).bytes()).length).toBe(0)
  }
})

test("a warm burst fits, sustained overrun and a slow reader are bounded", async () => {
  for (const pace of [0, 1500]) {
    let time = 0
    const { begin, state, sound, notices } = setup(new Microphones(3000, 60000, () => time))
    const pending = begin()
    state("live")
    const burst = Buffer.alloc(48000, 1).toString("base64")
    sound(burst)
    expect(notices.at(-1)?.on).toBe(true)
    for (let i = 0; i < 7; i++) {
      time += pace
      sound(burst)
    }
    expect(notices.at(-1)?.on).toBe(false)
    expect((await (await pending).bytes()).length).toBe(48000 * (pace ? 6 : 1))
  }
})

test("sound held up by a stalled network arrives at once and is kept", async () => {
  let time = 0
  const { begin, state, sound, notices } = setup(new Microphones(3000, 60000, () => time))
  const pending = begin()
  state("live")
  const frame = Buffer.alloc(640, 1).toString("base64")
  sound(frame)
  time += 8000
  for (let i = 0; i < 400; i++) sound(frame)
  expect(notices.at(-1)?.on).toBe(true)
  state("ended")
  expect((await (await pending).bytes()).length).toBe(401 * 640)
})

test("sound that comes just after a recorder left is the next one's, and nobody else's", async () => {
  let now = 0
  const { mics, viewer, notices } = setup(new Microphones(3000, 60_000, () => now))
  const record = async (sound: string) => {
    const recorder = new AbortController()
    const pending = mics.begin("t1", recorder.signal)
    const id = notices.at(-1)!.id
    viewer.receive({ type: "mic", id, state: "live" })
    viewer.receive({ type: "audio", id, pcm: sound })
    return { id, recorder, response: await pending }
  }
  const heard = async (one: { id: string; response: Response }) => {
    viewer.receive({ type: "mic", id: one.id, state: "ended" })
    return [...(await one.response.bytes())]
  }
  const first = await record("AQI=")
  first.recorder.abort()
  viewer.receive({ type: "audio", id: first.id, pcm: "AwQ=" })
  viewer.receive({ type: "audio", id: "other", pcm: "CQk=" })
  now = 300
  const second = await record("BQY=")
  expect(await heard(second)).toEqual([3, 4, 5, 6])
  const third = await record("AQI=")
  third.recorder.abort()
  viewer.receive({ type: "audio", id: third.id, pcm: "AwQ=" })
  now = 2000
  expect(await heard(await record("BQY="))).toEqual([5, 6])
})
