import { expect, test } from "bun:test"
import { type Control, type Message, Mux, windowBytes } from "../src/index.ts"

const ends = (limit?: number) => {
  const said: Record<
    "a" | "b",
    {
      control: Control[]
      messages: Array<[number, Message]>
      over: Array<[number, number]>
      broken: string[]
    }
  > = {
    a: { control: [], messages: [], over: [], broken: [] },
    b: { control: [], messages: [], over: [], broken: [] },
  }
  /** What is on its way to b, held until it is let through. */
  const held: Uint8Array[] = []
  const on = (who: "a" | "b") => ({
    control: (message: Control) => void said[who].control.push(message),
    message: (stream: number, message: Message) => void said[who].messages.push([stream, message]),
    over: (stream: number, code: number) => void said[who].over.push([stream, code]),
    broken: (why: string) => void said[who].broken.push(why),
  })
  const a: Mux = new Mux((plain) => void held.push(plain.slice()), on("a"))
  const b: Mux = new Mux((plain) => a.receive(plain), on("b"), limit)
  const through = () => {
    while (held.length > 0) b.receive(held.shift()!)
  }
  return { a, b, said, held, through }
}

test("a large message goes in parts, waits for the other end, and is whole there", async () => {
  const { a, b, said, held, through } = ends()
  b.hear(1)
  const large = crypto.getRandomValues(new Uint8Array(65_536))
  const message = new Uint8Array(3 * windowBytes)
  for (let at = 0; at < message.length; at += large.length) message.set(large, at)
  let taken = 0
  a.send(1, message, () => taken++)
  a.send(1, "after", () => taken++)
  a.finish(1, 4321)
  // No more than a window is on its way to an end that has taken nothing.
  const waiting = held.reduce((sum, one) => sum + one.byteLength, 0)
  expect(waiting).toBeLessThan(windowBytes + 64 * 1024)
  expect(taken).toBe(0)
  through()
  await Bun.sleep(30)
  through()
  await Bun.sleep(30)
  expect(said.b.messages.map(([, one]) => one.bytes.byteLength)).toEqual([message.length, 5])
  expect(Buffer.from(said.b.messages[0]![1].bytes).equals(message)).toBe(true)
  expect(said.b.over).toEqual([[1, 4321]])
  expect(a.behind(1)).toBe(0)
  a.end()
  b.end()
})

test("one stream that is not read holds up no other", async () => {
  const { a, b, said, through } = ends()
  a.send(1, new Uint8Array(4 * windowBytes))
  b.hear(2)
  a.send(2, "typed")
  through()
  expect(said.b.messages).toHaveLength(1)
  a.end()
  b.end()
})

test("what is no message, or a count of what was never sent, breaks the channel", () => {
  const { a, said } = ends()
  a.receive(Uint8Array.of(9))
  a.receive(Uint8Array.of(1, 123))
  a.send(5, "x")
  a.receive(Uint8Array.of(1, ...Buffer.from(JSON.stringify({ t: "took", id: 5, bytes: 99 }))))
  expect(said.a.broken).toHaveLength(3)
})

test("the receiver bounds fragmented messages before reassembly", () => {
  const { a, b, said, through } = ends(100_000)
  b.hear(1)
  a.send(1, new Uint8Array(100_000))
  a.send(1, new Uint8Array(100_001))
  through()
  expect(said.b.messages.map(([, message]) => message.bytes.length)).toEqual([100_000])
  expect(said.b.broken).toEqual(["a message is too large"])
  a.end()
  b.end()
})
