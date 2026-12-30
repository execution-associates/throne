import { expect, test } from "bun:test"
import type { Provider } from "@throne/protocol"
import { FallbacksMoved, readFallbacks, writeFallbacks } from "../src/llm/fallbacks.ts"
import { providersAfter, ProvidersMoved } from "../src/llm/providers.ts"
import { changed } from "../src/since-read.ts"
import { memoryStore } from "../src/store.ts"

const provider = (name: string, more: Partial<Provider> = {}): Provider => ({
  name,
  baseUrl: `https://${name}.example/v1`,
  api: "openai-chat",
  key: "env:KEY",
  models: [{ id: "big" }],
  ...more,
})
const [a, b] = [provider("a"), provider("b")]

test("only what differs from what was read is changed; what both changed is told", () => {
  const was = { mode: "system", prefs: { x: { dim: 1, tide: 1 } }, keys: ["a"] }
  const now = { mode: "dark", prefs: { x: { dim: 1, tide: 2 }, y: { dim: 3 } }, keys: ["a"] }
  const sent = { mode: "system", prefs: { x: { dim: 5, tide: 1 } }, keys: ["b"] }
  expect(changed(was, sent, now)).toEqual({
    mode: "dark",
    prefs: { x: { dim: 5, tide: 2 }, y: { dim: 3 } },
    keys: ["b"],
  })
  // Taken out is taken out, and put back where it was changed back.
  expect(changed({ on: true }, {}, { on: true, more: 1 })).toEqual({ more: 1 })
  const clashes: string[] = []
  expect(changed({ n: 1 }, { n: 2 }, { n: 3 }, (path) => clashes.push(path.join(".")))).toEqual({
    n: 2,
  })
  expect(changed({ n: 1 }, { n: 2 }, { n: 2 }, (path) => clashes.push(path.join(".")))).toEqual({
    n: 2,
  })
  expect(clashes).toEqual(["n"])
})

test("a page that has been open keeps what was added, read anew and removed elsewhere", () => {
  const read = provider("a", { models: [{ id: "big" }, { id: "new" }] })
  // It adds one; another came meanwhile, and a list was read anew.
  expect(
    providersAfter([read, b], { was: [a], sent: [a, provider("c")] }).map((one) => [
      one.name,
      one.models.length,
    ]),
  ).toEqual([
    ["a", 2],
    ["b", 1],
    ["c", 1],
  ])
  // It removes one whose list was read anew; it changes one's address beside another's key.
  expect(providersAfter([read, b], { was: [a], sent: [] })).toEqual([b])
  const [moved] = providersAfter([provider("a", { key: "env:OTHER" })], {
    was: [a],
    sent: [provider("a", { baseUrl: "https://else.example" })],
  })
  expect(moved).toMatchObject({ baseUrl: "https://else.example", key: "env:OTHER" })
  // Changed here and there, or removed there: it is told, with what there is.
  const theirs = provider("a", { baseUrl: "https://theirs.example" })
  const mine = provider("a", { baseUrl: "https://mine.example" })
  for (const [now, sent, why] of [
    [[theirs], [mine], "a was changed somewhere else"],
    [[theirs], [], "a was changed somewhere else"],
    [[], [mine], "a was removed somewhere else"],
  ] as const)
    expect(() => providersAfter(now, { was: [a], sent })).toThrow(why)
})

test("a page of an earlier throne loses nothing that it doesn't know, and can't take one out", () => {
  expect(providersAfter([a, b], { sent: [provider("a", { key: "env:OTHER" })] })).toEqual([
    provider("a", { key: "env:OTHER" }),
    b,
  ])
  const refused = () => providersAfter([a, b], { sent: [a] })
  expect(refused).toThrow(ProvidersMoved)
  expect(refused).toThrow("Nothing was removed: this page is older than your Throne.")
  // By name it goes, a model of it too.
  expect(providersAfter([a, b], { sent: [], remove: ["b"] })).toEqual([a])
  expect(providersAfter([a], { sent: [], remove: ["a/big"] })).toEqual([
    provider("a", { models: [] }),
  ])
  expect(() => providersAfter([a], { sent: [], remove: ["z"] })).toThrow("there is no z")
})

test("two pages change fallbacks at once, and neither undoes the other", async () => {
  const db = await memoryStore()
  const was = await readFallbacks(db)
  const set = (chains: Record<string, string[]>, policy = was.policy, from = was) =>
    writeFallbacks(db, { chains, policy }, from)
  await Promise.all([
    set({ "a/one": ["b/one"] }),
    set({ "a/two": ["b/two"] }),
    set({}, { ...was.policy, retries: 4 }),
    set(
      {},
      {
        ...was.policy,
        triggers: { ...was.policy.triggers, refusal: !was.policy.triggers.refusal },
      },
    ),
  ])
  const now = await readFallbacks(db)
  expect(now.chains).toEqual({ "a/one": ["b/one"], "a/two": ["b/two"] })
  expect(now.policy.retries).toBe(4)
  expect(now.policy.triggers.refusal).toBe(!was.policy.triggers.refusal)
  // One order of one chain: the second to change it is told how it is.
  await set({ ...now.chains, "a/one": ["b/two", "b/one"] }, now.policy, now)
  const late = await set({ ...now.chains, "a/one": ["b/three"] }, now.policy, now).catch((e) => e)
  expect(late).toBeInstanceOf(FallbacksMoved)
  expect(late.now.chains["a/one"]).toEqual(["b/two", "b/one"])
  // An earlier page's whole: what it doesn't know stays, and [] takes out.
  await writeFallbacks(db, { policy: now.policy, chains: { "a/new": ["b/one"] } })
  expect(Object.keys((await readFallbacks(db)).chains).sort()).toEqual(["a/new", "a/one", "a/two"])
  await expect(writeFallbacks(db, { policy: now.policy, chains: {} })).rejects.toThrow(
    "Nothing was removed",
  )
  await writeFallbacks(db, {
    policy: now.policy,
    chains: { "a/new": [], "a/one": [], "a/two": [] },
  })
  expect((await readFallbacks(db)).chains).toEqual({})
})
