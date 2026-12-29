import { expect, test } from "vitest"
import { Hc, Kind } from "./hc.ts"

const text = new TextEncoder()
const frame = (channel: number, kind: number, payload: Uint8Array, length = payload.length) => {
  const out = new Uint8Array(9 + payload.length)
  const head = new DataView(out.buffer)
  head.setUint32(0, channel, true)
  head.setUint8(4, kind)
  head.setUint32(5, length, true)
  out.set(payload, 9)
  return out
}
const hello = text.encode(`{"result":{"core":{"id":"core-1"}}}\n`)
const made = () => {
  const sent: Uint8Array[] = []
  let ended = 0
  const hc = new Hc(
    (bytes) => sent.push(bytes),
    () => ended++,
  )
  return { hc, sent, ended: () => ended }
}

test("answers and streams come whole, however the bytes are cut", async () => {
  const { hc } = made()
  const answer = hc.call("terminal.attach")
  // The stream begins before the answer that names it.
  const all = [
    hello,
    frame(7, Kind.Data, text.encode("early ")),
    frame(0, Kind.Data, text.encode(`{"id":1,"result":{"channel":7}}`)),
    frame(7, Kind.Data, text.encode("late")),
    frame(7, Kind.Close, text.encode(`{"reason":"exited"}`)),
  ].flatMap((one) => [...one])
  for (const byte of all.slice(0, 80)) hc.feed(new Uint8Array([byte]))
  hc.feed(new Uint8Array(all.slice(80)))
  expect(await hc.hello).toBe("core-1")
  expect(await answer).toEqual({ channel: 7 })
  let got = ""
  hc.open(7, {
    onData: (bytes) => (got += new TextDecoder().decode(bytes)),
    onClose: (reason) => (got += `|${reason}`),
  })
  expect(got).toBe("early late|exited")
})

test("one that speaks something else, or without end, is over, and so is all that was asked of it", async () => {
  for (const bytes of [
    text.encode("not herdr-core\n"),
    new Uint8Array([...hello, ...frame(0, Kind.Data, new Uint8Array(0), 0xffffffff)]),
  ]) {
    const { hc, ended } = made()
    const answer = hc.call("terminal.list")
    hc.feed(bytes)
    await expect(answer).rejects.toThrow("the shell has stopped")
    expect(ended()).toBe(1)
    await expect(hc.call("terminal.list")).rejects.toThrow("the shell has stopped")
  }
})
