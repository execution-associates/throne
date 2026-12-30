// The guard's end of the shell, by itself: what is told there is counted only where it can be true, and
// how a program looks is written down nowhere.
import { expect, test } from "bun:test"
import { ShellLink } from "../src/shell/link.ts"
import { Shell } from "../src/shell/shell.ts"

const offer = { page: "a-page-of-anns", browser: "a-browser-1", label: "Safari on iPhone" }
const held = () => {
  let page: unknown = { ...offer, opened: Date.now(), lines: 1, here: 0 }
  const heard: string[] = []
  const socket = {
    deserializeAttachment: () => page,
    serializeAttachment: (next: unknown) => void (page = next),
    send: (text: string) => void heard.push(text),
    close: () => void heard.push("closed"),
  }
  return { socket: socket as unknown as WebSocket, heard, page: () => page as { lines: number } }
}
const link = (sockets: Record<string, WebSocket[]>, carried: number[] = []) =>
  new ShellLink(
    { acceptWebSocket: () => {}, getWebSockets: (tag) => sockets[tag] ?? [] },
    { kv: undefined as never },
    "m1",
    {
      shellLine: () => null,
      shellHost: () => null,
      reach: () => null,
      shellCarried: (bytes) => (carried.push(bytes), false),
      shellSpent: () => false,
    },
  )

test("a relay's reports are whole numbers from nought on, or the relay is over", () => {
  for (const wrong of [
    { bytes: -1e15 },
    { bytes: 0.5 },
    { bytes: 1e300 },
    { over: -5 },
    { over: 1.5 },
    { n: -1, ssh: false },
  ]) {
    const [relay, page] = [held(), held()]
    const carried: number[] = []
    const guard = link({ relay: [relay.socket], shell: [page.socket] }, carried)
    guard.heard(relay.socket, JSON.stringify(wrong), ["relay"])
    expect({ wrong, carried, heard: relay.heard }).toEqual({
      wrong,
      carried: [],
      heard: ["closed"],
    })
    // Nothing more is heard of it.
    guard.heard(relay.socket, JSON.stringify({ bytes: 5 }), ["relay"])
    expect(carried).toEqual([])
  }
  const [relay, page] = [held(), held()]
  const carried: number[] = []
  link({ relay: [relay.socket], shell: [page.socket] }, carried).heard(
    relay.socket,
    JSON.stringify({ bytes: 5 }),
    ["relay"],
  )
  expect(carried).toEqual([5])
})

test("a page that tells of its terminals without end is heard so often, and told when to say it again", () => {
  const page = held()
  const guard = link({ shell: [page.socket] })
  const heard = Array.from({ length: 100 }, () =>
    guard.heard(page.socket, JSON.stringify({ fleet: { core: "c", terminals: [] } }), ["shell"]),
  )
  expect(heard.filter((one) => one !== undefined)).toHaveLength(20)
  expect(JSON.parse(page.heard.at(-1)!).again).toBeGreaterThan(1000)
  // What it was asked it still answers.
  expect(guard.heard(page.socket, JSON.stringify({ id: "x", result: 1 }), ["shell"])).toEqual(offer)
})

test("which terminals there are is written down, and how they look is not", async () => {
  const written: string[] = []
  let told = 0
  const shell = new Shell({
    db: { run: async (_: string, key: string) => void written.push(key) } as never,
    pages: async () => [offer],
    say: async () => true,
    changed: () => void told++,
  })
  const one = (address: string, title: string) => ({
    address,
    title,
    cwd: "/",
    state: "live",
    cols: 80,
    rows: 24,
    created_ms: 5,
    foreground: null,
  })
  const says = (...terminals: object[]) =>
    shell.heard(offer, JSON.stringify({ fleet: { core: "c", terminals } }))
  await says(one("t1", "a"))
  for (const title of ["b", "c", "d", "d"]) await says(one("t1", title))
  expect([written, told]).toEqual([["cloud:shell-browsers", "cloud:shell-seen"], 4])
  expect(shell.terminals()[0]).toMatchObject({ address: "browser-iphone/t1", title: "d" })
  await says(one("t1", "d"), one("t2", ""))
  expect(written).toHaveLength(3)
})
